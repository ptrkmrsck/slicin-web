// Core types, defaults, and worklet message contracts for `keyin`

export type CueMode = 'random' | 'chronological';
export type KeyinPanMode = 'global' | 'perVoice';
export type ReverbPlacement = 'postPan' | 'preFilter';
export type KeyinKeyPresetId = 'colemak' | 'qwerty' | 'piano';

export interface KeyinKeyBindings {
  preset: KeyinKeyPresetId | 'custom';
  voiceKeys: string[]; // length 13 -> Voices 1..13
  looperRecKey: string;
  looperPlayKey: string;
}

export const KEYIN_KEY_PRESETS: Record<KeyinKeyPresetId, { label: string; bindings: KeyinKeyBindings }> = {
  colemak: {
    label: 'Colemak',
    bindings: {
      preset: 'colemak',
      voiceKeys: [' ', 'l', 'u', 'y', ';', 'n', 'e', 'i', 'o', 'm', ',', '.', '/'],
      looperRecKey: '\\',
      looperPlayKey: ']',
    },
  },
  qwerty: {
    label: 'QWERTY',
    bindings: {
      preset: 'qwerty',
      voiceKeys: [' ', 'u', 'i', 'o', 'p', 'j', 'k', 'l', ';', 'm', ',', '.', '/'],
      looperRecKey: '\\',
      looperPlayKey: ']',
    },
  },
  piano: {
    label: 'Piano',
    bindings: {
      preset: 'piano',
      voiceKeys: ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k'],
      looperRecKey: '\\',
      looperPlayKey: ']',
    },
  },
};

export function cloneKeyBindings(src: KeyinKeyBindings): KeyinKeyBindings {
  return {
    preset: src.preset,
    voiceKeys: src.voiceKeys.slice(0, 13),
    looperRecKey: src.looperRecKey,
    looperPlayKey: src.looperPlayKey,
  };
}

export function formatKeyCap(key: string): string {
  if (!key) return '—';
  if (key === ' ') return 'Spc';
  return key.length === 1 ? key.toUpperCase() : key;
}

export type KeyinCCTargetId =
  | 'filterPos'
  | 'reverbMix'
  | 'speed'
  | 'delayTimeMs'
  | 'delayFeedback'
  | 'masterGainDb';

export interface KeyinCCBinding {
  channel: number; // 0 = Omni, 1..16 = specific channel
  cc: number; // 0..127
}

export type KeyinCCMappings = Record<KeyinCCTargetId, KeyinCCBinding>;

export const DEFAULT_KEYIN_CC_MAPPINGS: KeyinCCMappings = {
  filterPos: { channel: 10, cc: 110 },
  reverbMix: { channel: 10, cc: 107 },
  speed: { channel: 10, cc: 106 },
  delayTimeMs: { channel: 10, cc: 108 },
  delayFeedback: { channel: 10, cc: 109 },
  masterGainDb: { channel: 10, cc: 102 },
};

export const DIATONIC_SEMITONES: readonly number[] = [
  0, 12, -12, 7, -7, 5, -5, 2, -2, -14, 9, -9,
] as const;

export interface KeyinParams {
  // Cue Engine
  cueMode: CueMode;
  scope: number; // default 75.0
  cueOffsetMs: number; // 0..durationMs

  // Voices & Playback Speed
  loopEnabled: boolean; // default true
  speedMag: number; // default 1.0
  reverse: boolean; // default false
  lowestMidiNote: number; // default 41 (notes 41..72 -> voices 1..32)

  // One-Knob DJ Filter
  filterPos: number; // -100..+100, default 0.0 (true bypass)
  filterQ: number; // 1.0..8.0, default 1.0

  // Parallel Send Feedback Delay
  delaySend: boolean; // default false
  delayTimeMs: number; // default 200
  delayFeedback: number; // 0.2..0.99, default 0.9

  // Compressor, Pan & Reverb
  compressorEnabled: boolean; // default true
  panMode: KeyinPanMode; // default 'global'
  reverbMix: number; // 0..127, default 13 (~10%)
  reverbPlacement: ReverbPlacement; // default 'postPan'

  // Master Output
  masterGainDb: number; // -70..+6, default -6.0
}

export const KEYIN_DEFAULTS: KeyinParams = {
  cueMode: 'chronological',
  scope: 75.0,
  cueOffsetMs: 0,

  loopEnabled: true,
  speedMag: 1.0,
  reverse: false,
  lowestMidiNote: 41,

  filterPos: 0.0,
  filterQ: 1.0,

  delaySend: false,
  delayTimeMs: 200,
  delayFeedback: 0.9,

  compressorEnabled: true,
  panMode: 'global',
  reverbMix: 13,
  reverbPlacement: 'postPan',

  masterGainDb: -6.0,
};

export type KeyinWorkletParams = Partial<{
  loopEnabled: boolean;
  rate: number; // effective rate = speedMag * (reverse ? -1 : 1)
  filterPos: number;
  filterQ: number;
  delaySend: boolean;
  delayTimeMs: number;
  delayFeedback: number;
  compressorEnabled: boolean;
  panMode: KeyinPanMode;
  reverbMix: number;
  reverbPlacement: ReverbPlacement;
  masterGainDb: number;
}>;

export type KeyinMainToWorkletMessage =
  | { type: 'loadBuffer'; channels: Float32Array[]; sampleRate: number }
  | { type: 'setCues'; cuesMs: number[] }
  | { type: 'setCue'; voiceIndex: number; cueMs: number }
  | { type: 'noteOn'; voiceIndex: number }
  | { type: 'noteOff'; voiceIndex: number }
  | { type: 'releaseAll' }
  | { type: 'setResample'; recording: boolean }
  | { type: 'setParams'; params: KeyinWorkletParams };

export interface KeyinTelemetry {
  type: 'telemetry';
  activeVoiceMask: number; // 32-bit bitmask of sounding voices (bit i = voice i+1)
  activeCount: number;
  peakL: number;
  peakR: number;
  lastPan: number;
  isResampling: boolean;
  playheadNorms: number[]; // active voice playhead positions (length 32, -1 if idle)
}

export type KeyinWorkletToMainMessage =
  | KeyinTelemetry
  | { type: 'resampleComplete'; channels: Float32Array[]; sampleRate: number };
