// 10 s mono feedback delay (tapin~ 10000 + tapout~ + line~ 100 glide)
// - 10 ms ramped send gate
// - 100 ms linear delay-time glide for smooth tape-pitch sweeps
// - tanh soft-clip inside feedback loop (0.2..1.0, default 0.667)
// - Output attenuated by * 0.5 (-6.02 dB)

export class FeedbackDelay {
  private readonly buf: Float32Array;
  private readonly bufSize: number;
  private readonly sampleRate: number;
  private writeIdx = 0;

  // Send gate ramp (10 ms)
  private sendGate = 0;
  private targetSendGate = 0;
  private readonly gateStep: number;

  // Delay time linear glide (100 ms)
  private currentDelaySamples: number;
  private targetDelaySamples: number;
  private delayGlideStep = 0;
  private delayGlideRemaining = 0;

  private feedback = 300 / 450; // 0.667

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.bufSize = Math.ceil(sampleRate * 10.0) + 8; // 10 seconds max
    this.buf = new Float32Array(this.bufSize);
    this.gateStep = 1 / Math.max(1, Math.round(0.01 * sampleRate)); // 10 ms linear ramp
    this.currentDelaySamples = 0.3 * sampleRate; // 300 ms default
    this.targetDelaySamples = this.currentDelaySamples;
  }

  public setSend(enabled: boolean): void {
    this.targetSendGate = enabled ? 1 : 0;
  }

  public setDelayTimeMs(ms: number): void {
    const clampedMs = Math.max(1, Math.min(9990, ms));
    const target = (clampedMs * 0.001) * this.sampleRate;
    if (Math.abs(target - this.targetDelaySamples) < 0.01) return;
    this.targetDelaySamples = target;
    const glideSamples = Math.max(1, Math.round(0.1 * this.sampleRate)); // 100 ms glide
    this.delayGlideStep = (this.targetDelaySamples - this.currentDelaySamples) / glideSamples;
    this.delayGlideRemaining = glideSamples;
  }

  public setFeedback(fb: number): void {
    this.feedback = Math.max(0.2, Math.min(1.0, fb));
  }

  /**
   * Process post-reverb stereo sum (inL + inR) and return mono delay return (* 0.5).
   */
  public processSample(inL: number, inR: number): number {
    // 10 ms linear send gate ramp
    if (this.sendGate < this.targetSendGate) {
      this.sendGate = Math.min(this.targetSendGate, this.sendGate + this.gateStep);
    } else if (this.sendGate > this.targetSendGate) {
      this.sendGate = Math.max(this.targetSendGate, this.sendGate - this.gateStep);
    }

    // 100 ms linear delay-time glide
    if (this.delayGlideRemaining > 0) {
      this.currentDelaySamples += this.delayGlideStep;
      this.delayGlideRemaining--;
      if (this.delayGlideRemaining === 0) {
        this.currentDelaySamples = this.targetDelaySamples;
      }
    }

    // Fractional read (linear interpolation)
    let readPos = this.writeIdx - this.currentDelaySamples;
    if (readPos < 0) readPos += this.bufSize;
    const i0 = Math.floor(readPos) % this.bufSize;
    const i1 = (i0 + 1) % this.bufSize;
    const frac = readPos - Math.floor(readPos);
    const delayed = this.buf[i0] + frac * (this.buf[i1] - this.buf[i0]);

    // Sum L + R through send gate + soft-clipped feedback loop
    const input = (inL + inR) * this.sendGate;
    const fbSample = Math.tanh(input + delayed * Math.min(0.985, this.feedback));

    this.buf[this.writeIdx] = Math.abs(fbSample) < 1e-18 ? 0 : fbSample;
    this.writeIdx++;
    if (this.writeIdx >= this.bufSize) this.writeIdx = 0;

    return delayed * 0.5;
  }
}
