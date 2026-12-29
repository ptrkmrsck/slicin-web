// 32-Voice Polyphonic Varispeed Engine (groove~ + 15ms click-free AR envelope)
// - Static addressing: voice 0..31 corresponds to Voices 1..32
// - 4-point cubic Hermite interpolation
// - Global Loop / One-Shot toggle
// - 15 ms linear attack/release from current gain (zero clicks on staccato < 15 ms)
// - Idle voice skip when envGain === 0 && !gateOpen
// - Optional per-voice random equal-power pan (with 5 ms smoothing)

const HALF_PI = Math.PI * 0.5;
const NUM_VOICES = 32;

interface PolyVoice {
  cueMs: number;
  cueSample: number;
  phase: number;
  xfadePhase: number;
  xfadeRemaining: number;
  gateOpen: boolean;
  envGain: number;
  panL: number;
  panR: number;
  targetPanL: number;
  targetPanR: number;
}

export class PolyVoiceEngine {
  private readonly sampleRate: number;
  private readonly envStep: number; // 15 ms ramp per sample
  private readonly xfadeSamples: number; // 5 ms micro-crossfade on re-trigger
  private readonly panSmoothCoeff: number; // 5 ms pan smoother
  private readonly voices: PolyVoice[] = [];

  private bufL: Float32Array = new Float32Array(0);
  private bufR: Float32Array = new Float32Array(0);
  private bufLen = 0;
  private bufSampleRate = 48000;

  private globalRate = 1.0;
  private loopEnabled = true;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.envStep = 1 / Math.max(1, Math.round(0.015 * sampleRate)); // 15 ms
    this.xfadeSamples = Math.max(1, Math.round(0.005 * sampleRate)); // 5 ms
    this.panSmoothCoeff = 1 - Math.exp(-1 / (0.005 * sampleRate)); // 5 ms

    const centerGain = Math.cos(HALF_PI * 0.5);
    for (let i = 0; i < NUM_VOICES; i++) {
      this.voices.push({
        cueMs: 0,
        cueSample: 0,
        phase: 0,
        xfadePhase: 0,
        xfadeRemaining: 0,
        gateOpen: false,
        envGain: 0,
        panL: centerGain,
        panR: centerGain,
        targetPanL: centerGain,
        targetPanR: centerGain,
      });
    }
  }

  public setBuffer(channels: Float32Array[], bufSampleRate: number): void {
    const ch0 = channels[0] ?? new Float32Array(0);
    const ch1 = channels.length > 1 ? channels[1] : ch0;
    this.bufL = ch0;
    this.bufR = ch1;
    this.bufLen = ch0.length;
    this.bufSampleRate = bufSampleRate > 0 ? bufSampleRate : this.sampleRate;

    // Recompute cueSample and safely wrap any active voice phases into new buffer length
    for (let i = 0; i < NUM_VOICES; i++) {
      const v = this.voices[i];
      v.cueSample = this.msToBufferSample(v.cueMs);
      if (this.bufLen > 0) {
        v.phase = ((v.phase % this.bufLen) + this.bufLen) % this.bufLen;
      } else {
        v.phase = 0;
      }
    }
  }

  public setCuesMs(cuesMs: number[]): void {
    const count = Math.min(NUM_VOICES, cuesMs.length);
    for (let i = 0; i < count; i++) {
      this.voices[i].cueMs = cuesMs[i];
      this.voices[i].cueSample = this.msToBufferSample(cuesMs[i]);
    }
  }

  public setCueMs(voiceIndex: number, cueMs: number): void {
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES) return;
    this.voices[voiceIndex].cueMs = cueMs;
    this.voices[voiceIndex].cueSample = this.msToBufferSample(cueMs);
  }

  public setRate(rate: number): void {
    this.globalRate = Math.max(-4.0, Math.min(4.0, rate));
  }

  public setLoopEnabled(loop: boolean): void {
    this.loopEnabled = loop;
  }

  public noteOn(voiceIndex: number, pan0to1: number): void {
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES || this.bufLen === 0) return;
    const v = this.voices[voiceIndex];
    // If voice is still sounding/releasing, micro-crossfade from old playhead to new cue
    if (v.envGain > 0.001) {
      v.xfadePhase = v.phase;
      v.xfadeRemaining = this.xfadeSamples;
    } else {
      v.xfadeRemaining = 0;
    }
    v.phase = v.cueSample;
    v.gateOpen = true;
    const theta = Math.max(0, Math.min(1, pan0to1)) * HALF_PI;
    v.targetPanL = Math.cos(theta);
    v.targetPanR = Math.sin(theta);
    // If voice was completely silent, snap pan immediately so no initial pan sweep click
    if (v.envGain <= 0.0001) {
      v.panL = v.targetPanL;
      v.panR = v.targetPanR;
    }
  }

  public noteOff(voiceIndex: number): void {
    if (voiceIndex < 0 || voiceIndex >= NUM_VOICES) return;
    this.voices[voiceIndex].gateOpen = false;
  }

  public releaseAll(): void {
    for (let i = 0; i < NUM_VOICES; i++) {
      this.voices[i].gateOpen = false;
    }
  }

  public getActiveTelemetry(playheadNormsOut: number[]): { mask: number; count: number } {
    let mask = 0;
    let count = 0;
    const invLen = this.bufLen > 0 ? 1 / this.bufLen : 0;
    for (let i = 0; i < NUM_VOICES; i++) {
      const v = this.voices[i];
      if (v.gateOpen || v.envGain > 0.001) {
        mask |= 1 << i;
        count++;
        playheadNormsOut[i] = this.bufLen > 0 ? v.phase * invLen : -1;
      } else {
        playheadNormsOut[i] = -1;
      }
    }
    return { mask, count };
  }

  public renderSample(out: [number, number], perVoicePan: boolean): void {
    if (this.bufLen < 4) {
      out[0] = 0;
      out[1] = 0;
      return;
    }

    const phaseStep = this.globalRate * (this.bufSampleRate / this.sampleRate);
    let sumL = 0;
    let sumR = 0;

    for (let i = 0; i < NUM_VOICES; i++) {
      const v = this.voices[i];

      // Zero-cost idle skip
      if (!v.gateOpen && v.envGain <= 0) continue;

      // 15 ms linear Attack / Release envelope (from current gain)
      if (v.gateOpen) {
        if (v.envGain < 1.0) {
          v.envGain = Math.min(1.0, v.envGain + this.envStep);
        }
      } else {
        v.envGain = Math.max(0.0, v.envGain - this.envStep);
        if (v.envGain <= 0) continue;
      }

      // 4-point cubic Hermite interpolation (+ 5 ms micro-crossfade on re-trigger)
      let sampleL = this.readCubic(this.bufL, v.phase);
      let sampleR = this.bufR === this.bufL ? sampleL : this.readCubic(this.bufR, v.phase);

      if (v.xfadeRemaining > 0) {
        const oldW = v.xfadeRemaining / this.xfadeSamples;
        const newW = 1 - oldW;
        const oldL = this.readCubic(this.bufL, v.xfadePhase);
        const oldR = this.bufR === this.bufL ? oldL : this.readCubic(this.bufR, v.xfadePhase);
        sampleL = oldL * oldW + sampleL * newW;
        sampleR = oldR * oldW + sampleR * newW;
        v.xfadePhase += phaseStep;
        if (v.xfadePhase >= this.bufLen) v.xfadePhase %= this.bufLen;
        else if (v.xfadePhase < 0) v.xfadePhase = ((v.xfadePhase % this.bufLen) + this.bufLen) % this.bufLen;
        v.xfadeRemaining--;
      }

      // Smooth raised-cosine S-curve envelope (eliminates linear corner clicks)
      const env = 0.5 - 0.5 * Math.cos(Math.PI * v.envGain);

      if (perVoicePan) {
        v.panL += (v.targetPanL - v.panL) * this.panSmoothCoeff;
        v.panR += (v.targetPanR - v.panR) * this.panSmoothCoeff;
        const mono = (sampleL + sampleR) * 0.5 * env;
        sumL += mono * v.panL;
        sumR += mono * v.panR;
      } else {
        const mono = (sampleL + sampleR) * 0.5 * env;
        sumL += mono;
        sumR += mono;
      }

      // Advance playhead
      v.phase += phaseStep;
      if (this.loopEnabled) {
        if (v.phase >= this.bufLen) {
          v.phase -= Math.floor(v.phase / this.bufLen) * this.bufLen;
        } else if (v.phase < 0) {
          v.phase += (Math.floor(-v.phase / this.bufLen) + 1) * this.bufLen;
          if (v.phase >= this.bufLen) v.phase -= this.bufLen;
        }
      } else {
        if (v.phase >= this.bufLen || v.phase < 0) {
          v.gateOpen = false;
          v.phase = Math.max(0, Math.min(this.bufLen - 1, v.phase));
        }
      }
    }

    // Gentle polyphonic headroom scaling (prevents clipping when holding big chords)
    out[0] = sumL * 0.45;
    out[1] = sumR * 0.45;
  }

  private msToBufferSample(ms: number): number {
    if (this.bufLen <= 0) return 0;
    const raw = (ms * 0.001) * this.bufSampleRate;
    return ((raw % this.bufLen) + this.bufLen) % this.bufLen;
  }

  private readCubic(buf: Float32Array, pos: number): number {
    const len = this.bufLen;
    let i1 = Math.floor(pos);
    const frac = pos - i1;
    if (i1 < 0) i1 = ((i1 % len) + len) % len;
    else if (i1 >= len) i1 = i1 % len;

    let i0: number;
    let i2: number;
    let i3: number;

    if (this.loopEnabled) {
      i0 = i1 === 0 ? len - 1 : i1 - 1;
      i2 = i1 + 1 >= len ? 0 : i1 + 1;
      i3 = i2 + 1 >= len ? 0 : i2 + 1;
    } else {
      i0 = i1 > 0 ? i1 - 1 : 0;
      i2 = i1 + 1 < len ? i1 + 1 : len - 1;
      i3 = i1 + 2 < len ? i1 + 2 : len - 1;
    }

    const y0 = buf[i0];
    const y1 = buf[i1];
    const y2 = buf[i2];
    const y3 = buf[i3];

    // 4-point cubic Hermite (Catmull-Rom)
    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }
}
