// Shared parameter definitions, "The Magic Defaults" (Spec Section 2),
// bounds, and main-thread <-> AudioWorklet message types.

export type PanMode = 'authentic' | 'perVoice';

export interface SlodanceParams {
  // Voice Engine
  fadein: number;          // ms, default 1.0
  fadeout: number;         // ms, default 5.0
  reverseMode: 0 | 1;      // default 0 (cue + dur * |speed|)

  // Clock / Tempo
  metonoff: boolean;       // Main step loop metro, default false
  repeatMetro: boolean;    // Pad 8 repeat metro, default false
  tempo: number;           // ms, default 200.0 (10..2000)
  tapTempoEnabled: boolean;// default true
  bpmMult: number;         // default 1.0

  // Cue Stepper
  sampleScope: number;     // divisor filedur/N, default 75.0 (5..500; 5000 in freeze)
  userSampleScope: number; // saved user dial value when freeze overrides sampleScope
  steps: number;           // 1..32, default 2
  cueOffset: number;       // 0..127 MIDI -> 0..filedur ms, default 0

  // Pitch / Speed
  speed: number;           // signed rate multiplier, default 1.0 (-10..+10)
  speedMagnitude: number;  // unsigned rate multiplier before reverse sign
  diatonicIndex: number;   // 0..11, default 6 (0 st = 1.0x)
  diatonicDial: number;    // 0..127, default 69 (~index 6)
  reverse: boolean;        // default false

  // Duration
  duration: number;        // ms, default 300.0
  chunkmin: number;        // Little Chunk ms, default 45 (30..90)
  chunkmax: number;        // Big Chunk ms, default 300 (150..1500)

  // Grain Freeze
  grainFreeze: boolean;    // default false

  // Panning
  randomPan: boolean;      // default true (1 = random 0..127, 0 = center 63)
  panMode: PanMode;        // 'authentic' (mono sum -> pan2) | 'perVoice'

  // Reverb
  reverbDial: number;      // 0..127, default 0
  reverbDry: number;       // default 1.0
  reverbWet: number;       // default 0.05
  reverbAccent: boolean;   // Pad 1 accent state (Dry 0.6 / Wet 1.0)
  reverbSize: number;      // 0..127, default 60
  reverbDecay: number;     // 0..127, default 100
  reverbDamping: number;   // 0..127, default 122

  // Delay
  delaySend: boolean;      // default false (10ms ramp)
  delayTempoSync: boolean; // default true (auto-set false when delaySend turns ON)
  delaySubDiv: number;     // 1..10, default 2.0
  delayManualDial: number; // 0..127, default 60 raw (active time starts at 300ms)
  delayTimeMs: number;     // active delay time ms, default 300.0
  delayFeedback: number;   // 0.2..1.0, default 0.667

  // Filter
  filterDial: number;      // 0..127, default 127 (20000 Hz)
  expRouting: 0 | 1;       // 0 = Filter, 1 = Ext, default 0

  // Master
  masterGainDb: number;    // -70..+6 dB, default 0.0
}

export const MAGIC_DEFAULTS: SlodanceParams = {
  fadein: 1.0,
  fadeout: 5.0,
  reverseMode: 0,

  metonoff: false,
  repeatMetro: false,
  tempo: 200.0,
  tapTempoEnabled: true,
  bpmMult: 1.0,

  sampleScope: 75.0,
  userSampleScope: 75.0,
  steps: 5,
  cueOffset: 0,

  speed: 1.0,
  speedMagnitude: 1.0,
  diatonicIndex: 6,
  diatonicDial: 69,
  reverse: false,

  duration: 300.0,
  chunkmin: 45,
  chunkmax: 300,

  grainFreeze: false,

  randomPan: true,
  panMode: 'authentic',

  reverbDial: 0,
  reverbDry: 1.0,
  reverbWet: 0.05,
  reverbAccent: false,
  reverbSize: 60,
  reverbDecay: 100,
  reverbDamping: 122,

  delaySend: false,
  delayTempoSync: true,
  delaySubDiv: 2.0,
  delayManualDial: 60,
  delayTimeMs: 300.0,
  delayFeedback: 300 / 450, // 0.666666...

  filterDial: 127,
  expRouting: 0,

  masterGainDb: 0.0,
};

export interface WorkletParamsUpdate {
  fadein?: number;
  fadeout?: number;
  reverseMode?: 0 | 1;
  metonoff?: boolean;
  repeatMetro?: boolean;
  tempo?: number;
  sampleScope?: number;
  steps?: number;
  cueOffset?: number;
  speed?: number;
  duration?: number;
  grainFreeze?: boolean;
  randomPan?: boolean;
  panMode?: PanMode;
  reverbDry?: number;
  reverbWet?: number;
  reverbSize?: number;
  reverbDecay?: number;
  reverbDamping?: number;
  delaySend?: boolean;
  delayTimeMs?: number;
  delayFeedback?: number;
  filterCutoffHz?: number;
  masterGainDb?: number;
}

export type MainToWorkletMessage =
  | {
      type: 'loadBuffer';
      channels: Float32Array[];
      sampleRate: number;
    }
  | {
      type: 'setParams';
      params: WorkletParamsUpdate;
    }
  | {
      type: 'triggerStep';
    }
  | {
      type: 'triggerRepeat';
    }
  | {
      type: 'resetStepper';
    }
  | {
      type: 'setResample';
      recording: boolean;
    };

export interface WorkletTelemetry {
  type: 'telemetry';
  cueMs: number;
  fileDurMs: number;
  stepIndex: number;
  activeVoices: number;
  peakL: number;
  peakR: number;
  isResampling: boolean;
  resampleDurationMs: number;
  lastSliceCueMs: number;
  lastSliceDurMs: number;
  lastSliceSpeed: number;
  lastPan: number;
}

export interface ResampleCompleteMessage {
  type: 'resampleComplete';
  channels: Float32Array[];
  sampleRate: number;
}

export type WorkletToMainMessage = WorkletTelemetry | ResampleCompleteMessage;
