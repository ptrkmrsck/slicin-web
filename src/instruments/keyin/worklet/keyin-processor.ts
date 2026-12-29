// `keyin` AudioWorkletProcessor
// Full unified signal chain:
//   32-Voice Polyphonic Varispeed Engine -> Bitcrusher (degrade~)
//   -> [Optional Pre-Filter Reverb] -> One-Knob DJ Filter (LP/Bypass/HP 30ms xfade)
//   -> Parallel Send Feedback Delay (10s, 100ms glide, tanh fb, -6dB return)
//   -> Dynamics Compressor -> Random Equal-Power Panner (Global or Per-Voice)
//   -> [Default Post-Pan Plate Reverb] -> Master Gain (-70..+6 dB)

import { dbToGain } from '../../../audio/scales';
import { PlateReverb } from '../../../audio/worklet/plate-reverb';
import { FeedbackDelay } from '../../../audio/worklet/feedback-delay';
import { StereoBusCompressor } from '../../../audio/worklet/compressor';
import {
  KEYIN_DEFAULTS,
  type KeyinMainToWorkletMessage,
  type KeyinPanMode,
  type KeyinTelemetry,
  type KeyinWorkletParams,
  type ReverbPlacement,
} from '../types';
import { PolyVoiceEngine } from './poly-voices';
import { OneKnobFilter } from './one-knob-filter';

const HALF_PI = Math.PI * 0.5;
const RESAMPLE_CHUNK_SIZE = 48000;
const MAX_RESAMPLE_SECONDS = 60;

class KeyinProcessor extends AudioWorkletProcessor {
  private readonly voices: PolyVoiceEngine;
  private readonly filter: OneKnobFilter;
  private readonly delay: FeedbackDelay;
  private readonly compressor: StereoBusCompressor;
  private readonly reverb: PlateReverb;

  private panMode: KeyinPanMode = KEYIN_DEFAULTS.panMode;
  private reverbPlacement: ReverbPlacement = KEYIN_DEFAULTS.reverbPlacement;
  private compressorEnabled = KEYIN_DEFAULTS.compressorEnabled;

  // Global random equal-power pan2 with 5 ms gain smoothing
  private lastPan = 0.5;
  private panL = Math.cos(HALF_PI * 0.5);
  private panR = Math.sin(HALF_PI * 0.5);
  private targetPanL = Math.cos(HALF_PI * 0.5);
  private targetPanR = Math.sin(HALF_PI * 0.5);
  private readonly panSmoothCoeff: number;

  // Master gain (10 ms smoothing)
  private masterGain = dbToGain(KEYIN_DEFAULTS.masterGainDb);
  private targetMasterGain = dbToGain(KEYIN_DEFAULTS.masterGainDb);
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
  private readonly playheadNorms: number[] = new Array(32).fill(-1);

  // Reusable scratch tuples to avoid GC in process()
  private readonly voiceOut: [number, number] = [0, 0];
  private readonly filtOut: [number, number] = [0, 0];
  private readonly compOut: [number, number] = [0, 0];
  private readonly verbOut: [number, number] = [0, 0];

  constructor() {
    super();
    this.voices = new PolyVoiceEngine(sampleRate);
    this.filter = new OneKnobFilter(sampleRate);
    this.delay = new FeedbackDelay(sampleRate);
    this.compressor = new StereoBusCompressor(sampleRate);
    this.reverb = new PlateReverb(sampleRate);

    // Apply exact spec startup defaults
    this.voices.setLoopEnabled(KEYIN_DEFAULTS.loopEnabled);
    this.voices.setRate(KEYIN_DEFAULTS.speedMag);

    this.filter.setPosition(KEYIN_DEFAULTS.filterPos);
    this.filter.setResonance(KEYIN_DEFAULTS.filterQ);

    this.delay.setSend(KEYIN_DEFAULTS.delaySend);
    this.delay.setDelayTimeMs(KEYIN_DEFAULTS.delayTimeMs);
    this.delay.setFeedback(KEYIN_DEFAULTS.delayFeedback);

    // Fixed yafr2 startup tuning (Size 60 -> 0.761, Decay 100 -> 0.719, Damping 122 -> ~8.56 kHz)
    this.reverb.setSize(60);
    this.reverb.setDecay(100);
    this.reverb.setDamping(122);
    this.applyReverbMix(KEYIN_DEFAULTS.reverbMix);

    this.panSmoothCoeff = 1 - Math.exp(-1 / (0.005 * sampleRate)); // 5 ms
    this.masterGainSmoothCoeff = 1 - Math.exp(-1 / (0.01 * sampleRate)); // 10 ms
    this.telemetryIntervalSamples = Math.max(128, Math.round(sampleRate / 30));
    this.maxResampleSamples = Math.round(sampleRate * MAX_RESAMPLE_SECONDS);

    this.port.onmessage = (event: MessageEvent<KeyinMainToWorkletMessage>) => {
      this.handleMessage(event.data);
    };
  }

  private applyReverbMix(mix0to127: number): void {
    const m = Math.max(0, Math.min(127, mix0to127)) / 127;
    this.reverb.setMix(1 - m, m);
  }

  private triggerRandomPan(): number {
    const panInt = Math.floor(Math.random() * 128); // 0..127
    const norm = panInt / 127;
    this.lastPan = norm;
    const theta = norm * HALF_PI;
    this.targetPanL = Math.cos(theta);
    this.targetPanR = Math.sin(theta);
    return norm;
  }

  private handleMessage(msg: KeyinMainToWorkletMessage): void {
    switch (msg.type) {
      case 'loadBuffer': {
        this.voices.setBuffer(msg.channels, msg.sampleRate);
        break;
      }
      case 'setCues': {
        this.voices.setCuesMs(msg.cuesMs);
        break;
      }
      case 'setCue': {
        this.voices.setCueMs(msg.voiceIndex, msg.cueMs);
        break;
      }
      case 'noteOn': {
        const pan = this.triggerRandomPan();
        this.voices.noteOn(msg.voiceIndex, pan);
        break;
      }
      case 'noteOff': {
        this.voices.noteOff(msg.voiceIndex);
        break;
      }
      case 'releaseAll': {
        this.voices.releaseAll();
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
      case 'setParams': {
        this.applyParams(msg.params);
        break;
      }
    }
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

    // Atomic zero-latency swap into active voices buffer
    this.voices.setBuffer([outL, outR], sampleRate);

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

  private applyParams(p: KeyinWorkletParams): void {
    if (p.loopEnabled !== undefined) this.voices.setLoopEnabled(p.loopEnabled);
    if (p.rate !== undefined) this.voices.setRate(p.rate);

    if (p.filterPos !== undefined) this.filter.setPosition(p.filterPos);
    if (p.filterQ !== undefined) this.filter.setResonance(p.filterQ);

    if (p.delaySend !== undefined) this.delay.setSend(p.delaySend);
    if (p.delayTimeMs !== undefined) this.delay.setDelayTimeMs(p.delayTimeMs);
    if (p.delayFeedback !== undefined) this.delay.setFeedback(Math.min(0.99, p.delayFeedback));

    if (p.compressorEnabled !== undefined) this.compressorEnabled = p.compressorEnabled;
    if (p.panMode !== undefined) this.panMode = p.panMode;
    if (p.reverbMix !== undefined) this.applyReverbMix(p.reverbMix);
    if (p.reverbPlacement !== undefined) this.reverbPlacement = p.reverbPlacement;
    if (p.masterGainDb !== undefined) this.targetMasterGain = dbToGain(p.masterGainDb);
  }

  public process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : output[0];
    const frames = outL.length;
    const perVoicePan = this.panMode === 'perVoice';
    const preFilterVerb = this.reverbPlacement === 'preFilter';

    for (let i = 0; i < frames; i++) {
      // 1. 32-Voice Polyphonic Varispeed Engine
      this.voices.renderSample(this.voiceOut, perVoicePan);

      let sigL = this.voiceOut[0];
      let sigR = this.voiceOut[1];

      // Optional Pre-Filter Reverb (miditechnoself shoegaze routing)
      if (preFilterVerb) {
        this.reverb.processSample(sigL, sigR, this.verbOut);
        sigL = this.verbOut[0];
        sigR = this.verbOut[1];
      }

      // 3. One-Knob DJ Filter (LP / Bypass / HP, 30 ms xfade)
      this.filter.processSample(sigL, sigR, this.filtOut);
      sigL = this.filtOut[0];
      sigR = this.filtOut[1];

      // 4. Parallel Send Feedback Delay (10 s, 100 ms glide, tanh fb, * 0.5 return)
      // Pass 0.5 * L and 0.5 * R so FeedbackDelay's (inL + inR) receives unity mono sum
      const delReturn = this.delay.processSample(sigL * 0.5, sigR * 0.5);
      sigL += delReturn;
      sigR += delReturn;

      // 5. Dynamics Compressor (omx.comp~)
      if (this.compressorEnabled) {
        this.compressor.processSample(sigL, sigR, this.compOut);
        sigL = this.compOut[0];
        sigR = this.compOut[1];
      }

      // 6. Global Random Equal-Power Panner (pan2) when in classic Global Pan mode
      if (!perVoicePan) {
        this.panL += (this.targetPanL - this.panL) * this.panSmoothCoeff;
        this.panR += (this.targetPanR - this.panR) * this.panSmoothCoeff;
        const mono = (sigL + sigR) * 0.5;
        sigL = mono * this.panL;
        sigR = mono * this.panR;
      }

      // 7. Default Post-Pan Dual-Mono Plate Reverb (264.reverb~ / yafr2)
      if (!preFilterVerb) {
        this.reverb.processSample(sigL, sigR, this.verbOut);
        sigL = this.verbOut[0];
        sigR = this.verbOut[1];
      }

      // Live resample tap (pre-master-gain stereo bus)
      if (this.isResampling) {
        this.recordResampleSample(sigL, sigR);
      }

      // 8. Master Gain (10 ms smoothed, -70 dB = hard mute)
      this.masterGain += (this.targetMasterGain - this.masterGain) * this.masterGainSmoothCoeff;
      const finalL = sigL * this.masterGain;
      const finalR = sigR * this.masterGain;

      outL[i] = finalL;
      if (outR !== outL) outR[i] = finalR;

      const absL = Math.abs(finalL);
      const absR = Math.abs(finalR);
      if (absL > this.peakL) this.peakL = absL;
      if (absR > this.peakR) this.peakR = absR;

      this.telemetryCounter++;
      if (this.telemetryCounter >= this.telemetryIntervalSamples) {
        this.telemetryCounter = 0;
        const { mask, count } = this.voices.getActiveTelemetry(this.playheadNorms);
        const telemetry: KeyinTelemetry = {
          type: 'telemetry',
          activeVoiceMask: mask,
          activeCount: count,
          peakL: this.peakL,
          peakR: this.peakR,
          lastPan: this.lastPan,
          isResampling: this.isResampling,
          playheadNorms: this.playheadNorms.slice(),
        };
        this.port.postMessage(telemetry);
        this.peakL = 0;
        this.peakR = 0;
      }
    }

    return true;
  }
}

registerProcessor('keyin-processor', KeyinProcessor);
