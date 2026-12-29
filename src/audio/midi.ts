// Web MIDI API input router (Roland SPD-SX + Launch Control XL / CC & Note Map)
// Gracefully degrades when navigator.requestMIDIAccess is unavailable (e.g. iOS Safari).

import type { SlodanceController } from './controller';

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
  enabled: boolean;
}

export interface MidiLogEntry {
  id: number;
  time: string;
  device: string;
  summary: string;
}

export interface MidiManagerState {
  supported: boolean;
  connected: boolean;
  error: string | null;
  inputs: MidiDeviceInfo[];
  log: MidiLogEntry[];
}

export interface LearnedMidiMessage {
  type: 'note' | 'cc';
  channel: number;
  number: number; // note number or CC number
}

export class MidiManager {
  private controller: SlodanceController;
  private access: MIDIAccess | null = null;
  private enabledInputIds = new Set<string>();
  private log: MidiLogEntry[] = [];
  private logSerial = 0;
  private error: string | null = null;
  private listeners = new Set<(state: MidiManagerState) => void>();
  private learnCallback: ((msg: LearnedMidiMessage) => void) | null = null;

  constructor(controller: SlodanceController) {
    this.controller = controller;
  }

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  public subscribe(cb: (state: MidiManagerState) => void): () => void {
    this.listeners.add(cb);
    cb(this.getState());
    return () => this.listeners.delete(cb);
  }

  public getState(): MidiManagerState {
    const inputs: MidiDeviceInfo[] = [];
    if (this.access) {
      this.access.inputs.forEach((input) => {
        inputs.push({
          id: input.id,
          name: input.name || 'Unnamed MIDI Device',
          manufacturer: input.manufacturer || '',
          state: input.state,
          enabled: this.enabledInputIds.has(input.id),
        });
      });
    }
    return {
      supported: this.isSupported(),
      connected: this.access !== null,
      error: this.error,
      inputs,
      log: [...this.log],
    };
  }

  public async connect(): Promise<void> {
    if (!this.isSupported()) {
      this.error = 'Web MIDI API is not available in this browser (use Chrome/Edge/Android).';
      this.emit();
      return;
    }

    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      this.access = access;
      this.error = null;

      access.inputs.forEach((input) => {
        this.enabledInputIds.add(input.id);
        this.bindInput(input);
      });

      access.onstatechange = () => {
        if (!this.access) return;
        this.access.inputs.forEach((input) => {
          if (input.state === 'connected' && !this.enabledInputIds.has(input.id)) {
            this.enabledInputIds.add(input.id);
          }
          this.bindInput(input);
        });
        this.emit();
      };

      this.emit();
    } catch (err) {
      this.error = err instanceof Error ? err.message : 'Failed to access MIDI devices.';
      this.emit();
    }
  }

  public toggleInput(id: string): void {
    if (this.enabledInputIds.has(id)) {
      this.enabledInputIds.delete(id);
    } else {
      this.enabledInputIds.add(id);
    }
    this.emit();
  }

  public clearLog(): void {
    this.log = [];
    this.emit();
  }

  public startLearn(cb: (msg: LearnedMidiMessage) => void): void {
    this.learnCallback = cb;
  }

  public cancelLearn(): void {
    this.learnCallback = null;
  }

  public dispose(): void {
    this.learnCallback = null;
    if (this.access) {
      this.access.onstatechange = null;
      this.access.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
      this.access = null;
    }
  }

  private bindInput(input: MIDIInput): void {
    input.onmidimessage = (ev: MIDIMessageEvent) => {
      if (!this.enabledInputIds.has(input.id)) return;
      const data = ev.data;
      if (!data || data.length < 2) return;

      const status = data[0] & 0xf0;
      const channel = (data[0] & 0x0f) + 1; // 1..16
      const d1 = data[1];
      const d2 = data.length > 2 ? data[2] : 0;

      if (status === 0x90 && d2 > 0) {
        this.pushLog(input.name || 'MIDI', `Ch ${channel} Note ${d1} vel ${d2}`);
        if (this.learnCallback) {
          const cb = this.learnCallback;
          this.learnCallback = null;
          cb({ type: 'note', channel, number: d1 });
          return;
        }
        this.controller.handleMidiNoteOn(channel, d1, d2);
      } else if (status === 0xb0) {
        this.pushLog(input.name || 'MIDI', `Ch ${channel} CC ${d1} = ${d2}`);
        if (this.learnCallback) {
          const cb = this.learnCallback;
          this.learnCallback = null;
          cb({ type: 'cc', channel, number: d1 });
          return;
        }
        this.controller.handleMidiCC(channel, d1, d2);
      }
    };
  }

  private pushLog(device: string, summary: string): void {
    this.log.unshift({
      id: ++this.logSerial,
      time: new Date().toLocaleTimeString([], { hour12: false }),
      device,
      summary,
    });
    if (this.log.length > 24) {
      this.log.length = 24;
    }
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    for (const cb of this.listeners) cb(state);
  }
}
