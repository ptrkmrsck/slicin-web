// AudioContext lifecycle, AudioWorklet bridge, and decoded buffer loader for `keyin`

import processorUrl from './worklet/keyin-processor.ts?worker&url';
import type { LoadedSampleInfo } from '../../audio/engine';
import type {
  KeyinMainToWorkletMessage,
  KeyinTelemetry,
  KeyinWorkletParams,
  KeyinWorkletToMainMessage,
} from './types';

export class KeyinEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private runId = 0;

  private activeSample: LoadedSampleInfo | null = null;
  private pendingParams: KeyinWorkletParams | null = null;
  private pendingCuesMs: number[] | null = null;
  private pendingHeldVoices = new Set<number>();
  private onTelemetryCb: ((t: KeyinTelemetry) => void) | null = null;
  private onResampleCompleteCb: ((info: LoadedSampleInfo) => void) | null = null;

  public setTelemetryCallback(cb: (t: KeyinTelemetry) => void): void {
    this.onTelemetryCb = cb;
  }

  public setResampleCallback(cb: (info: LoadedSampleInfo) => void): void {
    this.onResampleCompleteCb = cb;
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public async ensureStarted(): Promise<void> {
    if (this.initialized && this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    if (this.initPromise) {
      await this.initPromise;
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const myRunId = this.runId;
    this.initPromise = this.initInternal(myRunId);
    await this.initPromise;
  }

  private async initInternal(myRunId: number): Promise<void> {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    await ctx.audioWorklet.addModule(processorUrl);
    if (myRunId !== this.runId) {
      void ctx.close().catch(() => {});
      return;
    }

    const node = new AudioWorkletNode(ctx, 'keyin-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    node.port.onmessage = (event: MessageEvent<KeyinWorkletToMainMessage>) => {
      const msg = event.data;
      if (msg.type === 'telemetry') {
        this.onTelemetryCb?.(msg);
      } else if (msg.type === 'resampleComplete') {
        const durMs = (msg.channels[0].length / msg.sampleRate) * 1000;
        const info: LoadedSampleInfo = {
          name: `keyin_resample_${new Date().toLocaleTimeString([], { hour12: false })}.wav`,
          durationMs: durMs,
          sampleRate: msg.sampleRate,
          channels: msg.channels,
        };
        this.activeSample = info;
        this.onResampleCompleteCb?.(info);
      }
    };

    node.connect(ctx.destination);
    this.workletNode = node;
    this.initialized = true;

    if (this.pendingParams) {
      this.post({ type: 'setParams', params: this.pendingParams });
      this.pendingParams = null;
    }

    if (this.activeSample) {
      this.sendBufferToWorklet(this.activeSample);
    }

    if (this.pendingCuesMs) {
      this.post({ type: 'setCues', cuesMs: this.pendingCuesMs });
      this.pendingCuesMs = null;
    }

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (this.pendingHeldVoices.size > 0) {
      for (const voiceIndex of this.pendingHeldVoices) {
        this.post({ type: 'noteOn', voiceIndex });
      }
      this.pendingHeldVoices.clear();
    }
  }

  private post(msg: KeyinMainToWorkletMessage, transfer?: Transferable[]): void {
    if (!this.workletNode) return;
    if (transfer) {
      this.workletNode.port.postMessage(msg, transfer);
    } else {
      this.workletNode.port.postMessage(msg);
    }
  }

  private sendBufferToWorklet(info: LoadedSampleInfo): void {
    if (!this.workletNode) return;
    const copyL = new Float32Array(info.channels[0]);
    const copyR = new Float32Array(info.channels.length > 1 ? info.channels[1] : info.channels[0]);
    this.post(
      {
        type: 'loadBuffer',
        channels: [copyL, copyR],
        sampleRate: info.sampleRate,
      },
      [copyL.buffer, copyR.buffer]
    );
  }

  public async decodeArrayBuffer(arrayBuffer: ArrayBuffer, name: string): Promise<LoadedSampleInfo> {
    await this.ensureStarted();
    if (!this.ctx) throw new Error('AudioContext not initialized');

    const audioBuffer = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    const channels: Float32Array[] = [];
    const chCount = Math.min(2, audioBuffer.numberOfChannels);
    for (let c = 0; c < chCount; c++) {
      channels.push(new Float32Array(audioBuffer.getChannelData(c)));
    }
    if (channels.length === 1) {
      channels.push(new Float32Array(channels[0]));
    }

    return {
      name,
      durationMs: audioBuffer.duration * 1000,
      sampleRate: audioBuffer.sampleRate,
      channels,
    };
  }

  public async decodeFile(file: File): Promise<LoadedSampleInfo> {
    const ab = await file.arrayBuffer();
    return this.decodeArrayBuffer(ab, file.name);
  }

  public setResample(recording: boolean): void {
    this.post({ type: 'setResample', recording });
  }

  /**
   * Peak-normalize the active buffer to -1 dBFS (0.89125).
   */
  public normalizeCurrentBuffer(targetPeak = 0.891250938): {
    applied: boolean;
    gainDb: number;
    sample: LoadedSampleInfo | null;
  } {
    const cur = this.activeSample;
    if (!cur || cur.channels.length === 0 || cur.channels[0].length === 0) {
      return { applied: false, gainDb: 0, sample: null };
    }

    let peak = 0;
    for (const ch of cur.channels) {
      for (let i = 0; i < ch.length; i++) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
    }
    if (peak < 1e-6) {
      return { applied: false, gainDb: 0, sample: null };
    }

    const scale = targetPeak / peak;
    const gainDb = 20 * Math.log10(scale);

    const normalizedChannels = cur.channels.map((ch) => {
      const out = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) {
        out[i] = Math.max(-1, Math.min(1, ch[i] * scale));
      }
      return out;
    });

    const nextInfo: LoadedSampleInfo = {
      ...cur,
      channels: normalizedChannels,
    };
    this.activeSample = nextInfo;
    if (this.workletNode) {
      this.sendBufferToWorklet(nextInfo);
    }
    return { applied: true, gainDb, sample: nextInfo };
  }

  /**
   * Atomically swap a pre-decoded LoadedSampleInfo into the AudioWorklet
   * without glitching live playback or resetting user FX/speed settings.
   */
  public activateSample(info: LoadedSampleInfo): void {
    this.activeSample = info;
    if (this.workletNode) {
      this.sendBufferToWorklet(info);
    }
  }

  public setCuesMs(cuesMs: number[]): void {
    if (!this.workletNode) {
      this.pendingCuesMs = cuesMs.slice();
      return;
    }
    this.post({ type: 'setCues', cuesMs });
  }

  public setCueMs(voiceIndex: number, cueMs: number): void {
    if (this.pendingCuesMs && voiceIndex >= 0 && voiceIndex < this.pendingCuesMs.length) {
      this.pendingCuesMs[voiceIndex] = cueMs;
    }
    this.post({ type: 'setCue', voiceIndex, cueMs });
  }

  public updateParams(params: KeyinWorkletParams): void {
    if (!this.workletNode) {
      this.pendingParams = { ...(this.pendingParams ?? {}), ...params };
      return;
    }
    this.post({ type: 'setParams', params });
  }

  public noteOn(voiceIndex: number): void {
    if (!this.workletNode) {
      this.pendingHeldVoices.add(voiceIndex);
      return;
    }
    this.post({ type: 'noteOn', voiceIndex });
  }

  public noteOff(voiceIndex: number): void {
    if (!this.workletNode) {
      this.pendingHeldVoices.delete(voiceIndex);
      return;
    }
    this.post({ type: 'noteOff', voiceIndex });
  }

  public releaseAll(): void {
    this.pendingHeldVoices.clear();
    this.post({ type: 'releaseAll' });
  }

  public dispose(): void {
    this.runId++;
    this.releaseAll();
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.initialized = false;
    this.initPromise = null;
  }
}
