// Web MIDI API input manager for `keyin`
// Handles Note-On, Note-Off, and spec CCs (16, 18, 80, 102, 106, 107, 110)
// Gracefully degrades on browsers without navigator.requestMIDIAccess (e.g., Safari).

import type { MidiDeviceInfo, MidiLogEntry } from '../../audio/midi';
import type { KeyinController } from './keyin-controller';

export interface KeyinMidiState {
  supported: boolean;
  connected: boolean;
  error: string | null;
  inputs: MidiDeviceInfo[];
  log: MidiLogEntry[];
}

export class KeyinMidiManager {
  private controller: KeyinController;
  private access: MIDIAccess | null = null;
  private enabledInputIds = new Set<string>();
  private log: MidiLogEntry[] = [];
  private logSerial = 0;
  private error: string | null = null;
  private listeners = new Set<(state: KeyinMidiState) => void>();
  private learnCallback: ((msg: { channel: number; cc: number }) => void) | null = null;

  constructor(controller: KeyinController) {
    this.controller = controller;
  }

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  public subscribe(cb: (state: KeyinMidiState) => void): () => void {
    this.listeners.add(cb);
    cb(this.getState());
    return () => this.listeners.delete(cb);
  }

  public getState(): KeyinMidiState {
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
      this.error = 'Web MIDI API is not available in this browser (use Chrome, Edge, or Firefox).';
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

  public startCCLearn(cb: (msg: { channel: number; cc: number }) => void): void {
    this.learnCallback = cb;
  }

  public cancelCCLearn(): void {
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

      if (status === 0x90) {
        if (d2 > 0) {
          this.pushLog(input.name || 'MIDI', `Ch ${channel} Note ${d1} On (${d2})`);
          this.controller.handleMidiNote(d1, d2);
        } else {
          this.controller.handleMidiNote(d1, 0);
        }
      } else if (status === 0x80) {
        this.controller.handleMidiNote(d1, 0);
      } else if (status === 0xb0) {
        this.pushLog(input.name || 'MIDI', `Ch ${channel} CC ${d1} = ${d2}`);
        if (this.learnCallback) {
          const cb = this.learnCallback;
          this.learnCallback = null;
          cb({ channel, cc: d1 });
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
