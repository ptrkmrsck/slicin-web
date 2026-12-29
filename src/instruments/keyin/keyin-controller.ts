// `keyin` Performance Controller
// Manages Cue Engine (Random / Chronological Scope+Offset / Manual Assign),
// Diatonic Urn-12 Speed Randomizer, Reverse, Resample, Normalize, Capture,
// localStorage persistence, QWERTY layout, MIDI CC Learn, and Built-in MIDI Looper.

import type { LoadedSampleInfo } from '../../audio/engine';
import { loadSampleFromStore, saveSampleToStore } from '../../audio/sample-store';
import { clamp, delayDialToMs, euclideanMod } from '../../audio/scales';
import { KeyinEngine } from './keyin-engine';
import { KeyinMidiLooper, type KeyinLooperState } from './keyin-looper';
import {
  cloneKeyBindings,
  DEFAULT_KEYIN_CC_MAPPINGS,
  DIATONIC_SEMITONES,
  KEYIN_DEFAULTS,
  KEYIN_KEY_PRESETS,
  type CueMode,
  type KeyinCCBinding,
  type KeyinCCMappings,
  type KeyinCCTargetId,
  type KeyinKeyBindings,
  type KeyinKeyPresetId,
  type KeyinPanMode,
  type KeyinParams,
  type KeyinTelemetry,
  type ReverbPlacement,
} from './types';

export interface KeyinSnapshot {
  params: KeyinParams;
  keyBindings: KeyinKeyBindings;
  ccMappings: KeyinCCMappings;
  sample: LoadedSampleInfo | null;
  cuesMs: number[]; // length 32
  selectedVoiceIndex: number; // 0..31 (auto-tracks last pressed voice)
  selectionStartMs: number;
  audioRunning: boolean;
  isResampling: boolean;
  lastDiatonicSemitones: number | null;
  looper: KeyinLooperState;
  telemetry: KeyinTelemetry;
}

const NUM_VOICES = 32;
const STORAGE_KEY = 'keyin_state_v1';

interface PersistedKeyinState {
  params: Partial<KeyinParams>;
  keyBindings: Partial<KeyinKeyBindings>;
  ccMappings: Partial<KeyinCCMappings>;
}

function loadPersistedState(): Partial<PersistedKeyinState> | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<PersistedKeyinState>;
  } catch {
    return null;
  }
}

function savePersistedState(state: PersistedKeyinState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function cloneCCMappings(src: KeyinCCMappings): KeyinCCMappings {
  return {
    filterPos: { ...src.filterPos },
    reverbMix: { ...src.reverbMix },
    speed: { ...src.speed },
    delayTimeMs: { ...src.delayTimeMs },
    delayFeedback: { ...src.delayFeedback },
    masterGainDb: { ...src.masterGainDb },
  };
}

export class KeyinController {
  public readonly engine: KeyinEngine;
  public readonly looper: KeyinMidiLooper;

  private params: KeyinParams = { ...KEYIN_DEFAULTS };
  private keyBindings: KeyinKeyBindings = cloneKeyBindings(KEYIN_KEY_PRESETS.colemak.bindings);
  private ccMappings: KeyinCCMappings = cloneCCMappings(DEFAULT_KEYIN_CC_MAPPINGS);

  private sample: LoadedSampleInfo | null = null;
  private cuesMs: number[] = new Array(NUM_VOICES).fill(0);
  private selectedVoiceIndex = 0;
  private selectionStartMs = 0;
  private isResampling = false;

  // Diatonic urn (12 entries without replacement)
  private diatonicUrn: number[] = [];
  private lastDiatonicSemitones: number | null = 0;

  private looperState: KeyinLooperState = {
    isRecording: false,
    isPlaying: false,
    eventCount: 0,
    loopDurationMs: 0,
  };

  private telemetry: KeyinTelemetry = {
    type: 'telemetry',
    activeVoiceMask: 0,
    activeCount: 0,
    peakL: 0,
    peakR: 0,
    lastPan: 0.5,
    isResampling: false,
    playheadNorms: new Array(NUM_VOICES).fill(-1),
  };

  private listeners = new Set<(snap: KeyinSnapshot) => void>();
  private telemetryListeners = new Set<(t: KeyinTelemetry) => void>();

  constructor() {
    const saved = loadPersistedState();
    if (saved) {
      if (saved.params) {
        this.params = { ...KEYIN_DEFAULTS, ...saved.params };
      }
      if (saved.keyBindings && Array.isArray(saved.keyBindings.voiceKeys) && saved.keyBindings.voiceKeys.length === 13) {
        this.keyBindings = {
          preset: saved.keyBindings.preset ?? 'custom',
          voiceKeys: saved.keyBindings.voiceKeys.slice(0, 13),
          looperRecKey: saved.keyBindings.looperRecKey ?? '\\',
          looperPlayKey: saved.keyBindings.looperPlayKey ?? ']',
        };
      }
      if (saved.ccMappings) {
        this.ccMappings = {
          ...cloneCCMappings(DEFAULT_KEYIN_CC_MAPPINGS),
          ...saved.ccMappings,
        };
      }
    }

    this.engine = new KeyinEngine();
    this.engine.setTelemetryCallback((t) => {
      this.telemetry = t;
      if (this.isResampling && !t.isResampling) {
        this.isResampling = false;
        this.emit();
      }
      for (const cb of this.telemetryListeners) cb(t);
    });
    this.engine.setResampleCallback((info) => {
      this.isResampling = false;
      this.sample = info;
      this.params.cueOffsetMs = 0;
      this.selectionStartMs = 0;
      void saveSampleToStore(info);
      this.regenerateCues();
      this.emit();
    });

    this.looper = new KeyinMidiLooper(
      (voiceIndex, isOn) => {
        if (isOn) {
          this.engine.noteOn(voiceIndex);
        } else {
          this.engine.noteOff(voiceIndex);
        }
      },
      () => {
        this.engine.releaseAll();
      },
      (state) => {
        this.looperState = state;
        this.emit();
      }
    );

    this.syncAllParamsToWorklet();
  }

  public subscribe(cb: (snap: KeyinSnapshot) => void): () => void {
    this.listeners.add(cb);
    cb(this.getSnapshot());
    return () => this.listeners.delete(cb);
  }

  public subscribeTelemetry(cb: (t: KeyinTelemetry) => void): () => void {
    this.telemetryListeners.add(cb);
    return () => this.telemetryListeners.delete(cb);
  }

  public getSnapshot(): KeyinSnapshot {
    return {
      params: { ...this.params },
      keyBindings: cloneKeyBindings(this.keyBindings),
      ccMappings: cloneCCMappings(this.ccMappings),
      sample: this.sample,
      cuesMs: this.cuesMs.slice(),
      selectedVoiceIndex: this.selectedVoiceIndex,
      selectionStartMs: this.selectionStartMs,
      audioRunning: this.engine.isRunning(),
      isResampling: this.isResampling,
      lastDiatonicSemitones: this.lastDiatonicSemitones,
      looper: { ...this.looperState },
      telemetry: this.telemetry,
    };
  }

  public async startAudio(): Promise<void> {
    await this.engine.ensureStarted();
    this.emit();
  }

  public dispose(): void {
    this.looper.dispose();
    this.engine.dispose();
  }

  // ===========================================================================
  // Sample Loading, Capture, Normalize & Resample
  // ===========================================================================

  public async loadFile(file: File): Promise<LoadedSampleInfo> {
    const info = await this.engine.decodeFile(file);
    this.activateSampleInternal(info);
    return info;
  }

  public async loadFromArrayBuffer(ab: ArrayBuffer, name: string): Promise<LoadedSampleInfo> {
    const info = await this.engine.decodeArrayBuffer(ab, name);
    this.activateSampleInternal(info);
    return info;
  }

  public async restoreSavedSample(): Promise<boolean> {
    if (this.sample) return true;
    const saved = await loadSampleFromStore();
    if (!saved || this.sample) return Boolean(this.sample);
    this.activateSampleInternal(saved, false);
    return true;
  }

  public normalizeCurrentBuffer(): { applied: boolean; gainDb: number } {
    const res = this.engine.normalizeCurrentBuffer();
    if (res.applied && res.sample) {
      this.sample = res.sample;
      void saveSampleToStore(res.sample);
      this.emit();
    }
    return { applied: res.applied, gainDb: res.gainDb };
  }

  public toggleResample(): void {
    void this.startAudio();
    this.isResampling = !this.isResampling;
    this.engine.setResample(this.isResampling);
    this.emit();
  }

  private activateSampleInternal(info: LoadedSampleInfo, persist = true): void {
    this.sample = info;
    if (this.params.cueOffsetMs > info.durationMs) {
      this.params.cueOffsetMs = 0;
    }
    this.selectionStartMs = 0;
    if (persist) {
      void saveSampleToStore(info);
    }
    this.engine.activateSample(info);
    this.regenerateCues();
    this.emit();
  }

  // ===========================================================================
  // Cue Engine (Random / Chronological / Manual Assign)
  // ===========================================================================

  public setCueMode(mode: CueMode): void {
    this.params.cueMode = mode;
    this.regenerateCues();
    this.emit();
  }

  public randomizeCues(): void {
    const dur = this.sample?.durationMs ?? 0;
    this.params.cueMode = 'random';
    for (let i = 0; i < NUM_VOICES; i++) {
      this.cuesMs[i] = dur > 0 ? Math.random() * dur : 0;
    }
    this.engine.setCuesMs(this.cuesMs);
    this.emit();
  }

  public setScope(scope: number): void {
    this.params.scope = clamp(scope, 1, 5000);
    if (this.params.cueMode === 'chronological') {
      this.computeChronologicalCues();
    }
    this.emit();
  }

  public setCueOffsetMs(offsetMs: number): void {
    const dur = this.sample?.durationMs ?? 0;
    this.params.cueOffsetMs = dur > 0 ? clamp(offsetMs, 0, dur) : 0;
    if (this.params.cueMode === 'chronological') {
      this.computeChronologicalCues();
    }
    this.emit();
  }

  public setSelectionStartMs(ms: number): void {
    const dur = this.sample?.durationMs ?? 0;
    const clamped = dur > 0 ? clamp(ms, 0, dur) : 0;
    this.selectionStartMs = clamped;
    // Per keyboard_technoself spec: waveform selection live-updates Voice 1
    this.cuesMs[0] = clamped;
    this.engine.setCueMs(0, clamped);
    this.emit();
  }

  public setSelectedVoiceIndex(voiceIndex: number): void {
    this.selectedVoiceIndex = clamp(Math.round(voiceIndex), 0, NUM_VOICES - 1);
    this.emit();
  }

  public assignSelectionToSelectedVoice(): void {
    const idx = this.selectedVoiceIndex;
    this.cuesMs[idx] = this.selectionStartMs;
    this.engine.setCueMs(idx, this.selectionStartMs);
    this.emit();
  }

  private regenerateCues(): void {
    if (this.params.cueMode === 'random') {
      const dur = this.sample?.durationMs ?? 0;
      for (let i = 0; i < NUM_VOICES; i++) {
        this.cuesMs[i] = dur > 0 ? Math.random() * dur : 0;
      }
      this.engine.setCuesMs(this.cuesMs);
    } else {
      this.computeChronologicalCues();
    }
  }

  private computeChronologicalCues(): void {
    const dur = this.sample?.durationMs ?? 0;
    if (dur <= 0) {
      this.cuesMs.fill(0);
      this.engine.setCuesMs(this.cuesMs);
      return;
    }
    const stepMs = dur / Math.max(1, this.params.scope);
    const offset = this.params.cueOffsetMs;
    for (let i = 0; i < NUM_VOICES; i++) {
      this.cuesMs[i] = euclideanMod((i + 1) * stepMs + offset, dur);
    }
    this.engine.setCuesMs(this.cuesMs);
  }

  // ===========================================================================
  // Voice Triggering (QWERTY / MIDI / On-Screen Piano)
  // ===========================================================================

  public noteOn(voiceIndex: number, recordInLooper = true): void {
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES) return;
    void this.startAudio();
    this.selectedVoiceIndex = voiceIndex;
    this.engine.noteOn(voiceIndex);
    if (recordInLooper) {
      this.looper.recordNote(voiceIndex, true);
    }
    this.emit();
  }

  public noteOff(voiceIndex: number, recordInLooper = true): void {
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES) return;
    this.engine.noteOff(voiceIndex);
    if (recordInLooper) {
      this.looper.recordNote(voiceIndex, false);
    }
  }

  public releaseAll(): void {
    this.engine.releaseAll();
  }

  // ===========================================================================
  // Speed, Diatonic Urn-12, Reverse & Keyboard Layout
  // ===========================================================================

  public setSpeedMag(mag: number): void {
    this.params.speedMag = clamp(mag, 0.05, 4.0);
    this.lastDiatonicSemitones = null;
    this.pushRate();
    this.emit();
  }

  public setReverse(rev: boolean): void {
    this.params.reverse = rev;
    this.pushRate();
    this.emit();
  }

  public triggerDiatonicRandom(): void {
    if (this.diatonicUrn.length === 0) {
      this.diatonicUrn = DIATONIC_SEMITONES.slice();
      for (let i = this.diatonicUrn.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = this.diatonicUrn[i];
        this.diatonicUrn[i] = this.diatonicUrn[j];
        this.diatonicUrn[j] = tmp;
      }
    }
    const semitones = this.diatonicUrn.pop()!;
    this.lastDiatonicSemitones = semitones;
    this.params.speedMag = Math.pow(2, semitones / 12);
    this.pushRate();
    this.emit();
  }

  public setLoopEnabled(loop: boolean): void {
    this.params.loopEnabled = loop;
    this.engine.updateParams({ loopEnabled: loop });
    this.emit();
  }

  public setLowestMidiNote(note: number): void {
    this.params.lowestMidiNote = clamp(Math.round(note), 0, 96);
    this.emit();
  }

  public applyKeyPreset(presetId: KeyinKeyPresetId): void {
    this.keyBindings = cloneKeyBindings(KEYIN_KEY_PRESETS[presetId].bindings);
    this.emit();
  }

  public setVoiceKey(voiceIndex: number, key: string): void {
    if (voiceIndex < 0 || voiceIndex >= 13) return;
    const normalized = key === ' ' ? ' ' : key.toLowerCase();
    const next = this.keyBindings.voiceKeys.slice();
    // Avoid duplicate bindings on other voices
    if (normalized) {
      for (let i = 0; i < next.length; i++) {
        if (i !== voiceIndex && next[i] === normalized) next[i] = '';
      }
    }
    next[voiceIndex] = normalized;
    this.keyBindings = {
      ...this.keyBindings,
      preset: 'custom',
      voiceKeys: next,
    };
    this.emit();
  }

  public setLooperRecKey(key: string): void {
    this.keyBindings = {
      ...this.keyBindings,
      preset: 'custom',
      looperRecKey: key === ' ' ? ' ' : key.toLowerCase(),
    };
    this.emit();
  }

  public setLooperPlayKey(key: string): void {
    this.keyBindings = {
      ...this.keyBindings,
      preset: 'custom',
      looperPlayKey: key === ' ' ? ' ' : key.toLowerCase(),
    };
    this.emit();
  }

  public setCCBinding(target: KeyinCCTargetId, binding: KeyinCCBinding): void {
    this.ccMappings[target] = {
      channel: clamp(Math.round(binding.channel), 0, 16),
      cc: clamp(Math.round(binding.cc), 0, 127),
    };
    this.emit();
  }

  public resetCCMappings(): void {
    this.ccMappings = cloneCCMappings(DEFAULT_KEYIN_CC_MAPPINGS);
    this.emit();
  }

  private pushRate(): void {
    const effective = this.params.speedMag * (this.params.reverse ? -1 : 1);
    this.engine.updateParams({ rate: effective });
  }

  // ===========================================================================
  // FX Controls
  // ===========================================================================

  public setFilterPos(pos: number): void {
    this.params.filterPos = clamp(pos, -100, 100);
    this.engine.updateParams({ filterPos: this.params.filterPos });
    this.emit();
  }

  public setFilterQ(q: number): void {
    this.params.filterQ = clamp(q, 1.0, 8.0);
    this.engine.updateParams({ filterQ: this.params.filterQ });
    this.emit();
  }

  public setDelaySend(enabled: boolean): void {
    this.params.delaySend = enabled;
    this.engine.updateParams({ delaySend: enabled });
    this.emit();
  }

  public setDelayTimeMs(ms: number): void {
    this.params.delayTimeMs = clamp(ms, 20, 3000);
    this.engine.updateParams({ delayTimeMs: this.params.delayTimeMs });
    this.emit();
  }

  public setDelayFeedback(fb: number): void {
    this.params.delayFeedback = clamp(fb, 0.2, 0.99);
    this.engine.updateParams({ delayFeedback: this.params.delayFeedback });
    this.emit();
  }

  public setCompressorEnabled(enabled: boolean): void {
    this.params.compressorEnabled = enabled;
    this.engine.updateParams({ compressorEnabled: enabled });
    this.emit();
  }

  public setPanMode(mode: KeyinPanMode): void {
    this.params.panMode = mode;
    this.engine.updateParams({ panMode: mode });
    this.emit();
  }

  public setReverbMix(mix0to127: number): void {
    this.params.reverbMix = clamp(mix0to127, 0, 127);
    this.engine.updateParams({ reverbMix: this.params.reverbMix });
    this.emit();
  }

  public setReverbPlacement(placement: ReverbPlacement): void {
    this.params.reverbPlacement = placement;
    this.engine.updateParams({ reverbPlacement: placement });
    this.emit();
  }

  public setMasterGainDb(db: number): void {
    this.params.masterGainDb = clamp(db, -70, 6);
    this.engine.updateParams({ masterGainDb: this.params.masterGainDb });
    this.emit();
  }

  public resetParams(): void {
    this.params = { ...KEYIN_DEFAULTS };
    this.lastDiatonicSemitones = 0;
    this.diatonicUrn = [];
    this.syncAllParamsToWorklet();
    this.regenerateCues();
    this.emit();
  }

  // ===========================================================================
  // MIDI Input Handlers (Notes + Learned/Spec CCs)
  // ===========================================================================

  public handleMidiNote(note: number, velocity: number): void {
    const voiceIndex = note - this.params.lowestMidiNote;
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES) return;
    if (velocity > 0) {
      this.noteOn(voiceIndex, true);
    } else {
      this.noteOff(voiceIndex, true);
    }
  }

  public handleMidiCC(channel: number, cc: number, value: number): void {
    const v = clamp(value, 0, 127);
    const match = (b: KeyinCCBinding) => b.cc === cc && (b.channel === 0 || b.channel === channel);

    // Learned / configurable CC mappings
    if (match(this.ccMappings.reverbMix)) {
      this.setReverbMix(v);
      return;
    }
    if (match(this.ccMappings.masterGainDb)) {
      this.setMasterGainDb(-70 + (v / 127) * 76);
      return;
    }
    if (match(this.ccMappings.filterPos)) {
      this.setFilterPos(-100 + (v / 127) * 200);
      return;
    }
    if (match(this.ccMappings.speed)) {
      const rate = -0.2 + (v / 127) * 2.2;
      if (rate < 0) {
        this.params.reverse = true;
        this.params.speedMag = Math.max(0.05, Math.abs(rate));
      } else {
        this.params.reverse = false;
        this.params.speedMag = Math.max(0.05, rate);
      }
      this.lastDiatonicSemitones = null;
      this.pushRate();
      this.emit();
      return;
    }
    if (match(this.ccMappings.delayTimeMs)) {
      this.setDelayTimeMs(delayDialToMs(v));
      return;
    }
    if (match(this.ccMappings.delayFeedback)) {
      this.setDelayFeedback(0.2 + (v / 127) * 0.79);
      return;
    }

    // Spec Ch 1 legacy fallbacks (keyboard_technoself / miditechnoself)
    if (channel === 1 && cc === 18) {
      this.setReverbMix(v);
    } else if (channel === 1 && cc === 80) {
      this.setMasterGainDb(-70 + (v / 127) * 76);
    } else if (channel === 1 && cc === 16) {
      this.setFilterPos(-95 + (v / 127) * 190);
    }
  }

  private syncAllParamsToWorklet(): void {
    this.engine.updateParams({
      loopEnabled: this.params.loopEnabled,
      rate: this.params.speedMag * (this.params.reverse ? -1 : 1),
      filterPos: this.params.filterPos,
      filterQ: this.params.filterQ,
      delaySend: this.params.delaySend,
      delayTimeMs: this.params.delayTimeMs,
      delayFeedback: this.params.delayFeedback,
      compressorEnabled: this.params.compressorEnabled,
      panMode: this.params.panMode,
      reverbMix: this.params.reverbMix,
      reverbPlacement: this.params.reverbPlacement,
      masterGainDb: this.params.masterGainDb,
    });
  }

  private emit(): void {
    savePersistedState({
      params: this.params,
      keyBindings: this.keyBindings,
      ccMappings: this.ccMappings,
    });
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
  }
}
