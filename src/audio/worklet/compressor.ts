// Linked-stereo OctiMax (omx.comp~) style broadcast dynamics processor:
// Stage 1: Gated AGC (Automatic Gain Control) — boosts quiet material up toward target
//          loudness while freezing below the noise gate so silence is never pumped.
// Stage 2: Punchy soft-knee compressor — rhythmic bus glue.
// Stage 3: Fast peak limiter + safety ceiling — keeps 20-voice Grain Freeze loud & clip-free.

export class StereoBusCompressor {
  // Stage 1: Gated AGC
  private readonly agcRmsCoeff: number;
  private readonly agcBoostCoeff: number;
  private readonly agcCutCoeff: number;
  private readonly agcTargetDb = -16.0;
  private readonly agcGateDb = -48.0;
  private readonly agcMaxBoostDb = 14.0;
  private readonly agcMaxCutDb = -12.0;
  private agcMeanSq = 1e-6;
  private agcGainDb = 0.0;

  // Stage 2: Punchy Soft-Knee Compressor
  private readonly compAttackCoeff: number;
  private readonly compReleaseCoeff: number;
  private readonly compThresholdDb = -12.0;
  private readonly compRatio = 4.5;
  private readonly compKneeDb = 6.0;
  private readonly compMakeupGain = Math.pow(10, 3.0 / 20); // +3.0 dB
  private compEnvDb = -96.0;

  // Stage 3: Fast Peak Limiter
  private readonly limAttackCoeff: number;
  private readonly limReleaseCoeff: number;
  private readonly limCeiling = Math.pow(10, -1.2 / 20); // -1.2 dBFS (~0.871)
  private limGain = 1.0;

  constructor(sampleRate: number) {
    // Stage 1 time constants
    this.agcRmsCoeff = Math.exp(-1 / (0.12 * sampleRate));   // 120 ms RMS window
    this.agcBoostCoeff = Math.exp(-1 / (0.35 * sampleRate)); // 350 ms smooth upward ride
    this.agcCutCoeff = Math.exp(-1 / (0.08 * sampleRate));   // 80 ms downward leveling

    // Stage 2 time constants
    this.compAttackCoeff = Math.exp(-1 / (0.005 * sampleRate));  // 5 ms attack
    this.compReleaseCoeff = Math.exp(-1 / (0.075 * sampleRate)); // 75 ms release

    // Stage 3 time constants
    this.limAttackCoeff = Math.exp(-1 / (0.0005 * sampleRate));  // 0.5 ms peak catch
    this.limReleaseCoeff = Math.exp(-1 / (0.045 * sampleRate));  // 45 ms punchy release
  }

  public processSample(inL: number, inR: number, out: [number, number]): void {
    // =========================================================================
    // Stage 1: Gated AGC (omx.comp~ auto-leveler)
    // =========================================================================
    const energy = 0.5 * (inL * inL + inR * inR);
    this.agcMeanSq = this.agcRmsCoeff * this.agcMeanSq + (1 - this.agcRmsCoeff) * energy;
    const rmsDb = this.agcMeanSq > 1e-12 ? 10 * Math.log10(this.agcMeanSq) : -120.0;

    if (rmsDb > this.agcGateDb) {
      // Signal above noise gate: smoothly ride gain toward target loudness
      const desiredGainDb = Math.max(
        this.agcMaxCutDb,
        Math.min(this.agcMaxBoostDb, this.agcTargetDb - rmsDb)
      );
      const coeff = desiredGainDb > this.agcGainDb ? this.agcBoostCoeff : this.agcCutCoeff;
      this.agcGainDb = coeff * this.agcGainDb + (1 - coeff) * desiredGainDb;
    }
    // Below gate: freeze agcGainDb so silence / noise floor is never boosted

    const agcLin = Math.pow(10, this.agcGainDb / 20);
    const s1L = inL * agcLin;
    const s1R = inR * agcLin;

    // =========================================================================
    // Stage 2: Punchy Soft-Knee Compressor
    // =========================================================================
    const peak = Math.max(Math.abs(s1L), Math.abs(s1R));
    const levelDb = peak > 1e-6 ? 20 * Math.log10(peak) : -120.0;

    if (levelDb > this.compEnvDb) {
      this.compEnvDb = this.compAttackCoeff * this.compEnvDb + (1 - this.compAttackCoeff) * levelDb;
    } else {
      this.compEnvDb = this.compReleaseCoeff * this.compEnvDb + (1 - this.compReleaseCoeff) * levelDb;
    }

    const over = this.compEnvDb - this.compThresholdDb;
    const halfKnee = this.compKneeDb * 0.5;
    let grDb = 0;

    if (over <= -halfKnee) {
      grDb = 0;
    } else if (over < halfKnee) {
      const x = over + halfKnee;
      grDb = ((1 / this.compRatio - 1) * x * x) / (2 * this.compKneeDb);
    } else {
      grDb = (1 / this.compRatio - 1) * over;
    }

    const compLin = Math.pow(10, grDb / 20) * this.compMakeupGain;
    const s2L = s1L * compLin;
    const s2R = s1R * compLin;

    // =========================================================================
    // Stage 3: Fast Broadcast Peak Limiter + Safety Ceiling
    // =========================================================================
    const s2Peak = Math.max(Math.abs(s2L), Math.abs(s2R));
    const targetLimGain = s2Peak > this.limCeiling ? this.limCeiling / s2Peak : 1.0;

    if (targetLimGain < this.limGain) {
      this.limGain = this.limAttackCoeff * this.limGain + (1 - this.limAttackCoeff) * targetLimGain;
    } else {
      this.limGain = this.limReleaseCoeff * this.limGain + (1 - this.limReleaseCoeff) * targetLimGain;
    }

    out[0] = softCeil(s2L * this.limGain);
    out[1] = softCeil(s2R * this.limGain);
  }
}

function softCeil(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.94) return x;
  return Math.sign(x) * (0.94 + 0.05 * Math.tanh((ax - 0.94) / 0.05));
}
