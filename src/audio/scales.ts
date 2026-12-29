// Exact scaling laws and coll slodance_diatrans table from slodance_vs_blocks_spec.md

/**
 * Max vs.scale power curve:
 * y = outMin + (outMax - outMin) * ((x - inMin) / (inMax - inMin)) ^ exp
 */
export function vsScale(
  x: number,
  inMin: number,
  inMax: number,
  outMin: number,
  outMax: number,
  exp = 1.0
): number {
  const denom = inMax - inMin;
  if (denom === 0) return outMin;
  const norm = Math.max(0, Math.min(1, (x - inMin) / denom));
  return outMin + (outMax - outMin) * Math.pow(norm, exp);
}

/**
 * Euclidean modulo into [0, length)
 */
export function euclideanMod(x: number, length: number): number {
  if (length <= 0) return 0;
  return ((x % length) + length) % length;
}

/**
 * coll slodance_diatrans (12-entry diatonic/pentatonic semitone table)
 * Default index 6 = 0 st = 1.0x
 */
export const SLODANCE_DIATRANS_SEMITONES: readonly number[] = [
  -14, -12, -9, -7, -5, -2, 0, 2, 5, 7, 9, 12,
] as const;

export const SLODANCE_DIATRANS_LABELS: readonly string[] = [
  '-14 st (-9th)',
  '-12 st (-Oct)',
  '-9 st (-M6)',
  '-7 st (-P5)',
  '-5 st (-P4)',
  '-2 st (-M2)',
  '0 st (Unison)',
  '+2 st (+M2)',
  '+5 st (+P4)',
  '+7 st (+P5)',
  '+9 st (+M6)',
  '+12 st (+Oct)',
] as const;

export function semitonesToSpeed(semitones: number): number {
  return Math.pow(2, semitones / 12);
}

export function diatonicIndexToSpeed(index: number): number {
  const clamped = Math.max(0, Math.min(SLODANCE_DIATRANS_SEMITONES.length - 1, Math.round(index)));
  return semitonesToSpeed(SLODANCE_DIATRANS_SEMITONES[clamped]);
}

export function diatonicDialToIndex(dial0to127: number): number {
  const clamped = Math.max(0, Math.min(127, dial0to127));
  return Math.round((clamped / 127) * (SLODANCE_DIATRANS_SEMITONES.length - 1));
}

export function diatonicIndexToDial(index: number): number {
  const clamped = Math.max(0, Math.min(SLODANCE_DIATRANS_SEMITONES.length - 1, Math.round(index)));
  return Math.round((clamped / (SLODANCE_DIATRANS_SEMITONES.length - 1)) * 127);
}

/**
 * Filter cutoff: vs.scale(x, 0, 127, 60, 20000, 3.5)
 */
export function filterDialToHz(dial0to127: number): number {
  return vsScale(dial0to127, 0, 127, 60, 20000, 3.5);
}

/**
 * Manual delay time: vs.scale(x, 0, 127, 20, 3000, 1.5)
 */
export function delayDialToMs(dial0to127: number): number {
  return vsScale(dial0to127, 0, 127, 20, 3000, 1.5);
}

/**
 * dB to linear amplitude, with -70 dB = hard mute
 */
export function dbToGain(db: number): number {
  if (db <= -70) return 0;
  return Math.pow(10, db / 20);
}

/**
 * Spread (0..100) <-> Sample Scope (500..5) logarithmic/geometric mapping.
 * Left (0%)   = Tightest rhythmic slices (scope 500 = 0.2% of file/step)
 * ~41%        = Default (scope 75)
 * Right (100%)= Widest (scope 5 = 20% of file/step)
 */
export function spreadToScope(spread0to100: number): number {
  const u = clamp(spread0to100, 0, 100) / 100;
  return 500 * Math.pow(100, -u);
}

export function scopeToSpread(scope: number): number {
  const clamped = clamp(scope, 5, 500);
  const u = Math.log(500 / clamped) / Math.log(100);
  return clamp(u * 100, 0, 100);
}

/**
 * Dedicated Freeze Blur Spread (0..100) <-> Sample Scope (5000..300).
 * 0%   = Locked frozen shimmer (scope 5000)
 * 100% = Gentle blurred cloud (~10% of normal Spread, scope 300)
 */
export function freezeSpreadToScope(spread0to100: number): number {
  const u = clamp(spread0to100, 0, 100) / 100;
  return 5000 * Math.pow(300 / 5000, u);
}

export function scopeToFreezeSpread(scope: number): number {
  const clamped = clamp(scope, 300, 5000);
  const u = Math.log(clamped / 5000) / Math.log(300 / 5000);
  return clamp(u * 100, 0, 100);
}

/**
 * Clamp helper
 */
export function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}
