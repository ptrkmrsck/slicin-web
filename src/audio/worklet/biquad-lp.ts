// Stereo 2nd-order resonant lowpass biquad filter (Q = 1.2)
// Smooths cutoff over ~8 ms to prevent zipper noise during CC 34 / expression sweeps.

export class StereoBiquadLP {
  private readonly sampleRate: number;
  private readonly q = 1.2;
  private readonly smoothCoeff: number;

  private currentCutoff = 20000;
  private targetCutoff = 20000;

  // Biquad coefficients
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;

  // Filter state L / R (Direct Form II Transposed)
  private z1L = 0;
  private z2L = 0;
  private z1R = 0;
  private z2R = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.smoothCoeff = 1 - Math.exp(-1 / (0.008 * sampleRate)); // 8 ms smoothing
    this.setCutoffHz(20000);
    this.currentCutoff = this.targetCutoff;
    this.updateCoefficients(this.currentCutoff);
  }

  public setCutoffHz(hz: number): void {
    const nyquistSafe = Math.min(20000, this.sampleRate * 0.45);
    this.targetCutoff = Math.max(20, Math.min(nyquistSafe, hz));
  }

  private updateCoefficients(fc: number): void {
    const omega = (2 * Math.PI * fc) / this.sampleRate;
    const sinW = Math.sin(omega);
    const cosW = Math.cos(omega);
    const alpha = sinW / (2 * this.q);

    const a0 = 1 + alpha;
    const invA0 = 1 / a0;
    const oneMinusCos = 1 - cosW;

    this.b0 = (oneMinusCos * 0.5) * invA0;
    this.b1 = oneMinusCos * invA0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) * invA0;
    this.a2 = (1 - alpha) * invA0;
  }

  public processSample(inL: number, inR: number, out: [number, number]): void {
    const diff = this.targetCutoff - this.currentCutoff;
    if (Math.abs(diff) > 0.05) {
      this.currentCutoff += diff * this.smoothCoeff;
      this.updateCoefficients(this.currentCutoff);
    }

    // Left channel (Direct Form II Transposed)
    const yL = this.b0 * inL + this.z1L;
    this.z1L = this.b1 * inL - this.a1 * yL + this.z2L;
    this.z2L = this.b2 * inL - this.a2 * yL;

    // Right channel
    const yR = this.b0 * inR + this.z1R;
    this.z1R = this.b1 * inR - this.a1 * yR + this.z2R;
    this.z2R = this.b2 * inR - this.a2 * yR;

    out[0] = yL;
    out[1] = yR;
  }
}
