// Slodance Performance Controller
// Implements all 9 SPD-SX pad actions, A/B 200ms double-tap Cue & Diatonic Pitch randomizers,
// 2-tap Tap Tempo, urn-11 Random Tempo, Grain Freeze macro + auto-exit, and parameter sync.

import {
  MAGIC_DEFAULTS,
  type PanMode,
  type SlodanceParams,
  type WorkletParamsUpdate,
  type WorkletTelemetry,
} from './types';
import {
  clamp,
  delayDialToMs,
  diatonicDialToIndex,
  diatonicIndexToDial,
  diatonicIndexToSpeed,
  filterDialToHz,
  freezeSpreadToScope,
  vsScale,
} from './scales';
import { SlodanceEngine, type LoadedSampleInfo } from './engine';
import { PhraseLooper, type PhraseLooperState } from './phrase-looper';
import {
  cloneMappings,
  DEFAULT_MAPPINGS,
  loadMappings,
  saveMappings,
  type MappingsConfig,
  type MidiCCBinding,
  type MidiCCTargetId,
  type MidiNoteTargetId,
} from './mappings';

export interface ABSlotState {
  activeSlot: 'A' | 'B';
  slotA: number;
  slotB: number;
}

export interface ControllerSnapshot {
  params: SlodanceParams;
  mappings: MappingsConfig;
  cueAB: ABSlotState;
  pitchAB: ABSlotState;
  looper: PhraseLooperState;
  sample: LoadedSampleInfo | null;
  telemetry: WorkletTelemetry;
  audioRunning: boolean;
  lastTriggeredPad: number | null;
  lastPadTimestamp: number;
  isResampling: boolean;
}

const DOUBLE_TAP_WINDOW_MS = 200;
const PAD9_DEBOUNCE_MS = 120; // p preventDbl anti-double-trigger
const STATE_STORAGE_KEY = 'slicin_state_v1';

interface PersistedState {
  params: SlodanceParams;
  cueAB: ABSlotState;
  pitchAB: ABSlotState;
}

function loadPersistedState(): Partial<PersistedState> | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STATE_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<PersistedState>;
  } catch {
    return null;
  }
}

function savePersistedState(state: PersistedState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export class SlodanceController {
  public readonly engine: SlodanceEngine;
  public readonly looper: PhraseLooper;

  private params: SlodanceParams = { ...MAGIC_DEFAULTS };
  private mappings: MappingsConfig = loadMappings();

  // Dual-slot Cue A/B (0..119)
  private cueAB: ABSlotState = { activeSlot: 'A', slotA: 0, slotB: 60 };
  private lastCueTapMs = 0;

  // Dual-slot Diatonic Pitch A/B (0..11, default active = 6 -> 0 st)
  private pitchAB: ABSlotState = { activeSlot: 'A', slotA: 6, slotB: 9 };
  private lastPitchTapMs = 0;
  private pitchUrn: number[] = [];

  // Tap Tempo (2-tap moving average, ignores >= 1500 ms)
  private lastTapTimeMs = 0;
  private tapIntervals: number[] = [];

  // Random Tempo (urn 11 -> 250 + n * 11 ms)
  private tempoUrn: number[] = [];

  // Pad 9 anti-double-trigger (p preventDbl)
  private lastPad9Ms = 0;
  private preFreezeFadeIn = MAGIC_DEFAULTS.fadein;
  private preFreezeFadeOut = MAGIC_DEFAULTS.fadeout;

  // Resample state
  private isResampling = false;

  // UI feedback
  private lastTriggeredPad: number | null = null;
  private lastPadTimestamp = 0;
  private telemetry: WorkletTelemetry = {
    type: 'telemetry',
    cueMs: 0,
    fileDurMs: 0,
    stepIndex: 0,
    activeVoices: 0,
    peakL: 0,
    peakR: 0,
    isResampling: false,
    resampleDurationMs: 0,
    lastSliceCueMs: 0,
    lastSliceDurMs: MAGIC_DEFAULTS.duration,
    lastSliceSpeed: MAGIC_DEFAULTS.speed,
    lastPan: 0.5,
  };

  private listeners = new Set<(snap: ControllerSnapshot) => void>();
  private telemetryListeners = new Set<(t: WorkletTelemetry) => void>();

  constructor() {
    this.engine = new SlodanceEngine();
    this.looper = new PhraseLooper(
      (pad, fromLooper) => this.triggerPad(pad, fromLooper),
      () => this.emit()
    );

    // Restore persisted params & A/B slots if present (always start transport idle)
    const saved = loadPersistedState();
    if (saved?.params) {
      this.params = {
        ...MAGIC_DEFAULTS,
        ...saved.params,
        metonoff: false,
        repeatMetro: false,
      };
    }

    if (saved?.pitchAB) {
      this.pitchAB = { ...saved.pitchAB };
    } else {
      // Seed pitch A/B slots on startup like loadbang uzi 2 -> active slot reset to index 6 (0 st)
      const [a, b] = this.drawTwoDistinctPitchIndices();
      this.pitchAB = { activeSlot: 'A', slotA: 6, slotB: b === 6 ? a : b };
    }

    if (saved?.cueAB) {
      this.cueAB = { ...saved.cueAB };
    } else {
      this.randomizeCueSlots(false);
    }

    this.engine.setCallbacks(
      (t) => {
        this.telemetry = t;
        for (const cb of this.telemetryListeners) cb(t);
      },
      (_info, fromResample, preserveCue) => {
        if (fromResample) {
          this.isResampling = false;
        }
        // Spec Section 3.1: on new file load, p cuestuff randomizes both A/B cue slots
        if (!preserveCue) {
          this.randomizeCueSlots(false);
          this.syncWorklet({ cueOffset: this.params.cueOffset });
        }
        this.emit();
      }
    );

    // Queue full Magic Defaults to worklet
    this.syncAllParamsToWorklet();
  }

  public subscribe(listener: (snap: ControllerSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  public subscribeTelemetry(listener: (t: WorkletTelemetry) => void): () => void {
    this.telemetryListeners.add(listener);
    return () => this.telemetryListeners.delete(listener);
  }

  public getSnapshot(): ControllerSnapshot {
    return {
      params: { ...this.params },
      mappings: cloneMappings(this.mappings),
      cueAB: { ...this.cueAB },
      pitchAB: { ...this.pitchAB },
      looper: this.looper.getState(),
      sample: this.engine.getSampleInfo(),
      telemetry: this.telemetry,
      audioRunning: this.engine.isRunning(),
      lastTriggeredPad: this.lastTriggeredPad,
      lastPadTimestamp: this.lastPadTimestamp,
      isResampling: this.isResampling,
    };
  }

  public setPadKey(pad: number, key: string): void {
    const normalized = key.length === 1 ? key.toLowerCase() : key;
    this.mappings.padKeys[pad] = normalized;
    saveMappings(this.mappings);
    this.emit();
  }

  public setPadMidiNote(pad: number, note: number): void {
    this.mappings.padMidiNotes[pad] = clamp(Math.round(note), 0, 127);
    saveMappings(this.mappings);
    this.emit();
  }

  public setMidiCCBinding(target: MidiCCTargetId, binding: MidiCCBinding): void {
    this.mappings.midiCCs[target] = {
      cc: clamp(Math.round(binding.cc), 0, 127),
      channel: binding.channel === null ? null : clamp(Math.round(binding.channel), 1, 16),
    };
    saveMappings(this.mappings);
    this.emit();
  }

  public setMidiControlNote(target: MidiNoteTargetId, note: number): void {
    this.mappings.midiControlNotes[target] = clamp(Math.round(note), 0, 127);
    saveMappings(this.mappings);
    this.emit();
  }

  public resetMappings(): void {
    this.mappings = cloneMappings(DEFAULT_MAPPINGS);
    saveMappings(this.mappings);
    this.emit();
  }

  public async startAudio(): Promise<void> {
    await this.engine.ensureStarted();
    this.syncAllParamsToWorklet();
    this.emit();
  }

  public resetParams(): void {
    this.params = { ...MAGIC_DEFAULTS };
    const [a, b] = this.drawTwoDistinctPitchIndices();
    this.pitchAB = { activeSlot: 'A', slotA: 6, slotB: b === 6 ? a : b };
    this.randomizeCueSlots(false);
    this.syncAllParamsToWorklet();
    this.emit();
  }

  private emit(): void {
    savePersistedState({
      params: this.params,
      cueAB: this.cueAB,
      pitchAB: this.pitchAB,
    });
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
  }

  private syncWorklet(update: WorkletParamsUpdate): void {
    this.engine.updateParams(update);
  }

  private syncAllParamsToWorklet(): void {
    const p = this.params;
    this.syncWorklet({
      fadein: p.fadein,
      fadeout: p.fadeout,
      reverseMode: p.reverseMode,
      metonoff: p.metonoff,
      repeatMetro: p.repeatMetro,
      tempo: p.tempo,
      sampleScope: p.sampleScope,
      steps: p.steps,
      cueOffset: p.cueOffset,
      speed: p.speed,
      duration: p.duration,
      randomPan: p.randomPan,
      panMode: p.panMode,
      reverbDry: p.reverbDry,
      reverbWet: p.reverbWet,
      reverbSize: p.reverbSize,
      reverbDecay: p.reverbDecay,
      reverbDamping: p.reverbDamping,
      delaySend: p.delaySend,
      delayTimeMs: p.delayTimeMs,
      delayFeedback: p.delayFeedback,
      filterCutoffHz: filterDialToHz(p.filterDial),
      masterGainDb: p.masterGainDb,
    });
  }

  // =========================================================================
  // 9-Pad SPD-SX Matrix (Spec Section 4.1)
  // =========================================================================

  public triggerPad(pad: number, fromLooper = false): void {
    void this.engine.ensureStarted();

    if (!fromLooper && pad >= 1 && pad <= 9) {
      this.looper.recordPad(pad);
    }

    this.lastTriggeredPad = pad;
    this.lastPadTimestamp = performance.now();

    switch (pad) {
      case 1: {
        // Pad 1 (Note 66, key ','): Big Chunk, Reverb Accent ON (Dry 0.6 / Wet 1.0),
        // advance step (bang), stop metros & MIDI seq
        this.autoExitGrainFreezeOnBang();
        this.looper.stopPlayback();
        this.params.duration = this.params.chunkmax;
        this.params.metonoff = false;
        this.params.repeatMetro = false;
        this.params.reverbAccent = true;
        this.params.reverbDry = 0.6;
        this.params.reverbWet = 1.0;
        this.syncWorklet({
          duration: this.params.duration,
          metonoff: false,
          repeatMetro: false,
          reverbDry: 0.6,
          reverbWet: 1.0,
          sampleScope: this.params.sampleScope,
        });
        this.engine.triggerStep();
        break;
      }

      case 2: {
        // Pad 2 (Note 67, key '.'): Little Chunk, feed Tap Tempo, advance step (bang),
        // reset reverb (0 -> Dry 1.0 / Wet 0.05), stop metros
        this.autoExitGrainFreezeOnBang();
        this.feedTapTempo();
        this.params.duration = this.params.chunkmin;
        this.params.metonoff = false;
        this.params.repeatMetro = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          duration: this.params.duration,
          metonoff: false,
          repeatMetro: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
          sampleScope: this.params.sampleScope,
        });
        this.engine.triggerStep();
        break;
      }

      case 3: {
        // Pad 3 (Note 68, key '/'): Big Chunk, feed Tap Tempo, advance step (bang),
        // reset reverb (0), stop metros
        this.autoExitGrainFreezeOnBang();
        this.feedTapTempo();
        this.params.duration = this.params.chunkmax;
        this.params.metonoff = false;
        this.params.repeatMetro = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          duration: this.params.duration,
          metonoff: false,
          repeatMetro: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
          sampleScope: this.params.sampleScope,
        });
        this.engine.triggerStep();
        break;
      }

      case 4: {
        // Pad 4 (Note 63, key 'e'): rcue A/B switcher (200ms double-tap randomizes both)
        this.handleCueABTap();
        break;
      }

      case 5: {
        // Pad 5 (Note 64, key 'i'): Little Chunk, feed Tap Tempo, repeat current cue (rep),
        // reset reverb (0), stop metros
        this.feedTapTempo();
        this.params.duration = this.params.chunkmin;
        this.params.metonoff = false;
        this.params.repeatMetro = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          duration: this.params.duration,
          metonoff: false,
          repeatMetro: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
        });
        this.engine.triggerRepeat();
        break;
      }

      case 6: {
        // Pad 6 (Note 65, key 'o'): Big Chunk, feed Tap Tempo, repeat current cue (rep),
        // reset reverb (0), stop metros
        this.feedTapTempo();
        this.params.duration = this.params.chunkmax;
        this.params.metonoff = false;
        this.params.repeatMetro = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          duration: this.params.duration,
          metonoff: false,
          repeatMetro: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
        });
        this.engine.triggerRepeat();
        break;
      }

      case 7: {
        // Pad 7 (Note 60, key 'u'): pbs Diatonic Pitch A/B switcher (200ms double-tap randomizes)
        this.handlePitchABTap();
        break;
      }

      case 8: {
        // Pad 8 (Note 61, key 'y'): Toggle Repeat Metro (at tempo), fire immediate rep,
        // stop main loop & MIDI seq, reset reverb (0)
        this.looper.stopPlayback();
        this.params.repeatMetro = !this.params.repeatMetro;
        this.params.metonoff = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          repeatMetro: this.params.repeatMetro,
          metonoff: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
        });
        this.engine.triggerRepeat();
        break;
      }

      case 9: {
        // Pad 9 (Note 62, key ';'): Toggle Main Step Loop (metonoff) with preventDbl,
        // stop Repeat Metro, reset reverb (0)
        const now = performance.now();
        if (now - this.lastPad9Ms < PAD9_DEBOUNCE_MS) {
          return;
        }
        this.lastPad9Ms = now;
        this.params.metonoff = !this.params.metonoff;
        this.params.repeatMetro = false;
        this.resetReverbToDefault();
        this.syncWorklet({
          metonoff: this.params.metonoff,
          repeatMetro: false,
          reverbDry: this.params.reverbDry,
          reverbWet: this.params.reverbWet,
        });
        break;
      }

      default:
        break;
    }

    this.emit();
  }

  // =========================================================================
  // Dual-Slot A/B Randomizers (200 ms Double-Tap Window)
  // =========================================================================

  private handleCueABTap(): void {
    const now = performance.now();
    const isDouble = now - this.lastCueTapMs < DOUBLE_TAP_WINDOW_MS;
    this.lastCueTapMs = now;

    this.cueAB.activeSlot = this.cueAB.activeSlot === 'A' ? 'B' : 'A';
    if (isDouble) {
      this.randomizeCueSlots(true);
    } else {
      const recalled = this.cueAB.activeSlot === 'A' ? this.cueAB.slotA : this.cueAB.slotB;
      this.params.cueOffset = recalled;
      this.syncWorklet({ cueOffset: this.params.cueOffset });
    }
  }

  private randomizeCueSlots(applyToCurrent: boolean): void {
    this.cueAB.slotA = Math.floor(Math.random() * 120); // random 120 (0..119)
    this.cueAB.slotB = Math.floor(Math.random() * 120);
    if (applyToCurrent) {
      const recalled = this.cueAB.activeSlot === 'A' ? this.cueAB.slotA : this.cueAB.slotB;
      this.params.cueOffset = recalled;
      this.syncWorklet({ cueOffset: this.params.cueOffset });
    }
  }

  private handlePitchABTap(): void {
    const now = performance.now();
    const isDouble = now - this.lastPitchTapMs < DOUBLE_TAP_WINDOW_MS;
    this.lastPitchTapMs = now;

    this.pitchAB.activeSlot = this.pitchAB.activeSlot === 'A' ? 'B' : 'A';
    if (isDouble) {
      const [a, b] = this.drawTwoDistinctPitchIndices();
      this.pitchAB.slotA = a;
      this.pitchAB.slotB = b;
    }
    const idx = this.pitchAB.activeSlot === 'A' ? this.pitchAB.slotA : this.pitchAB.slotB;
    this.applyDiatonicIndex(idx, false);
  }

  private drawFromPitchUrn(): number {
    if (this.pitchUrn.length === 0) {
      this.pitchUrn = Array.from({ length: 12 }, (_, i) => i);
    }
    const pick = Math.floor(Math.random() * this.pitchUrn.length);
    return this.pitchUrn.splice(pick, 1)[0];
  }

  private drawTwoDistinctPitchIndices(): [number, number] {
    const a = this.drawFromPitchUrn();
    let b = this.drawFromPitchUrn();
    if (b === a) b = this.drawFromPitchUrn();
    return [a, b];
  }

  // =========================================================================
  // Tap Tempo, Random Tempo & Grain Freeze Macro
  // =========================================================================

  public feedTapTempo(): void {
    if (!this.params.tapTempoEnabled) return;
    const now = performance.now();
    if (this.lastTapTimeMs > 0) {
      const delta = now - this.lastTapTimeMs;
      if (delta > 30 && delta < 1500) {
        this.tapIntervals.push(delta);
        if (this.tapIntervals.length > 2) {
          this.tapIntervals.shift();
        }
        const avg =
          this.tapIntervals.reduce((acc, v) => acc + v, 0) / this.tapIntervals.length;
        if (avg < 1500) {
          this.setTempoMs(avg, false);
        }
      } else if (delta >= 1500) {
        this.tapIntervals = [];
      }
    }
    this.lastTapTimeMs = now;
  }

  public triggerRandomTempo(): void {
    if (this.tempoUrn.length === 0) {
      this.tempoUrn = Array.from({ length: 11 }, (_, i) => i);
    }
    const pick = Math.floor(Math.random() * this.tempoUrn.length);
    const n = this.tempoUrn.splice(pick, 1)[0];
    const ms = n * 11 + 250; // 250..360 ms in 11 ms steps
    this.setTempoMs(ms);
  }

  /**
   * Grain Freeze Macro (Spec Section 3.6):
   * tempo=15 ms, steps=9, duration=chunkmax=delayTime=300 ms,
   * delayFeedback=0.667, reverbDial=95, sampleScope=5000 (auto-restored on next bang).
   */
  public triggerGrainFreeze(): void {
    void this.engine.ensureStarted();
    if (!this.params.grainFreeze) {
      this.params.userSampleScope = this.params.sampleScope;
      this.preFreezeFadeIn = this.params.fadein;
      this.preFreezeFadeOut = this.params.fadeout;
    }
    this.params.grainFreeze = true;
    this.params.tempo = 15;
    this.params.steps = 9;
    this.params.duration = 320;
    this.params.chunkmax = 320;
    this.params.fadein = 150;
    this.params.fadeout = 150;
    this.params.delayTimeMs = 300;
    this.params.delayFeedback = 300 / 450;
    this.params.reverbDial = 95;
    this.params.reverbAccent = false;
    this.params.reverbDry = 1 - 95 / 127;
    this.params.reverbWet = 95 / 127;
    this.params.sampleScope = 5000;
    this.params.metonoff = true;
    this.params.repeatMetro = false;

    this.syncWorklet({
      grainFreeze: true,
      tempo: 15,
      steps: 9,
      duration: 320,
      fadein: 150,
      fadeout: 150,
      delayTimeMs: 300,
      delayFeedback: this.params.delayFeedback,
      reverbDry: this.params.reverbDry,
      reverbWet: this.params.reverbWet,
      sampleScope: 5000,
      metonoff: true,
      repeatMetro: false,
    });
    this.emit();
  }

  private autoExitGrainFreezeOnBang(): void {
    if (!this.params.grainFreeze) return;
    this.params.grainFreeze = false;
    this.params.sampleScope = this.params.userSampleScope;
    this.params.fadein = this.preFreezeFadeIn;
    this.params.fadeout = this.preFreezeFadeOut;
    this.syncWorklet({
      grainFreeze: false,
      sampleScope: this.params.sampleScope,
      fadein: this.params.fadein,
      fadeout: this.params.fadeout,
    });
  }

  private resetReverbToDefault(): void {
    this.params.reverbAccent = false;
    this.params.reverbDry = 1.0;
    this.params.reverbWet = 0.05;
  }

  // =========================================================================
  // Parameter Setters (UI + MIDI)
  // =========================================================================

  public setTempoMs(ms: number, emitNow = true): void {
    this.params.tempo = clamp(ms, 10, 2000);
    const update: WorkletParamsUpdate = { tempo: this.params.tempo };
    if (this.params.delayTempoSync) {
      this.params.delayTimeMs = clamp(this.params.tempo / this.params.delaySubDiv, 1, 9990);
      update.delayTimeMs = this.params.delayTimeMs;
    }
    this.syncWorklet(update);
    if (emitNow) this.emit();
  }

  public setBpm(bpm: number): void {
    const safeBpm = clamp(bpm, 1, 6000);
    const ms = 60000 / (safeBpm * Math.max(0.25, this.params.bpmMult));
    this.setTempoMs(ms);
  }

  public setBpmMult(mult: number): void {
    this.params.bpmMult = clamp(mult, 0.25, 8);
    this.emit();
  }

  public setTapTempoEnabled(enabled: boolean): void {
    this.params.tapTempoEnabled = enabled;
    this.emit();
  }

  public setMetonoff(on: boolean): void {
    void this.engine.ensureStarted();
    this.params.metonoff = on;
    if (on) this.params.repeatMetro = false;
    this.syncWorklet({ metonoff: on, repeatMetro: this.params.repeatMetro });
    this.emit();
  }

  public setRepeatMetro(on: boolean): void {
    void this.engine.ensureStarted();
    this.params.repeatMetro = on;
    if (on) this.params.metonoff = false;
    this.syncWorklet({ repeatMetro: on, metonoff: this.params.metonoff });
    this.emit();
  }

  public setSampleScope(scope: number): void {
    const clamped = clamp(scope, 5, 500);
    this.params.userSampleScope = clamped;
    this.params.sampleScope = clamped;
    this.params.grainFreeze = false;
    this.syncWorklet({ grainFreeze: false, sampleScope: clamped });
    this.emit();
  }

  public setFreezeSpread(spread0to100: number): void {
    const scope = freezeSpreadToScope(spread0to100);
    this.params.sampleScope = scope;
    this.syncWorklet({ sampleScope: scope });
    this.emit();
  }

  public setSteps(steps: number): void {
    const clamped = clamp(Math.round(steps), 1, 32);
    this.params.steps = clamped;
    this.syncWorklet({ steps: clamped });
    this.emit();
  }

  public stepSteps(delta: number): void {
    this.setSteps(this.params.steps + delta);
  }

  public setCueOffset(dial0to127: number): void {
    const clamped = clamp(dial0to127, 0, 127);
    this.params.cueOffset = clamped;
    // Update active A/B cue slot (matches r setCue in p cuestuff)
    if (this.cueAB.activeSlot === 'A') {
      this.cueAB.slotA = Math.round(clamped);
    } else {
      this.cueAB.slotB = Math.round(clamped);
    }
    this.syncWorklet({ cueOffset: clamped });
    this.emit();
  }

  public setCueNorm(norm0to1: number): void {
    this.setCueOffset(clamp(norm0to1, 0, 1) * 127);
  }

  public setChunkMin(ms: number): void {
    this.params.chunkmin = clamp(Math.round(ms), 30, 90);
    this.emit();
  }

  public setChunkMax(ms: number): void {
    this.params.chunkmax = clamp(Math.round(ms), 150, 1500);
    this.emit();
  }

  public setDuration(ms: number): void {
    this.params.duration = clamp(ms, 10, 3000);
    this.syncWorklet({ duration: this.params.duration });
    this.emit();
  }

  public setFadeIn(ms: number): void {
    this.params.fadein = clamp(ms, 0, 200);
    this.syncWorklet({ fadein: this.params.fadein });
    this.emit();
  }

  public setFadeOut(ms: number): void {
    this.params.fadeout = clamp(ms, 0, 200);
    this.syncWorklet({ fadeout: this.params.fadeout });
    this.emit();
  }

  public setSpeedContinuous(speed: number): void {
    const clamped = clamp(speed, -10, 10);
    this.params.speed = clamped;
    this.params.speedMagnitude = Math.abs(clamped);
    this.params.reverse = clamped < 0;
    this.syncWorklet({ speed: this.params.speed });
    this.emit();
  }

  public setDiatonicDial(dial0to127: number): void {
    const idx = diatonicDialToIndex(dial0to127);
    this.applyDiatonicIndex(idx, true);
  }

  public setDiatonicIndex(index: number): void {
    this.applyDiatonicIndex(index, true);
  }

  private applyDiatonicIndex(index: number, updateSlot: boolean): void {
    const clamped = clamp(Math.round(index), 0, 11);
    this.params.diatonicIndex = clamped;
    this.params.diatonicDial = diatonicIndexToDial(clamped);
    if (updateSlot) {
      if (this.pitchAB.activeSlot === 'A') this.pitchAB.slotA = clamped;
      else this.pitchAB.slotB = clamped;
    }
    const mag = diatonicIndexToSpeed(clamped);
    this.params.speedMagnitude = mag;
    this.params.speed = this.params.reverse ? -mag : mag;
    this.syncWorklet({ speed: this.params.speed });
    this.emit();
  }

  public setReverse(rev: boolean): void {
    this.params.reverse = rev;
    this.params.speed = rev ? -Math.abs(this.params.speedMagnitude) : Math.abs(this.params.speedMagnitude);
    this.syncWorklet({ speed: this.params.speed });
    this.emit();
  }

  public setRandomPan(enabled: boolean): void {
    this.params.randomPan = enabled;
    this.syncWorklet({ randomPan: enabled });
    this.emit();
  }

  public setPanMode(mode: PanMode): void {
    this.params.panMode = mode;
    this.syncWorklet({ panMode: mode });
    this.emit();
  }

  public setReverbDial(dial0to127: number): void {
    const clamped = clamp(dial0to127, 0, 127);
    this.params.reverbDial = clamped;
    this.params.reverbAccent = false;
    const wet = clamped / 127;
    const dry = 1 - wet;
    this.params.reverbDry = dry;
    this.params.reverbWet = wet;
    this.syncWorklet({ reverbDry: dry, reverbWet: wet });
    this.emit();
  }

  public setDelaySend(enabled: boolean): void {
    this.params.delaySend = enabled;
    // Spec Section 3.7: toggling Delay Send ON automatically sets Delay Tempo-Sync to OFF (!= 1)
    if (enabled) {
      this.params.delayTempoSync = false;
    }
    this.syncWorklet({ delaySend: enabled });
    this.emit();
  }

  public setDelayTempoSync(enabled: boolean): void {
    this.params.delayTempoSync = enabled;
    const update: WorkletParamsUpdate = {};
    if (enabled) {
      this.params.delayTimeMs = clamp(this.params.tempo / this.params.delaySubDiv, 1, 9990);
      update.delayTimeMs = this.params.delayTimeMs;
    } else {
      this.params.delayTimeMs = delayDialToMs(this.params.delayManualDial);
      update.delayTimeMs = this.params.delayTimeMs;
    }
    this.syncWorklet(update);
    this.emit();
  }

  public setDelaySubDiv(subDiv: number): void {
    this.params.delaySubDiv = clamp(subDiv, 1, 10);
    if (this.params.delayTempoSync) {
      this.params.delayTimeMs = clamp(this.params.tempo / this.params.delaySubDiv, 1, 9990);
      this.syncWorklet({ delayTimeMs: this.params.delayTimeMs });
    }
    this.emit();
  }

  public setDelayManualDial(dial0to127: number): void {
    const clamped = clamp(dial0to127, 0, 127);
    this.params.delayManualDial = clamped;
    this.params.delayTempoSync = false;
    this.params.delayTimeMs = delayDialToMs(clamped);
    this.syncWorklet({ delayTimeMs: this.params.delayTimeMs });
    this.emit();
  }

  public setDelayFeedback(fb: number): void {
    this.params.delayFeedback = clamp(fb, 0.2, 1.0);
    this.syncWorklet({ delayFeedback: this.params.delayFeedback });
    this.emit();
  }

  public setFilterDial(dial0to127: number): void {
    const clamped = clamp(dial0to127, 0, 127);
    this.params.filterDial = clamped;
    this.syncWorklet({ filterCutoffHz: filterDialToHz(clamped) });
    this.emit();
  }

  public setExpRouting(routing: 0 | 1): void {
    this.params.expRouting = routing;
    this.emit();
  }

  public handleExpressionPedal(val0to127: number): void {
    if (this.params.expRouting === 0) {
      this.setFilterDial(val0to127);
    }
  }

  public setMasterGainDb(db: number): void {
    this.params.masterGainDb = clamp(db, -70, 6);
    this.syncWorklet({ masterGainDb: this.params.masterGainDb });
    this.emit();
  }

  public toggleResample(): void {
    void this.engine.ensureStarted();
    this.isResampling = !this.isResampling;
    this.engine.setResample(this.isResampling);
    this.emit();
  }

  // Dynamic MIDI CC dispatch using configurable mappings
  public handleMidiCC(channel: number, cc: number, value: number): void {
    const ccs = this.mappings.midiCCs;
    const matches = (b: MidiCCBinding) =>
      b.cc === cc && (b.channel === null || b.channel === channel);

    if (matches(ccs.expPedal)) this.handleExpressionPedal(value);
    if (matches(ccs.masterGainCh1)) this.setMasterGainDb(vsScale(value, 0, 127, -70, 0, 1));
    if (matches(ccs.speed)) this.setSpeedContinuous(vsScale(value, 0, 127, -5.0, 5.0, 1));
    if (matches(ccs.chunkmin)) this.setChunkMin(vsScale(value, 0, 127, 30, 90, 1));
    if (matches(ccs.chunkmax)) this.setChunkMax(vsScale(value, 0, 127, 150, 1500, 1));
    if (matches(ccs.tempo)) this.setTempoMs(vsScale(value, 0, 127, 10, 2000, 1));
    if (matches(ccs.filter)) this.setFilterDial(value);
    if (matches(ccs.reverb)) this.setReverbDial(value);
    if (matches(ccs.delayFeedback)) this.setDelayFeedback(vsScale(value, 0, 127, 0.2, 1.0, 1));
    if (matches(ccs.diatonic)) this.setDiatonicDial(value);
    if (matches(ccs.delaySubDiv)) this.setDelaySubDiv(vsScale(value, 0, 127, 1.0, 10.0, 1));
    if (matches(ccs.delayManual)) this.setDelayManualDial(value);
    if (matches(ccs.sampleScope)) this.setSampleScope(vsScale(value, 0, 127, 5.0, 500.0, 1));
    if (matches(ccs.steps)) this.setSteps(Math.round(vsScale(value, 0, 127, 1, 32, 1)));
    if (matches(ccs.cueOffset)) this.setCueOffset(value);
    if (matches(ccs.masterGain)) this.setMasterGainDb(vsScale(value, 0, 127, -70, -1, 1));
  }

  public handleMidiNoteOn(_channel: number, note: number, velocity: number): void {
    if (velocity <= 0) return;

    // Configurable Pad Notes (Pads 1..9)
    for (let pad = 1; pad <= 9; pad++) {
      if (this.mappings.padMidiNotes[pad] === note) {
        this.triggerPad(pad);
        return;
      }
    }

    // Configurable Control Notes
    const notes = this.mappings.midiControlNotes;
    if (note === notes.stepsDec) this.stepSteps(-1);
    else if (note === notes.stepsInc) this.stepSteps(1);
    else if (note === notes.expRouting) this.setExpRouting(this.params.expRouting === 0 ? 1 : 0);
    else if (note === notes.reverse) this.setReverse(!this.params.reverse);
    else if (note === notes.delaySync) this.setDelayTempoSync(!this.params.delayTempoSync);
    else if (note === notes.delaySend) this.setDelaySend(!this.params.delaySend);
    else if (note === notes.resample) this.toggleResample();
  }
}
