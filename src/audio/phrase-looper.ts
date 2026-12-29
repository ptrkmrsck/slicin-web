// Looping Phrase Recorder (p sends > p midiRecord / seq equivalent)
// Records timestamped SPD-SX pad triggers (1..9) while armed;
// on stop, loops playback back into the controller until stopped by Pad 1 or Pad 8.

export interface RecordedPadEvent {
  pad: number;
  timeMs: number;
}

export interface PhraseLooperState {
  isRecording: boolean;
  isPlaying: boolean;
  eventCount: number;
  loopLengthMs: number;
}

export class PhraseLooper {
  private events: RecordedPadEvent[] = [];
  private isRecording = false;
  private isPlaying = false;
  private recordStartTime = 0;
  private loopLengthMs = 0;

  private timers: number[] = [];
  private onTriggerPad: (pad: number, fromLooper: boolean) => void;
  private onStateChange: (state: PhraseLooperState) => void;

  constructor(
    onTriggerPad: (pad: number, fromLooper: boolean) => void,
    onStateChange: (state: PhraseLooperState) => void
  ) {
    this.onTriggerPad = onTriggerPad;
    this.onStateChange = onStateChange;
  }

  public getState(): PhraseLooperState {
    return {
      isRecording: this.isRecording,
      isPlaying: this.isPlaying,
      eventCount: this.events.length,
      loopLengthMs: this.loopLengthMs,
    };
  }

  public toggleRecord(): void {
    if (this.isRecording) {
      this.stopRecordingAndPlay();
    } else {
      this.startRecording();
    }
  }

  public startRecording(): void {
    this.stopPlayback();
    this.events = [];
    this.isRecording = true;
    this.recordStartTime = performance.now();
    this.loopLengthMs = 0;
    this.emitState();
  }

  public recordPad(pad: number): void {
    if (!this.isRecording) return;
    const now = performance.now();
    this.events.push({
      pad,
      timeMs: Math.max(0, now - this.recordStartTime),
    });
    this.emitState();
  }

  public stopRecordingAndPlay(): void {
    if (!this.isRecording) return;
    this.isRecording = false;
    const elapsed = performance.now() - this.recordStartTime;
    this.loopLengthMs = Math.max(100, elapsed);

    if (this.events.length > 0) {
      this.startPlayback();
    } else {
      this.emitState();
    }
  }

  public startPlayback(): void {
    if (this.events.length === 0 || this.loopLengthMs <= 0) return;
    this.clearTimers();
    this.isPlaying = true;
    this.scheduleLoopCycle();
    this.emitState();
  }

  public stopPlayback(): void {
    if (!this.isPlaying && this.timers.length === 0) return;
    this.clearTimers();
    this.isPlaying = false;
    this.emitState();
  }

  public clear(): void {
    this.stopPlayback();
    this.isRecording = false;
    this.events = [];
    this.loopLengthMs = 0;
    this.emitState();
  }

  private scheduleLoopCycle(): void {
    if (!this.isPlaying) return;
    this.clearTimers();

    for (const ev of this.events) {
      const id = window.setTimeout(() => {
        if (!this.isPlaying) return;
        this.onTriggerPad(ev.pad, true);
      }, ev.timeMs);
      this.timers.push(id);
    }

    // Re-trigger loop at end (seq end-bang loops itself)
    const endId = window.setTimeout(() => {
      if (!this.isPlaying) return;
      this.scheduleLoopCycle();
    }, this.loopLengthMs);
    this.timers.push(endId);
  }

  private clearTimers(): void {
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers = [];
  }

  private emitState(): void {
    this.onStateChange(this.getState());
  }
}
