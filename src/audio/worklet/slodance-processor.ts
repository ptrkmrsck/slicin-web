// Slodance (vs.block~) AudioWorkletProcessor
// Handles 100-voice granular/slice playback, sample-accurate clocking (including 15 ms grainFreeze),
// Cue Stepper, stereo FX chain (pan2 -> plate reverb -> parallel mono feedback delay -> biquad LP -> bus comp),
// zero-latency in-RAM live resampling, and Master Gain.

import {
  MAGIC_DEFAULTS,
  type MainToWorkletMessage,
  type PanMode,
  type WorkletParamsUpdate,
  type WorkletTelemetry,
} from '../types';
import { dbToGain, euclideanMod, filterDialToHz } from '../scales';
import { VoicePool } from './voice-pool';
import { PlateReverb } from './plate-reverb';
import { FeedbackDelay } from './feedback-delay';
import { StereoBiquadLP } from './biquad-lp';
import { StereoBusCompressor } from './compressor';

const HALF_PI = Math.PI * 0.5;
const RESAMPLE_CHUNK_SIZE = 48000;
const MAX_RESAMPLE_SECONDS = 60;

class SlodanceProcessor extends AudioWorkletProcessor {
  private readonly voicePool: VoicePool;
  private readonly reverb: PlateReverb;
  private readonly delay: FeedbackDelay;
  private readonly filter: StereoBiquadLP;
  private readonly compressor: StereoBusCompressor;

  // DSP parameters
  private fadein = MAGIC_DEFAULTS.fadein;
  private fadeout = MAGIC_DEFAULTS.fadeout;
  private reverseMode: 0 | 1 = MAGIC_DEFAULTS.reverseMode;

  private metonoff = MAGIC_DEFAULTS.metonoff;
  private repeatMetro = MAGIC_DEFAULTS.repeatMetro;
  private tempoMs = MAGIC_DEFAULTS.tempo;
  private sampleScope = MAGIC_DEFAULTS.sampleScope;
  private steps = MAGIC_DEFAULTS.steps;
  private cueOffset = MAGIC_DEFAULTS.cueOffset;
  private speed = MAGIC_DEFAULTS.speed;
  private durationMs = MAGIC_DEFAULTS.duration;
  private grainFreeze = MAGIC_DEFAULTS.grainFreeze;
  private randomPan = MAGIC_DEFAULTS.randomPan;
  private panMode: PanMode = MAGIC_DEFAULTS.panMode;

  // Stepper & sample-accurate clock state
  private stepCounter = 0;
  private cueAccumMs = 0;
  private currentCueMs = 0;
  private mainMetroSamplesRemaining = 0;
  private repeatMetroSamplesRemaining = 0;

  // Post-sum pan2 state (authentic mode, 5 ms smoothed to prevent step clicks)
  private currentPan = 0.5;
  private panGainL = Math.cos(HALF_PI * 0.5);
  private panGainR = Math.sin(HALF_PI * 0.5);
  private targetPanGainL = Math.cos(HALF_PI * 0.5);
  private targetPanGainR = Math.sin(HALF_PI * 0.5);
  private readonly panSmoothCoeff: number;

  // Master gain smoothing (10 ms)
  private masterGain = dbToGain(MAGIC_DEFAULTS.masterGainDb);
  private targetMasterGain = dbToGain(MAGIC_DEFAULTS.masterGainDb);
  private readonly masterGainSmoothCoeff: number;

  // Live resampling (pre-master-gain stereo tap)
  private isResampling = false;
  private resampleChunksL: Float32Array[] = [];
  private resampleChunksR: Float32Array[] = [];
  private resampleWriteIdx = 0;
  private resampleTotalSamples = 0;
  private readonly maxResampleSamples: number;

  // Telemetry (~30 Hz)
  private readonly telemetryIntervalSamples: number;
  private telemetryCounter = 0;
  private peakL = 0;
  private peakR = 0;
  private lastSliceCueMs = 0;
  private lastSliceDurMs = MAGIC_DEFAULTS.duration;
  private lastSliceSpeed = MAGIC_DEFAULTS.speed;

  // Reusable scratch tuples to avoid GC in process()
  private readonly voiceOut: [number, number] = [0, 0];
  private readonly verbOut: [number, number] = [0, 0];
  private readonly filtOut: [number, number] = [0, 0];
  private readonly compOut: [number, number] = [0, 0];

  constructor() {
    super();
    this.voicePool = new VoicePool(sampleRate);
    this.reverb = new PlateReverb(sampleRate);
    this.delay = new FeedbackDelay(sampleRate);
    this.filter = new StereoBiquadLP(sampleRate);
    this.compressor = new StereoBusCompressor(sampleRate);

    this.filter.setCutoffHz(filterDialToHz(MAGIC_DEFAULTS.filterDial));
    this.delay.setDelayTimeMs(MAGIC_DEFAULTS.delayTimeMs);
    this.delay.setFeedback(MAGIC_DEFAULTS.delayFeedback);
    this.delay.setSend(MAGIC_DEFAULTS.delaySend);

    this.panSmoothCoeff = 1 - Math.exp(-1 / (0.005 * sampleRate)); // 5 ms pan smoothing
    this.masterGainSmoothCoeff = 1 - Math.exp(-1 / (0.01 * sampleRate));
    this.telemetryIntervalSamples = Math.max(128, Math.round(sampleRate / 30));
    this.maxResampleSamples = Math.round(sampleRate * MAX_RESAMPLE_SECONDS);

    this.port.onmessage = (event: MessageEvent<MainToWorkletMessage>) => {
      this.handleMessage(event.data);
    };
  }

  private handleMessage(msg: MainToWorkletMessage): void {
    switch (msg.type) {
      case 'loadBuffer': {
        this.voicePool.setBuffer(msg.channels, msg.sampleRate);
        this.stepCounter = 0;
        this.cueAccumMs = 0;
        this.recomputeCurrentCue();
        break;
      }
      case 'setParams': {
        this.applyParams(msg.params);
        break;
      }
      case 'triggerStep': {
        this.fireStepTrigger();
        break;
      }
      case 'triggerRepeat': {
        this.fireRepeatTrigger();
        break;
      }
      case 'resetStepper': {
        this.stepCounter = 0;
        this.cueAccumMs = 0;
        this.recomputeCurrentCue();
        break;
      }
      case 'setResample': {
        if (msg.recording && !this.isResampling) {
          this.startResampling();
        } else if (!msg.recording && this.isResampling) {
          this.stopResamplingAndSwap();
        }
        break;
      }
    }
  }

  private applyParams(p: WorkletParamsUpdate): void {
    if (p.fadein !== undefined) this.fadein = Math.max(0, p.fadein);
    if (p.fadeout !== undefined) this.fadeout = Math.max(0, p.fadeout);
    if (p.reverseMode !== undefined) this.reverseMode = p.reverseMode;

    if (p.tempo !== undefined) {
      this.tempoMs = Math.max(5, Math.min(5000, p.tempo));
      const periodSamples = this.tempoToSamples();
      if (this.mainMetroSamplesRemaining > periodSamples) {
        this.mainMetroSamplesRemaining = periodSamples;
      }
      if (this.repeatMetroSamplesRemaining > periodSamples) {
        this.repeatMetroSamplesRemaining = periodSamples;
      }
    }

    if (p.metonoff !== undefined) {
      const wasOff = !this.metonoff;
      this.metonoff = p.metonoff;
      if (this.metonoff && wasOff) {
        // Fire immediately when metro turns ON (Max metro behavior)
        this.fireStepTrigger();
        this.mainMetroSamplesRemaining = this.tempoToSamples();
      }
    }

    if (p.repeatMetro !== undefined) {
      const wasOff = !this.repeatMetro;
      this.repeatMetro = p.repeatMetro;
      if (this.repeatMetro && wasOff) {
        this.repeatMetroSamplesRemaining = this.tempoToSamples();
      }
    }

    if (p.sampleScope !== undefined) {
      this.sampleScope = Math.max(1, p.sampleScope);
    }

    if (p.steps !== undefined) {
      this.steps = Math.max(1, Math.min(32, Math.round(p.steps)));
      if (this.stepCounter >= this.steps) {
        this.stepCounter = 0;
      }
    }

    if (p.cueOffset !== undefined) {
      this.cueOffset = Math.max(0, Math.min(127, p.cueOffset));
      this.recomputeCurrentCue();
    }

    if (p.speed !== undefined) this.speed = p.speed;
    if (p.duration !== undefined) this.durationMs = Math.max(5, p.duration);
    if (p.grainFreeze !== undefined) this.grainFreeze = p.grainFreeze;
    if (p.randomPan !== undefined) {
      this.randomPan = p.randomPan;
      if (!this.randomPan) {
        this.setPan(63 / 127);
      }
    }
    if (p.panMode !== undefined) this.panMode = p.panMode;

    if (p.reverbDry !== undefined || p.reverbWet !== undefined) {
      this.reverb.setMix(
        p.reverbDry ?? 1.0,
        p.reverbWet ?? 0.05
      );
    }
    if (p.reverbSize !== undefined) this.reverb.setSize(p.reverbSize);
    if (p.reverbDecay !== undefined) this.reverb.setDecay(p.reverbDecay);
    if (p.reverbDamping !== undefined) this.reverb.setDamping(p.reverbDamping);

    if (p.delaySend !== undefined) this.delay.setSend(p.delaySend);
    if (p.delayTimeMs !== undefined) this.delay.setDelayTimeMs(p.delayTimeMs);
    if (p.delayFeedback !== undefined) this.delay.setFeedback(p.delayFeedback);

    if (p.filterCutoffHz !== undefined) this.filter.setCutoffHz(p.filterCutoffHz);
    if (p.masterGainDb !== undefined) this.targetMasterGain = dbToGain(p.masterGainDb);
  }

  private tempoToSamples(): number {
    return Math.max(64, Math.round((this.tempoMs * 0.001) * sampleRate));
  }

  private setPan(norm0to1: number): void {
    this.currentPan = Math.max(0, Math.min(1, norm0to1));
    this.targetPanGainL = Math.cos(HALF_PI * this.currentPan);
    this.targetPanGainR = Math.sin(HALF_PI * this.currentPan);
  }

  private pickPanForTrigger(): number {
    const pan = this.randomPan ? Math.random() : 63 / 127;
    this.setPan(pan);
    return pan;
  }

  private recomputeCurrentCue(): void {
    const fileDur = this.voicePool.getBufferDurationMs();
    if (fileDur <= 0) {
      this.currentCueMs = 0;
      return;
    }
    const offsetMs = (this.cueOffset / 127) * fileDur;
    const wrappedAccum = euclideanMod(this.cueAccumMs, fileDur);
    this.currentCueMs = euclideanMod(wrappedAccum + offsetMs, fileDur);
  }

  /**
   * Main Step Trigger (r bang / metro):
   * 1. Pick pan
   * 2. Advance stepCounter (0..steps-1); on wrap to 0, reset cueAccum to 0
   * 3. Otherwise advance cueAccum by cueinc = filedur / sampleScope
   * 4. Compute cue = mod(cueAccum, filedur) + cueOffset
   * 5. Launch voice in VoicePool
   */
  private fireStepTrigger(): void {
    const fileDur = this.voicePool.getBufferDurationMs();
    if (fileDur <= 0) return;

    const pan = this.pickPanForTrigger();
    const cueinc = fileDur / Math.max(1, this.sampleScope);

    if (this.grainFreeze) {
      // Scatter grain randomly inside the Freeze blur window (breaks 7.4 Hz stepping flutter)
      const windowMs = Math.max(0, this.steps - 1) * cueinc;
      this.cueAccumMs = Math.random() * windowMs;
    } else if (this.steps <= 1) {
      this.stepCounter = 0;
      this.cueAccumMs = 0;
    } else {
      if (this.stepCounter === 0) {
        this.cueAccumMs = 0;
      } else {
        this.cueAccumMs += cueinc;
      }
      this.stepCounter = (this.stepCounter + 1) % this.steps;
    }

    this.recomputeCurrentCue();
    this.triggerVoiceAtCurrentCue(pan);
  }

  /**
   * Repeat Trigger (r rep / Pad 5, 6, 8):
   * Bypasses stepCounter and cue accumulator; re-triggers the exact same cue.
   */
  private fireRepeatTrigger(): void {
    const fileDur = this.voicePool.getBufferDurationMs();
    if (fileDur <= 0) return;

    const pan = this.pickPanForTrigger();
    this.recomputeCurrentCue();
    this.triggerVoiceAtCurrentCue(pan);
  }

  private triggerVoiceAtCurrentCue(pan: number): void {
    // Subtle ±5 cent per-grain micro-detune during Freeze eliminates phase comb-filtering
    const grainSpeed = this.grainFreeze
      ? this.speed * Math.pow(2, ((Math.random() * 2 - 1) * 5) / 1200)
      : this.speed;
    const perVoice = this.panMode === 'perVoice' || this.grainFreeze;

    this.voicePool.trigger(
      grainSpeed,
      this.currentCueMs,
      this.durationMs,
      this.fadein,
      this.fadeout,
      1.0,
      pan,
      this.reverseMode,
      perVoice
    );
    this.lastSliceCueMs = this.currentCueMs;
    this.lastSliceDurMs = this.durationMs;
    this.lastSliceSpeed = grainSpeed;
  }

  private startResampling(): void {
    this.isResampling = true;
    this.resampleChunksL = [new Float32Array(RESAMPLE_CHUNK_SIZE)];
    this.resampleChunksR = [new Float32Array(RESAMPLE_CHUNK_SIZE)];
    this.resampleWriteIdx = 0;
    this.resampleTotalSamples = 0;
  }

  private stopResamplingAndSwap(): void {
    this.isResampling = false;
    const total = this.resampleTotalSamples;
    if (total < 128) {
      this.resampleChunksL = [];
      this.resampleChunksR = [];
      return;
    }

    const outL = new Float32Array(total);
    const outR = new Float32Array(total);
    let offset = 0;
    for (let c = 0; c < this.resampleChunksL.length; c++) {
      const len = Math.min(RESAMPLE_CHUNK_SIZE, total - offset);
      if (len <= 0) break;
      outL.set(this.resampleChunksL[c].subarray(0, len), offset);
      outR.set(this.resampleChunksR[c].subarray(0, len), offset);
      offset += len;
    }

    this.resampleChunksL = [];
    this.resampleChunksR = [];
    this.resampleTotalSamples = 0;
    this.resampleWriteIdx = 0;

    // Atomic zero-latency swap into active soundblocks buffer
    this.voicePool.setBuffer([outL, outR], sampleRate);
    this.stepCounter = 0;
    this.cueAccumMs = 0;
    this.recomputeCurrentCue();

    // Send copy back to main thread for waveform display
    const copyL = new Float32Array(outL);
    const copyR = new Float32Array(outR);
    this.port.postMessage(
      {
        type: 'resampleComplete',
        channels: [copyL, copyR],
        sampleRate,
      },
      [copyL.buffer, copyR.buffer]
    );
  }

  private recordResampleSample(l: number, r: number): void {
    if (this.resampleTotalSamples >= this.maxResampleSamples) {
      this.stopResamplingAndSwap();
      return;
    }
    if (this.resampleWriteIdx >= RESAMPLE_CHUNK_SIZE) {
      this.resampleChunksL.push(new Float32Array(RESAMPLE_CHUNK_SIZE));
      this.resampleChunksR.push(new Float32Array(RESAMPLE_CHUNK_SIZE));
      this.resampleWriteIdx = 0;
    }
    const last = this.resampleChunksL.length - 1;
    this.resampleChunksL[last][this.resampleWriteIdx] = l;
    this.resampleChunksR[last][this.resampleWriteIdx] = r;
    this.resampleWriteIdx++;
    this.resampleTotalSamples++;
  }

  public process(
    _inputs: Float32Array[][],
    outputs: Float32Array[][]
  ): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : output[0];
    const frames = outL.length;
    const perVoicePan = this.panMode === 'perVoice' || this.grainFreeze;

    for (let i = 0; i < frames; i++) {
      // Sample-accurate Main Step Metro (metonoff; ±25% timing jitter during Freeze)
      if (this.metonoff) {
        this.mainMetroSamplesRemaining--;
        if (this.mainMetroSamplesRemaining <= 0) {
          this.fireStepTrigger();
          const basePeriod = this.tempoToSamples();
          this.mainMetroSamplesRemaining = this.grainFreeze
            ? Math.max(64, Math.round(basePeriod * (0.75 + Math.random() * 0.5)))
            : basePeriod;
        }
      }

      // Sample-accurate Repeat Metro (Pad 8)
      if (this.repeatMetro) {
        this.repeatMetroSamplesRemaining--;
        if (this.repeatMetroSamplesRemaining <= 0) {
          this.fireRepeatTrigger();
          this.repeatMetroSamplesRemaining = this.tempoToSamples();
        }
      }

      // 1. Voice Pool
      this.voicePool.renderSample(this.voiceOut, perVoicePan);

      // 2. Stereo Panner (pan2 in authentic mode with 5 ms smoothing, already panned in perVoice mode)
      let pL: number;
      let pR: number;
      if (perVoicePan) {
        pL = this.voiceOut[0];
        pR = this.voiceOut[1];
      } else {
        this.panGainL += (this.targetPanGainL - this.panGainL) * this.panSmoothCoeff;
        this.panGainR += (this.targetPanGainR - this.panGainR) * this.panSmoothCoeff;
        const mono = this.voiceOut[0];
        pL = mono * this.panGainL;
        pR = mono * this.panGainR;
      }

      // 3. Stereo Plate Reverb (2x 264.reverb~ / yafr2)
      this.reverb.processSample(pL, pR, this.verbOut);

      // 4. Parallel Mono Feedback Delay (post-reverb L+R -> tapin~ 10000 -> *0.5 -> L & R)
      const delReturn = this.delay.processSample(this.verbOut[0], this.verbOut[1]);

      // 5. Stereo 2nd-Order Lowpass Filter (Q=1.2)
      this.filter.processSample(
        this.verbOut[0] + delReturn,
        this.verbOut[1] + delReturn,
        this.filtOut
      );

      // 6. Stereo Bus Compressor (omx.comp~)
      this.compressor.processSample(this.filtOut[0], this.filtOut[1], this.compOut);

      // 7. Live Resample Tap (pre-master-gain, matching send~ chan1/chan2 post-omx.comp~)
      if (this.isResampling) {
        this.recordResampleSample(this.compOut[0], this.compOut[1]);
      }

      // 8. Master Gain (10 ms smoothed, -70 dB = hard mute)
      this.masterGain += (this.targetMasterGain - this.masterGain) * this.masterGainSmoothCoeff;
      const finalL = this.compOut[0] * this.masterGain;
      const finalR = this.compOut[1] * this.masterGain;

      outL[i] = finalL;
      if (outR !== outL) outR[i] = finalR;

      const absL = Math.abs(finalL);
      const absR = Math.abs(finalR);
      if (absL > this.peakL) this.peakL = absL;
      if (absR > this.peakR) this.peakR = absR;

      this.telemetryCounter++;
      if (this.telemetryCounter >= this.telemetryIntervalSamples) {
        this.telemetryCounter = 0;
        const telemetry: WorkletTelemetry = {
          type: 'telemetry',
          cueMs: this.currentCueMs,
          fileDurMs: this.voicePool.getBufferDurationMs(),
          stepIndex: this.stepCounter,
          activeVoices: this.voicePool.getActiveCount(),
          peakL: this.peakL,
          peakR: this.peakR,
          isResampling: this.isResampling,
          resampleDurationMs: (this.resampleTotalSamples / sampleRate) * 1000,
          lastSliceCueMs: this.lastSliceCueMs,
          lastSliceDurMs: this.lastSliceDurMs,
          lastSliceSpeed: this.lastSliceSpeed,
          lastPan: this.currentPan,
        };
        this.port.postMessage(telemetry);
        this.peakL = 0;
        this.peakR = 0;
      }
    }

    return true;
  }
}

registerProcessor('slodance-processor', SlodanceProcessor);
