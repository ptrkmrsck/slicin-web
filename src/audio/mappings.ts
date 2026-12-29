// Configurable QWERTY key and MIDI Note/CC mappings
// Defaults match slodance_vs_blocks_spec.md Section 4 exactly.

export type MidiCCTargetId =
  | 'masterGainCh1'
  | 'expPedal'
  | 'speed'
  | 'chunkmin'
  | 'chunkmax'
  | 'tempo'
  | 'filter'
  | 'reverb'
  | 'delayFeedback'
  | 'diatonic'
  | 'delaySubDiv'
  | 'delayManual'
  | 'sampleScope'
  | 'steps'
  | 'cueOffset'
  | 'masterGain';

export type MidiNoteTargetId =
  | 'stepsDec'
  | 'stepsInc'
  | 'expRouting'
  | 'reverse'
  | 'delaySync'
  | 'delaySend'
  | 'resample';

export interface MidiCCBinding {
  cc: number;
  channel: number | null; // null = any channel, 1..16 = specific channel
}

export interface MappingsConfig {
  padKeys: Record<number, string>;
  padMidiNotes: Record<number, number>;
  midiCCs: Record<MidiCCTargetId, MidiCCBinding>;
  midiControlNotes: Record<MidiNoteTargetId, number>;
}

export const MIDI_CC_LABELS: Record<MidiCCTargetId, string> = {
  tempo: 'Tempo (10–2000 ms)',
  sampleScope: 'Spread (scope)',
  steps: 'Steps (1–32)',
  cueOffset: 'Cue offset (0–127)',
  diatonic: 'Diatonic pitch',
  speed: 'Speed (−5..+5×)',
  chunkmin: 'Little chunk (30–90 ms)',
  chunkmax: 'Big chunk (150–1500 ms)',
  reverb: 'Reverb (0–127)',
  delaySubDiv: 'Delay subdiv (1–10)',
  delayManual: 'Delay time (20–3000 ms)',
  delayFeedback: 'Delay feedback',
  filter: 'Filter cutoff',
  expPedal: 'Expression → filter',
  masterGain: 'Gain (−70..−1 dB)',
  masterGainCh1: 'Gain Ch1 (−70..0 dB)',
};

export const MIDI_NOTE_LABELS: Record<MidiNoteTargetId, string> = {
  stepsDec: 'Steps −',
  stepsInc: 'Steps +',
  reverse: 'Reverse toggle',
  delaySend: 'Delay send toggle',
  delaySync: 'Delay sync toggle',
  expRouting: 'Exp routing toggle',
  resample: 'Resample toggle',
};

export const DEFAULT_MAPPINGS: MappingsConfig = {
  padKeys: {
    1: ',',
    2: '.',
    3: '/',
    4: 'e',
    5: 'i',
    6: 'o',
    7: 'u',
    8: 'y',
    9: ';',
  },
  padMidiNotes: {
    1: 66,
    2: 67,
    3: 68,
    4: 63,
    5: 64,
    6: 65,
    7: 60,
    8: 61,
    9: 62,
  },
  midiCCs: {
    masterGainCh1: { cc: 7, channel: 1 },
    expPedal: { cc: 7, channel: 4 },
    speed: { cc: 18, channel: null },
    chunkmin: { cc: 19, channel: null },
    chunkmax: { cc: 20, channel: null },
    tempo: { cc: 33, channel: null },
    filter: { cc: 34, channel: null },
    reverb: { cc: 35, channel: null },
    delayFeedback: { cc: 36, channel: null },
    diatonic: { cc: 54, channel: null },
    delaySubDiv: { cc: 55, channel: null },
    delayManual: { cc: 56, channel: null },
    sampleScope: { cc: 81, channel: null },
    steps: { cc: 82, channel: null },
    cueOffset: { cc: 83, channel: null },
    masterGain: { cc: 84, channel: null },
  },
  midiControlNotes: {
    stepsDec: 58,
    stepsInc: 59,
    expRouting: 89,
    reverse: 90,
    delaySync: 91,
    delaySend: 92,
    resample: 108,
  },
};

const STORAGE_KEY = 'slicin_mappings_v1';

export function cloneMappings(src: MappingsConfig): MappingsConfig {
  return {
    padKeys: { ...src.padKeys },
    padMidiNotes: { ...src.padMidiNotes },
    midiCCs: Object.fromEntries(
      Object.entries(src.midiCCs).map(([k, v]) => [k, { ...v }])
    ) as Record<MidiCCTargetId, MidiCCBinding>,
    midiControlNotes: { ...src.midiControlNotes },
  };
}

export function loadMappings(): MappingsConfig {
  const base = cloneMappings(DEFAULT_MAPPINGS);
  if (typeof window === 'undefined' || !window.localStorage) return base;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<MappingsConfig>;
    if (parsed.padKeys) {
      for (let p = 1; p <= 9; p++) {
        if (typeof parsed.padKeys[p] === 'string') {
          base.padKeys[p] = parsed.padKeys[p];
        }
      }
    }
    if (parsed.padMidiNotes) {
      for (let p = 1; p <= 9; p++) {
        const n = parsed.padMidiNotes[p];
        if (typeof n === 'number' && n >= 0 && n <= 127) {
          base.padMidiNotes[p] = n;
        }
      }
    }
    if (parsed.midiCCs) {
      for (const id of Object.keys(base.midiCCs) as MidiCCTargetId[]) {
        const b = parsed.midiCCs[id];
        if (b && typeof b.cc === 'number' && b.cc >= 0 && b.cc <= 127) {
          base.midiCCs[id] = {
            cc: b.cc,
            channel: typeof b.channel === 'number' ? b.channel : null,
          };
        }
      }
    }
    if (parsed.midiControlNotes) {
      for (const id of Object.keys(base.midiControlNotes) as MidiNoteTargetId[]) {
        const n = parsed.midiControlNotes[id];
        if (typeof n === 'number' && n >= 0 && n <= 127) {
          base.midiControlNotes[id] = n;
        }
      }
    }
  } catch {
    // Ignore malformed storage
  }
  return base;
}

export function saveMappings(config: MappingsConfig): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}
