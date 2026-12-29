// 100-voice polyphonic vs.p-block~ slice/granular engine
// - Oldest-voice stealing (@steal 1)
// - Cubic Hermite interpolated buffer reader with wrap-around looping (groove~ loop 1)
// - Exact reverse_mode = 0 window alignment: start = cue + duration * |speed| when speed < 0
// - 3-stage linear trapezoid envelope (fadein -> sustain -> fadeout)

import { euclideanMod } from '../scales';

const MAX_VOICES = 100;
const HALF_PI = Math.PI * 0.5;
const INV_SQRT2 = Math.SQRT1_2; // cos(pi/4) = 0.70710678 (-3.01 dB)

interface Voice {
  active: boolean;
  age: number;         // monotonic trigger counter for oldest-voice stealing
  readPos: number;     // fractional sample index in source buffer
  rate: number;        // samples advanced per output sample (speed * bufSR / ctxSR)
  envSample: number;   // samples elapsed since trigger
  fadeInSamples: number;
  sustainEndSamples: number;
  totalSamples: number;
  amp: number;
  gainL: number;
  gainR: number;
}

export class VoicePool {
  private readonly voices: Voice[];
  private bufL: Float32Array = new Float32Array(0);
  private bufR: Float32Array = new Float32Array(0);
  private bufLen = 0;
  private bufSampleRate = 48000;
  private ctxSampleRate: number;
  private triggerSerial = 0;
  private overlapGain = 1.0;
  private readonly overlapSmoothCoeff: number;

  constructor(ctxSampleRate: number) {
    this.ctxSampleRate = ctxSampleRate;
    this.overlapSmoothCoeff = 1 - Math.exp(-1 / (0.025 * ctxSampleRate)); // 25 ms headroom smoother
    this.voices = Array.from({ length: MAX_VOICES }, () => ({
      active: false,
      age: 0,
      readPos: 0,
      rate: 1,
      envSample: 0,
      fadeInSamples: 48,
      sustainEndSamples: 14000,
      totalSamples: 14400,
      amp: 1,
      gainL: INV_SQRT2,
      gainR: INV_SQRT2,
    }));
  }

  public setBuffer(channels: Float32Array[], bufferSampleRate: number): void {
    if (!channels.length || channels[0].length === 0) {
      this.bufL = new Float32Array(0);
      this.bufR = new Float32Array(0);
      this.bufLen = 0;
      this.stopAll();
      return;
    }
    this.bufL = channels[0];
    this.bufR = channels.length > 1 ? channels[1] : channels[0];
    this.bufLen = this.bufL.length;
    this.bufSampleRate = bufferSampleRate;
    // Wrap any currently active voices safely into new buffer length
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (v.active) {
        v.readPos = euclideanMod(v.readPos, this.bufLen);
      }
    }
  }

  public getBufferDurationMs(): number {
    if (this.bufLen === 0 || this.bufSampleRate <= 0) return 0;
    return (this.bufLen / this.bufSampleRate) * 1000;
  }

  public stopAll(): void {
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices[i].active = false;
    }
  }

  public getActiveCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_VOICES; i++) {
      if (this.voices[i].active) count++;
    }
    return count;
  }

  /**
   * Trigger a new vs.p-block~ voice.
   * @param speed Signed playback speed multiplier
   * @param cueMs Start cue in ms
   * @param durationMs Total slice duration in ms
   * @param fadeInMs Linear fade-in in ms
   * @param fadeOutMs Linear fade-out in ms
   * @param amp Linear amplitude (default 1.0)
   * @param pan Normalized pan [0..1] (used in perVoice mode; authentic mode sums mono)
   * @param reverseMode 0 = aligned reverse window (cue + dur * |speed| -> cue), 1 = start at cue
   * @param perVoicePan Whether to apply per-voice stereo panning or authentic -3 dB mono sum
   */
  public trigger(
    speed: number,
    cueMs: number,
    durationMs: number,
    fadeInMs: number,
    fadeOutMs: number,
    amp: number,
    pan: number,
    reverseMode: 0 | 1,
    perVoicePan: boolean
  ): void {
    if (this.bufLen < 2) return;

    const safeDurationMs = Math.max(1.0, durationMs);
    const safeFadeInMs = Math.max(0.0, fadeInMs);
    const safeFadeOutMs = Math.max(0.0, fadeOutMs);

    // Find first inactive voice, or steal the oldest active voice (@steal 1)
    let chosen = this.voices[0];
    let foundFree = false;
    let oldestAge = Infinity;

    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (!v.active) {
        chosen = v;
        foundFree = true;
        break;
      }
      if (v.age < oldestAge) {
        oldestAge = v.age;
        chosen = v;
      }
    }
    void foundFree;

    // Reverse window alignment (Spec Section 3.2):
    // When speed < 0 and reverseMode === 0, start at cue + duration * |speed|
    let startMs = cueMs;
    if (speed < 0 && reverseMode === 0) {
      startMs = cueMs + safeDurationMs * Math.abs(speed);
    }

    const startSamples = (startMs * 0.001) * this.bufSampleRate;
    const readPos = euclideanMod(startSamples, this.bufLen);

    // Envelope segment sample counts (clamped so fadeIn + fadeOut <= total)
    const totalSamples = Math.max(2, Math.round((safeDurationMs * 0.001) * this.ctxSampleRate));
    let fadeInSamples = Math.round((safeFadeInMs * 0.001) * this.ctxSampleRate);
    let fadeOutSamples = Math.round((safeFadeOutMs * 0.001) * this.ctxSampleRate);
    if (fadeInSamples + fadeOutSamples > totalSamples) {
      const scale = totalSamples / Math.max(1, fadeInSamples + fadeOutSamples);
      fadeInSamples = Math.floor(fadeInSamples * scale);
      fadeOutSamples = Math.max(1, totalSamples - fadeInSamples);
    }
    const sustainEndSamples = Math.max(fadeInSamples, totalSamples - fadeOutSamples);

    chosen.active = true;
    chosen.age = ++this.triggerSerial;
    chosen.readPos = readPos;
    chosen.rate = speed * (this.bufSampleRate / this.ctxSampleRate);
    chosen.envSample = 0;
    chosen.fadeInSamples = fadeInSamples;
    chosen.sustainEndSamples = sustainEndSamples;
    chosen.totalSamples = totalSamples;
    chosen.amp = amp;

    if (perVoicePan) {
      const p = Math.max(0, Math.min(1, pan));
      chosen.gainL = Math.cos(HALF_PI * p);
      chosen.gainR = Math.sin(HALF_PI * p);
    } else {
      // Authentic vs.kpan~ 0.5 mono sum (-3.01 dB)
      chosen.gainL = INV_SQRT2;
      chosen.gainR = INV_SQRT2;
    }
  }

  /**
   * Render one sample across all active voices into [outL, outR].
   * In authentic mode, outL === outR === monoSum (ready for post-sum pan2).
   */
  public renderSample(out: [number, number], perVoicePan: boolean): void {
    let sumL = 0;
    let sumR = 0;
    const len = this.bufLen;
    if (len < 2) {
      out[0] = 0;
      out[1] = 0;
      return;
    }

    const bufL = this.bufL;
    const bufR = this.bufR;
    let activeNow = 0;

    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (!v.active) continue;
      activeNow++;

      // 3-stage smooth raised-cosine S-curve trapezoid envelope (zero corner clicks)
      const n = v.envSample;
      let env: number;
      if (n < v.fadeInSamples) {
        const t = v.fadeInSamples > 0 ? n / v.fadeInSamples : 1.0;
        env = 0.5 - 0.5 * Math.cos(Math.PI * t);
      } else if (n < v.sustainEndSamples) {
        env = 1.0;
      } else if (n < v.totalSamples) {
        const rem = v.totalSamples - v.sustainEndSamples;
        const t = rem > 0 ? (v.totalSamples - n) / rem : 0.0;
        env = 0.5 - 0.5 * Math.cos(Math.PI * t);
      } else {
        v.active = false;
        continue;
      }

      // Cubic Hermite interpolation with wrap-around
      const pos = v.readPos;
      const i1 = pos | 0; // floor since pos >= 0
      const frac = pos - i1;
      const i0 = i1 === 0 ? len - 1 : i1 - 1;
      const i2 = i1 + 1 >= len ? i1 + 1 - len : i1 + 1;
      const i3 = i2 + 1 >= len ? i2 + 1 - len : i2 + 1;

      const sL = hermite(bufL[i0], bufL[i1], bufL[i2], bufL[i3], frac);
      const gain = env * v.amp;

      if (perVoicePan) {
        const sR = bufR === bufL ? sL : hermite(bufR[i0], bufR[i1], bufR[i2], bufR[i3], frac);
        const mono = 0.5 * (sL + sR);
        sumL += mono * gain * v.gainL;
        sumR += mono * gain * v.gainR;
      } else {
        // Authentic vs.block~ reads channel 0 (or mono sum) * cos(pi/4)
        const sR = bufR === bufL ? sL : hermite(bufR[i0], bufR[i1], bufR[i2], bufR[i3], frac);
        const mono = 0.5 * (sL + sR);
        sumL += mono * gain * v.gainL;
      }

      // Advance readhead with wrap-around (groove~ loop 1)
      let nextPos = pos + v.rate;
      if (nextPos >= len) {
        nextPos %= len;
      } else if (nextPos < 0) {
        nextPos = ((nextPos % len) + len) % len;
      }
      v.readPos = nextPos;

      v.envSample = n + 1;
      if (v.envSample >= v.totalSamples) {
        v.active = false;
      }
    }

    // Gentle equal-power overlap headroom so 20-voice Grain Freeze clouds stay clean
    // (1..2 voices stay at unity; dense clouds scale smoothly as ~sqrt(2 / active))
    const targetOverlapGain = activeNow > 2 ? Math.sqrt(2 / activeNow) : 1.0;
    this.overlapGain += (targetOverlapGain - this.overlapGain) * this.overlapSmoothCoeff;

    if (perVoicePan) {
      out[0] = sumL * this.overlapGain;
      out[1] = sumR * this.overlapGain;
    } else {
      out[0] = sumL * this.overlapGain;
      out[1] = sumL * this.overlapGain;
    }
  }
}

function hermite(y0: number, y1: number, y2: number, y3: number, t: number): number {
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + c0;
}
