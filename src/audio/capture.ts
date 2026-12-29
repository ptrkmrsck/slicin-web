// Microphone (getUserMedia) and Browser Tab Audio (getDisplayMedia) capture
// Records an audio MediaStream into a decoded ArrayBuffer ready for SlodanceEngine.

export type CaptureSource = 'mic' | 'tab';

export class AudioCaptureManager {
  private mediaStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private activeSource: CaptureSource | null = null;
  private onStoppedCallback: ((ab: ArrayBuffer, label: string) => void) | null = null;

  public getActiveSource(): CaptureSource | null {
    return this.activeSource;
  }

  public async startCapture(
    source: CaptureSource,
    onAutoStopped: (ab: ArrayBuffer, label: string) => void
  ): Promise<void> {
    if (this.activeSource) {
      await this.stopCapture();
    }

    let stream: MediaStream;
    if (source === 'mic') {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone capture is not supported in this browser.');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
    } else {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('Browser Tab Audio capture requires a desktop browser with getDisplayMedia.');
      }
      // Request video + audio (Chrome requires video: true for getDisplayMedia tab audio)
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        } as MediaTrackConstraints,
      });

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('No audio track shared. Be sure to check "Share tab audio" in the picker.');
      }
    }

    this.mediaStream = stream;
    this.activeSource = source;
    this.chunks = [];
    this.onStoppedCallback = onAutoStopped;

    // Record audio-only stream so MediaRecorder produces clean decodable audio
    const audioOnlyStream = new MediaStream(stream.getAudioTracks());
    const mimeType = pickAudioMimeType();
    const recorder = mimeType
      ? new MediaRecorder(audioOnlyStream, { mimeType })
      : new MediaRecorder(audioOnlyStream);

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.chunks.push(e.data);
      }
    };

    recorder.onstop = async () => {
      const capturedSource = this.activeSource ?? source;
      const blob = new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' });
      this.cleanupTracks();
      this.activeSource = null;
      this.recorder = null;
      this.chunks = [];

      if (blob.size > 0 && this.onStoppedCallback) {
        const ab = await blob.arrayBuffer();
        const label =
          capturedSource === 'mic'
            ? `mic_capture_${timestamp()}.webm`
            : `tab_capture_${timestamp()}.webm`;
        const cb = this.onStoppedCallback;
        this.onStoppedCallback = null;
        cb(ab, label);
      }
    };

    // If user clicks Chrome's native "Stop sharing" banner, finalize cleanly
    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (this.recorder && this.recorder.state === 'recording') {
          this.recorder.stop();
        }
      };
    }

    this.recorder = recorder;
    recorder.start(100);
  }

  public async stopCapture(): Promise<void> {
    if (this.recorder && this.recorder.state === 'recording') {
      this.recorder.stop();
    } else {
      this.cleanupTracks();
      this.activeSource = null;
      this.recorder = null;
    }
  }

  private cleanupTracks(): void {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
  }
}

function pickAudioMimeType(): string | undefined {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return undefined;
}

function timestamp(): string {
  return new Date().toLocaleTimeString([], { hour12: false }).replace(/:/g, '');
}
