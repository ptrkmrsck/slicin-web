// One-Knob DJ Filter (p oneKnobFilter)
// - Bipolar Filter (-100..+100, default 0.0) & Resonance (Q = 1.0..8.0, default 1.0)
// - 3-way 30 ms linear crossfaded routing:
//     Lowpass  (pos < -5):  x = pos/100 + 1,  fc = 80 + 8920 * x^2
//     Bypass   (-5..+5):    clean dry pass-through
//     Highpass (pos > +5):  x = pos/100,      fc = 80 + 8920 * x^2
// - Cutoff smoothed over 30 ms linear ramp

class BiquadState {
  public b0 = 1;
  public b1 = 0;
  public b2 = 0;
  public a1 = 0;
  public a2 = 0;
  private z1L = 0;
  private z2L = 0;
  private z1R = 0;
  private z2R = 0;

  public setLowpass(fc: number, q: number, sr: number): void {
    const safeFc = Math.max(20, Math.min(sr * 0.45, fc));
    const w0 = (2 * Math.PI * safeFc) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW0) * 0.5) / a0;
    this.b1 = (1 - cosW0) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public setHighpass(fc: number, q: number, sr: number): void {
    const safeFc = Math.max(20, Math.min(sr * 0.45, fc));
    const w0 = (2 * Math.PI * safeFc) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = ((1 + cosW0) * 0.5) / a0;
    this.b1 = -(1 + cosW0) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public process(inL: number, inR: number, out: [number, number]): void {
    const yL = this.b0 * inL + this.z1L;
    this.z1L = flushDenormal(this.b1 * inL - this.a1 * yL + this.z2L);
    this.z2L = flushDenormal(this.b2 * inL - this.a2 * yL);

    const yR = this.b0 * inR + this.z1R;
    this.z1R = flushDenormal(this.b1 * inR - this.a1 * yR + this.z2R);
    this.z2R = flushDenormal(this.b2 * inR - this.a2 * yR);

    out[0] = yL;
    out[1] = yR;
  }
}

export class OneKnobFilter {
  private readonly sampleRate: number;
  private readonly rampSamples: number;
  private readonly lp = new BiquadState();
  private readonly hp = new BiquadState();

  private q = 1.0;

  // 30 ms linear crossfade weights for LP / Bypass / HP
  private wLp = 0;
  private wDry = 1;
  private wHp = 0;
  private targetWLp = 0;
  private targetWDry = 1;
  private targetWHp = 0;
  private stepWLp = 0;
  private stepWDry = 0;
  private stepWHp = 0;
  private xfadeRemaining = 0;

  // 30 ms linear cutoff frequency smoothing
  private curLpFc = 9000;
  private targetLpFc = 9000;
  private stepLpFc = 0;
  private lpFcRemaining = 0;

  private curHpFc = 80;
  private targetHpFc = 80;
  private stepHpFc = 0;
  private hpFcRemaining = 0;

  private coeffCounter = 0;
  private readonly lpOut: [number, number] = [0, 0];
  private readonly hpOut: [number, number] = [0, 0];

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.rampSamples = Math.max(1, Math.round(0.03 * sampleRate)); // 30 ms
    this.lp.setLowpass(this.curLpFc, this.q, sampleRate);
    this.hp.setHighpass(this.curHpFc, this.q, sampleRate);
  }

  public setPosition(posNeg100To100: number): void {
    const p = Math.max(-100, Math.min(100, posNeg100To100));

    let nextLp = 0;
    let nextDry = 0;
    let nextHp = 0;

    if (p < -5.0) {
      nextLp = 1;
      const x = Math.max(0, Math.min(1, p / 100.0 + 1.0));
      const fc = 80.0 + 8920.0 * x * x;
      this.rampLpFc(fc);
    } else if (p > 5.0) {
      nextHp = 1;
      const x = Math.max(0, Math.min(1, p / 100.0));
      const fc = 80.0 + 8920.0 * x * x;
      this.rampHpFc(fc);
    } else {
      nextDry = 1;
    }

    if (nextLp !== this.targetWLp || nextDry !== this.targetWDry || nextHp !== this.targetWHp) {
      this.targetWLp = nextLp;
      this.targetWDry = nextDry;
      this.targetWHp = nextHp;
      this.stepWLp = (nextLp - this.wLp) / this.rampSamples;
      this.stepWDry = (nextDry - this.wDry) / this.rampSamples;
      this.stepWHp = (nextHp - this.wHp) / this.rampSamples;
      this.xfadeRemaining = this.rampSamples;
    }
  }

  public setResonance(q: number): void {
    const clamped = Math.max(1.0, Math.min(8.0, q));
    if (Math.abs(clamped - this.q) < 1e-4) return;
    this.q = clamped;
    this.lp.setLowpass(this.curLpFc, this.q, this.sampleRate);
    this.hp.setHighpass(this.curHpFc, this.q, this.sampleRate);
  }

  private rampLpFc(fc: number): void {
    if (Math.abs(fc - this.targetLpFc) < 0.1) return;
    this.targetLpFc = fc;
    this.stepLpFc = (fc - this.curLpFc) / this.rampSamples;
    this.lpFcRemaining = this.rampSamples;
  }

  private rampHpFc(fc: number): void {
    if (Math.abs(fc - this.targetHpFc) < 0.1) return;
    this.targetHpFc = fc;
    this.stepHpFc = (fc - this.curHpFc) / this.rampSamples;
    this.hpFcRemaining = this.rampSamples;
  }

  public processSample(inL: number, inR: number, out: [number, number]): void {
    // Advance 30 ms crossfade
    if (this.xfadeRemaining > 0) {
      this.wLp += this.stepWLp;
      this.wDry += this.stepWDry;
      this.wHp += this.stepWHp;
      this.xfadeRemaining--;
      if (this.xfadeRemaining === 0) {
        this.wLp = this.targetWLp;
        this.wDry = this.targetWDry;
        this.wHp = this.targetWHp;
      }
    }

    // Advance cutoff ramps (update biquad coeffs every 16 samples during sweep)
    let coeffsDirty = false;
    if (this.lpFcRemaining > 0) {
      this.curLpFc += this.stepLpFc;
      this.lpFcRemaining--;
      if (this.lpFcRemaining === 0) this.curLpFc = this.targetLpFc;
      coeffsDirty = true;
    }
    if (this.hpFcRemaining > 0) {
      this.curHpFc += this.stepHpFc;
      this.hpFcRemaining--;
      if (this.hpFcRemaining === 0) this.curHpFc = this.targetHpFc;
      coeffsDirty = true;
    }

    if (coeffsDirty) {
      this.coeffCounter++;
      if (this.coeffCounter >= 16 || (this.lpFcRemaining === 0 && this.hpFcRemaining === 0)) {
        this.coeffCounter = 0;
        this.lp.setLowpass(this.curLpFc, this.q, this.sampleRate);
        this.hp.setHighpass(this.curHpFc, this.q, this.sampleRate);
      }
    }

    // True bypass optimization when fully in center deadzone
    if (this.wDry >= 0.9999 && this.wLp <= 0.0001 && this.wHp <= 0.0001) {
      out[0] = inL;
      out[1] = inR;
      return;
    }

    let yL = inL * this.wDry;
    let yR = inR * this.wDry;

    if (this.wLp > 0.0001) {
      this.lp.process(inL, inR, this.lpOut);
      yL += this.lpOut[0] * this.wLp;
      yR += this.lpOut[1] * this.wLp;
    }

    if (this.wHp > 0.0001) {
      this.hp.process(inL, inR, this.hpOut);
      yL += this.hpOut[0] * this.wHp;
      yR += this.hpOut[1] * this.wHp;
    }

    out[0] = yL;
    out[1] = yR;
  }
}

function flushDenormal(x: number): number {
  return Math.abs(x) < 1e-18 ? 0 : x;
}
