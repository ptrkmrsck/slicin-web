// Timestamped MIDI / QWERTY Loop Recorder (p midiRecord / seq)
// - Stores { timeMs, voiceIndex, isOn } relative to record start
// - Stopping Record immediately starts seamless looping playback
// - Stopping Playback sends releaseAll() so no voices hang

export interface KeyinLoopEvent {
  timeMs: number;
  voiceIndex: number;
  isOn: boolean;
}

export interface KeyinLooperState {
  isRecording: boolean;
  isPlaying: boolean;
  eventCount: number;
  loopDurationMs: number;
}

export class KeyinMidiLooper {
  private events: KeyinLoopEvent[] = [];
  private isRecording = false;
  private isPlaying = false;
  private recordStartMs = 0;
  private loopDurationMs = 0;

  private timers: number[] = [];
  private onNoteEvent: (voiceIndex: number, isOn: boolean) => void;
  private onReleaseAll: () => void;
  private onStateChange: (state: KeyinLooperState) => void;

  constructor(
    onNoteEvent: (voiceIndex: number, isOn: boolean) => void,
    onReleaseAll: () => void,
    onStateChange: (state: KeyinLooperState) => void
  ) {
    this.onNoteEvent = onNoteEvent;
    this.onReleaseAll = onReleaseAll;
    this.onStateChange = onStateChange;
  }

  public getState(): KeyinLooperState {
    return {
      isRecording: this.isRecording,
      isPlaying: this.isPlaying,
      eventCount: this.events.length,
      loopDurationMs: this.loopDurationMs,
    };
  }

  public recordNote(voiceIndex: number, isOn: boolean): void {
    if (!this.isRecording) return;
    const now = performance.now();
    this.events.push({
      timeMs: Math.max(0, now - this.recordStartMs),
      voiceIndex,
      isOn,
    });
    this.emit();
  }

  public toggleRecord(): void {
    if (this.isRecording) {
      this.stopRecordAndPlay();
    } else {
      this.startRecord();
    }
  }

  public startRecord(): void {
    this.clearTimers();
    if (this.isPlaying) {
      this.isPlaying = false;
      this.onReleaseAll();
    }
    this.events = [];
    this.loopDurationMs = 0;
    this.recordStartMs = performance.now();
    this.isRecording = true;
    this.emit();
  }

  public stopRecordAndPlay(): void {
    if (!this.isRecording) return;
    this.isRecording = false;
    const elapsed = Math.max(100, performance.now() - this.recordStartMs);
    this.loopDurationMs = elapsed;

    if (this.events.length > 0) {
      this.startPlayback();
    } else {
      this.emit();
    }
  }

  public togglePlayback(): void {
    if (this.isRecording) {
      this.stopRecordAndPlay();
      return;
    }
    if (this.isPlaying) {
      this.stopPlayback();
    } else {
      this.startPlayback();
    }
  }

  public startPlayback(): void {
    if (this.events.length === 0 || this.loopDurationMs <= 0) return;
    this.clearTimers();
    this.isRecording = false;
    this.isPlaying = true;
    this.scheduleCycle();
    this.emit();
  }

  public stopPlayback(): void {
    this.clearTimers();
    const wasActive = this.isPlaying || this.isRecording;
    this.isRecording = false;
    this.isPlaying = false;
    if (wasActive) {
      this.onReleaseAll();
    }
    this.emit();
  }

  public clear(): void {
    this.stopPlayback();
    this.events = [];
    this.loopDurationMs = 0;
    this.emit();
  }

  public dispose(): void {
    this.clearTimers();
    this.isRecording = false;
    this.isPlaying = false;
  }

  private scheduleCycle(): void {
    if (!this.isPlaying || this.events.length === 0 || this.loopDurationMs <= 0) return;
    this.clearTimers();

    for (const ev of this.events) {
      const id = window.setTimeout(() => {
        if (!this.isPlaying) return;
        this.onNoteEvent(ev.voiceIndex, ev.isOn);
      }, ev.timeMs);
      this.timers.push(id);
    }

    // Re-trigger seamlessly at loop boundary
    const loopId = window.setTimeout(() => {
      if (!this.isPlaying) return;
      this.onReleaseAll();
      this.scheduleCycle();
    }, this.loopDurationMs);
    this.timers.push(loopId);
  }

  private clearTimers(): void {
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers = [];
  }

  private emit(): void {
    this.onStateChange(this.getState());
  }
}
