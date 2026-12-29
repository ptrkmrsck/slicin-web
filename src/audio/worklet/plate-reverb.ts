// Faithful port of Randy Jones's yafr2 / 264.reverb~ (Dattorro plate reverb)
// Exact yafr2 delay times (ms) & parameter curves from yafr2mute.maxpat:
//   size    (0..127, default 60)  -> zmap 0.01 .. 1.6  (at 60: 0.761x)
//   decay   (0..127, default 100) -> zmap 0.05 .. 0.9  (at 100: 0.719)
//   damping (0..127, default 122) -> zmap 20 .. 12000 Hz onepole~ (at 122: ~11.5 kHz, bright airy tail)

class DelayLine {
  private readonly buf: Float32Array;
  private readonly mask: number;
  private writeIdx = 0;

  constructor(maxSamples: number) {
    let size = 1;
    while (size < maxSamples + 8) size <<= 1;
    this.buf = new Float32Array(size);
    this.mask = size - 1;
  }

  public write(sample: number): void {
    this.buf[this.writeIdx] = sample;
    this.writeIdx = (this.writeIdx + 1) & this.mask;
  }

  public readFrac(delaySamples: number): number {
    const d = Math.max(1, Math.min(this.mask - 2, delaySamples));
    const dInt = Math.floor(d);
    const frac = d - dInt;
    const i0 = (this.writeIdx - dInt) & this.mask;
    const i1 = (i0 - 1) & this.mask;
    return this.buf[i0] + frac * (this.buf[i1] - this.buf[i0]);
  }
}

class ModAllpass {
  private readonly line: DelayLine;

  constructor(maxSamples: number) {
    this.line = new DelayLine(maxSamples);
  }

  public process(input: number, delaySamples: number, coeff: number): number {
    const delayed = this.line.readFrac(delaySamples);
    const v = input - coeff * delayed;
    this.line.write(flushDenormal(v));
    return delayed + coeff * v;
  }
}

export class PlateReverb {
  private readonly sampleRate: number;
  private readonly msToSamples: number;

  // Input diffusion (4 allpasses: 4.76, 3.58, 12.73, 9.30 ms)
  private readonly inAp1: ModAllpass;
  private readonly inAp2: ModAllpass;
  private readonly inAp3: ModAllpass;
  private readonly inAp4: ModAllpass;
  private inLp = 0;

  // Tank Branch A (22.58 ms ap -> 149.6 ms del -> onepole -> 60.48 ms ap -> 125.0 ms del)
  private readonly tankAp1A: ModAllpass;
  private readonly tankDel1A: DelayLine;
  private readonly tankAp2A: ModAllpass;
  private readonly tankDel2A: DelayLine;

  // Tank Branch B (30.51 ms ap -> 141.7 ms del -> onepole -> 89.24 ms ap -> 106.28 ms del)
  private readonly tankAp1B: ModAllpass;
  private readonly tankDel1B: DelayLine;
  private readonly tankAp2B: ModAllpass;
  private readonly tankDel2B: DelayLine;

  private dampLpA = 0;
  private dampLpB = 0;
  private tankOutA = 0;
  private tankOutB = 0;

  // Slow organic modulation LFOs for tank shimmer
  private lfoPhaseA = 0;
  private lfoPhaseB = 1.9;
  private readonly lfoIncA: number;
  private readonly lfoIncB: number;

  // Parameters
  private sizeScale = 0.761;
  private decay = 0.719;
  private lpAlpha = 0.75; // onepole~ coefficient: y += alpha * (x - y)
  private dry = 1.0;
  private wet = 0.05;
  private targetDry = 1.0;
  private targetWet = 0.05;
  private readonly smoothCoeff: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.msToSamples = sampleRate * 0.001;
    const allocMs = (ms: number) => Math.ceil(ms * 1.65 * this.msToSamples) + 64;

    this.inAp1 = new ModAllpass(allocMs(4.76));
    this.inAp2 = new ModAllpass(allocMs(3.58));
    this.inAp3 = new ModAllpass(allocMs(12.73));
    this.inAp4 = new ModAllpass(allocMs(9.30));

    this.tankAp1A = new ModAllpass(allocMs(22.58));
    this.tankDel1A = new DelayLine(allocMs(149.6));
    this.tankAp2A = new ModAllpass(allocMs(60.48));
    this.tankDel2A = new DelayLine(allocMs(125.0));

    this.tankAp1B = new ModAllpass(allocMs(30.51));
    this.tankDel1B = new DelayLine(allocMs(141.7));
    this.tankAp2B = new ModAllpass(allocMs(89.24));
    this.tankDel2B = new DelayLine(allocMs(106.28));

    this.lfoIncA = (2 * Math.PI * 0.67) / sampleRate;
    this.lfoIncB = (2 * Math.PI * 0.93) / sampleRate;
    this.smoothCoeff = 1 - Math.exp(-1 / (0.01 * sampleRate)); // 10 ms mix smoothing

    // Apply exact slodance startup defaults (Size=60, Decay=100, Damping=122, Dry=1.0, Wet=0.05)
    this.setSize(60);
    this.setDecay(100);
    this.setDamping(122);
    this.setMix(1.0, 0.05);
  }

  // yafr2: zmap 0. 127. 0.01 1.6
  public setSize(size0to127: number): void {
    const norm = Math.max(0, Math.min(1, size0to127 / 127));
    this.sizeScale = 0.01 + norm * (1.6 - 0.01);
  }

  // yafr2: zmap 0. 127. 0.05 0.9
  public setDecay(decay0to127: number): void {
    const norm = Math.max(0, Math.min(1, decay0to127 / 127));
    this.decay = 0.05 + norm * (0.9 - 0.05);
  }

  // 264.reverb~ / yafr2: scale 0 127 20 12000 1.07 -> ~8562 Hz at 122 (warm, silky plate tail)
  public setDamping(damping0to127: number): void {
    const m = Math.max(0, Math.min(127, damping0to127));
    const base = 1.07;
    const curved = (Math.pow(base, m) - 1) / (Math.pow(base, 127) - 1);
    const cutoffHz = 20 + curved * (12000 - 20);
    const safeFc = Math.min(cutoffHz, this.sampleRate * 0.45);
    this.lpAlpha = 1 - Math.exp((-2 * Math.PI * safeFc) / this.sampleRate);
  }

  public setMix(dry: number, wet: number): void {
    this.targetDry = Math.max(0, Math.min(1, dry));
    this.targetWet = Math.max(0, Math.min(1, wet));
  }

  public processSample(inL: number, inR: number, out: [number, number]): void {
    this.dry += (this.targetDry - this.dry) * this.smoothCoeff;
    this.wet += (this.targetWet - this.wet) * this.smoothCoeff;

    const s = this.msToSamples * this.sizeScale;
    const apAlpha = this.lpAlpha;

    // Input mono sum -> onepole~ bandwidth filter -> 4 input diffusion allpasses
    const monoIn = (inL + inR) * 0.5;
    this.inLp += apAlpha * (monoIn - this.inLp);

    let d = this.inAp1.process(this.inLp, Math.max(1, 4.76 * this.msToSamples), 0.75);
    d = this.inAp2.process(d, Math.max(1, 3.58 * this.msToSamples), 0.75);
    d = this.inAp3.process(d, Math.max(1, 12.73 * this.msToSamples), 0.625);
    d = this.inAp4.process(d, Math.max(1, 9.30 * this.msToSamples), 0.625);

    this.lfoPhaseA += this.lfoIncA;
    if (this.lfoPhaseA >= 2 * Math.PI) this.lfoPhaseA -= 2 * Math.PI;
    this.lfoPhaseB += this.lfoIncB;
    if (this.lfoPhaseB >= 2 * Math.PI) this.lfoPhaseB -= 2 * Math.PI;

    const modA = Math.sin(this.lfoPhaseA) * 0.65 * this.msToSamples;
    const modB = Math.sin(this.lfoPhaseB) * 0.65 * this.msToSamples;

    // Tank Branch A (decay applied once per branch, matching Dattorro / yafr2)
    const inA = d + this.decay * this.tankOutB;
    const ap1A = this.tankAp1A.process(inA, Math.max(2, 22.58 * s + modA), -0.7);
    this.tankDel1A.write(flushDenormal(ap1A));
    const del1A = this.tankDel1A.readFrac(Math.max(2, 149.6 * s + modB * 0.5));
    this.dampLpA += apAlpha * (del1A - this.dampLpA);
    const ap2A = this.tankAp2A.process(this.dampLpA, Math.max(2, 60.48 * s), 0.5);
    this.tankDel2A.write(flushDenormal(ap2A));
    this.tankOutA = flushDenormal(this.tankDel2A.readFrac(Math.max(2, 125.0 * s)));

    // Tank Branch B (decay applied once per branch, matching Dattorro / yafr2)
    const inB = d + this.decay * this.tankOutA;
    const ap1B = this.tankAp1B.process(inB, Math.max(2, 30.51 * s + modB), -0.7);
    this.tankDel1B.write(flushDenormal(ap1B));
    const del1B = this.tankDel1B.readFrac(Math.max(2, 141.7 * s + modA * 0.5));
    this.dampLpB += apAlpha * (del1B - this.dampLpB);
    const ap2B = this.tankAp2B.process(this.dampLpB, Math.max(2, 89.24 * s), 0.5);
    this.tankDel2B.write(flushDenormal(ap2B));
    this.tankOutB = flushDenormal(this.tankDel2B.readFrac(Math.max(2, 106.28 * s)));

    // Stereo multi-tap extraction (yafr2 p combineL / p combineR)
    const wetL =
      0.55 *
      (0.6 * this.tankDel1B.readFrac(Math.max(2, 8.9 * s)) +
        0.6 * this.tankDel1B.readFrac(Math.max(2, 99.8 * s)) -
        0.6 * this.tankDel2B.readFrac(Math.max(2, 67.0 * s)) -
        0.6 * this.tankDel1A.readFrac(Math.max(2, 66.8 * s)) -
        0.6 * this.tankDel2A.readFrac(Math.max(2, 35.8 * s)) +
        0.35 * del1A);

    const wetR =
      0.55 *
      (0.6 * this.tankDel1A.readFrac(Math.max(2, 11.8 * s)) +
        0.6 * this.tankDel1A.readFrac(Math.max(2, 121.8 * s)) -
        0.6 * this.tankDel2A.readFrac(Math.max(2, 89.8 * s)) -
        0.6 * this.tankDel1B.readFrac(Math.max(2, 70.9 * s)) -
        0.6 * this.tankDel2B.readFrac(Math.max(2, 4.1 * s)) +
        0.35 * del1B);

    out[0] = inL * this.dry + wetL * this.wet;
    out[1] = inR * this.dry + wetR * this.wet;
  }
}

function flushDenormal(x: number): number {
  return Math.abs(x) < 1e-18 ? 0 : x;
}
