// AudioContext lifecycle, AudioWorklet bridge, file loader, and built-in starter loop generator

import processorUrl from './worklet/slodance-processor.ts?worker&url';
import { loadSampleFromStore, saveSampleToStore } from './sample-store';
import type {
  MainToWorkletMessage,
  WorkletParamsUpdate,
  WorkletTelemetry,
  WorkletToMainMessage,
} from './types';

export interface LoadedSampleInfo {
  name: string;
  durationMs: number;
  sampleRate: number;
  channels: Float32Array[];
}

export class SlodanceEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  private currentSample: LoadedSampleInfo | null = null;
  private restorePromise: Promise<boolean> | null = null;
  private onTelemetryCb: ((t: WorkletTelemetry) => void) | null = null;
  private onSampleLoadedCb: ((info: LoadedSampleInfo, fromResample: boolean, preserveCue?: boolean) => void) | null = null;
  private pendingParams: WorkletParamsUpdate | null = null;

  public setCallbacks(
    onTelemetry: (t: WorkletTelemetry) => void,
    onSampleLoaded: (info: LoadedSampleInfo, fromResample: boolean, preserveCue?: boolean) => void
  ): void {
    this.onTelemetryCb = onTelemetry;
    this.onSampleLoadedCb = onSampleLoaded;
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public getSampleInfo(): LoadedSampleInfo | null {
    return this.currentSample;
  }

  public getAudioContext(): AudioContext | null {
    return this.ctx;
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

    this.initPromise = this.initInternal();
    await this.initPromise;
  }

  private async initInternal(): Promise<void> {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    await ctx.audioWorklet.addModule(processorUrl);

    const node = new AudioWorkletNode(ctx, 'slodance-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    node.port.onmessage = (event: MessageEvent<WorkletToMainMessage>) => {
      const msg = event.data;
      if (msg.type === 'telemetry') {
        this.onTelemetryCb?.(msg);
      } else if (msg.type === 'resampleComplete') {
        const durMs = (msg.channels[0].length / msg.sampleRate) * 1000;
        const info: LoadedSampleInfo = {
          name: `liverecord_${new Date().toLocaleTimeString([], { hour12: false })}.wav`,
          durationMs: durMs,
          sampleRate: msg.sampleRate,
          channels: msg.channels,
        };
        this.currentSample = info;
        void saveSampleToStore(info);
        this.onSampleLoadedCb?.(info, true);
      }
    };

    node.connect(ctx.destination);
    this.workletNode = node;
    this.initialized = true;

    if (this.pendingParams) {
      this.post({ type: 'setParams', params: this.pendingParams });
      this.pendingParams = null;
    }

    if (this.restorePromise) {
      await this.restorePromise;
    }

    if (this.currentSample) {
      this.sendBufferToWorklet(this.currentSample);
    }

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  private post(msg: MainToWorkletMessage, transfer?: Transferable[]): void {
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

  public updateParams(params: WorkletParamsUpdate): void {
    if (!this.workletNode) {
      this.pendingParams = { ...(this.pendingParams ?? {}), ...params };
      return;
    }
    this.post({ type: 'setParams', params });
  }

  public triggerStep(): void {
    this.post({ type: 'triggerStep' });
  }

  public triggerRepeat(): void {
    this.post({ type: 'triggerRepeat' });
  }

  public resetStepper(): void {
    this.post({ type: 'resetStepper' });
  }

  public setResample(recording: boolean): void {
    this.post({ type: 'setResample', recording });
  }

  public async loadFromArrayBuffer(arrayBuffer: ArrayBuffer, name: string): Promise<LoadedSampleInfo> {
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

    const info: LoadedSampleInfo = {
      name,
      durationMs: audioBuffer.duration * 1000,
      sampleRate: audioBuffer.sampleRate,
      channels,
    };

    this.currentSample = info;
    void saveSampleToStore(info);
    this.sendBufferToWorklet(info);
    this.onSampleLoadedCb?.(info, false);
    return info;
  }

  public restoreSavedSample(): Promise<boolean> {
    if (this.restorePromise) return this.restorePromise;
    this.restorePromise = (async () => {
      if (this.currentSample) return true;
      const saved = await loadSampleFromStore();
      if (!saved || this.currentSample) return Boolean(this.currentSample);
      this.currentSample = saved;
      if (this.workletNode) {
        this.sendBufferToWorklet(saved);
      }
      this.onSampleLoadedCb?.(saved, false, true);
      return true;
    })();
    return this.restorePromise;
  }

  public async loadFromFile(file: File): Promise<LoadedSampleInfo> {
    const ab = await file.arrayBuffer();
    return this.loadFromArrayBuffer(ab, file.name);
  }

  /**
   * Peak-normalize the currently loaded buffer to -1 dBFS (0.89125) without
   * resetting the user's Cue A/B slots.
   */
  public normalizeCurrentBuffer(targetPeak = 0.891250938): { applied: boolean; gainDb: number } {
    const cur = this.currentSample;
    if (!cur || cur.channels.length === 0 || cur.channels[0].length === 0) {
      return { applied: false, gainDb: 0 };
    }

    let peak = 0;
    for (const ch of cur.channels) {
      for (let i = 0; i < ch.length; i++) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
    }

    if (peak < 1e-6) {
      return { applied: false, gainDb: 0 };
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

    this.currentSample = nextInfo;
    void saveSampleToStore(nextInfo);
    if (this.workletNode) {
      this.sendBufferToWorklet(nextInfo);
    }
    this.onSampleLoadedCb?.(nextInfo, false, true);
    return { applied: true, gainDb };
  }

  public dispose(): void {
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
