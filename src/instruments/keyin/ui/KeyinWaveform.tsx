import React, { useEffect, useRef } from 'react';
import type { LoadedSampleInfo } from '../../../audio/engine';
import type { KeyinController } from '../keyin-controller';
import type { KeyinTelemetry } from '../types';

interface KeyinWaveformProps {
  controller: KeyinController;
  sample: LoadedSampleInfo | null;
  cuesMs: number[];
  selectedVoiceIndex: number;
  selectionStartMs: number;
  isDraggingFile: boolean;
  onRequestLoadFile: () => void;
}

export const KeyinWaveform: React.FC<KeyinWaveformProps> = ({
  controller,
  sample,
  cuesMs,
  selectedVoiceIndex,
  selectionStartMs,
  isDraggingFile,
  onRequestLoadFile,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const telemetryRef = useRef<KeyinTelemetry>(controller.getSnapshot().telemetry);
  const peaksRef = useRef<Float32Array | null>(null);
  const isScrubbingRef = useRef(false);

  // Precompute waveform min/max peaks on sample change
  useEffect(() => {
    if (!sample || sample.channels.length === 0 || sample.channels[0].length === 0) {
      peaksRef.current = null;
      return;
    }
    const bins = 900;
    const peaks = new Float32Array(bins * 2);
    const ch0 = sample.channels[0];
    const ch1 = sample.channels.length > 1 ? sample.channels[1] : ch0;
    const len = ch0.length;
    const step = len / bins;

    for (let b = 0; b < bins; b++) {
      const start = Math.floor(b * step);
      const end = Math.min(len, Math.max(start + 1, Math.floor((b + 1) * step)));
      let min = 1;
      let max = -1;
      const stride = Math.max(1, Math.floor((end - start) / 64));
      for (let i = start; i < end; i += stride) {
        const v = (ch0[i] + ch1[i]) * 0.5;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      peaks[b * 2] = min;
      peaks[b * 2 + 1] = max;
    }
    peaksRef.current = peaks;
  }, [sample]);

  useEffect(() => {
    return controller.subscribeTelemetry((t) => {
      telemetryRef.current = t;
    });
  }, [controller]);

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(1, Math.floor(rect.width));
        const h = Math.max(1, Math.floor(rect.height));

        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);

          // Pure white paper + single outer hairline border
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = '#cccccc';
          ctx.lineWidth = 1;
          ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

          const midY = Math.round(h * 0.5) + 0.5;
          const fileDur = sample?.durationMs ?? 0;
          const t = telemetryRef.current;
          const peaks = peaksRef.current;

          if (peaks && fileDur > 0) {
            // Faint full-height vertical hairlines for all 32 cue points (behind waveform)
            ctx.lineWidth = 1;
            for (let i = 0; i < cuesMs.length; i++) {
              const cx = Math.round((cuesMs[i] / fileDur) * w) + 0.5;
              ctx.strokeStyle =
                i === selectedVoiceIndex
                  ? 'rgba(24, 24, 24, 0.24)'
                  : 'rgba(24, 24, 24, 0.10)';
              ctx.beginPath();
              ctx.moveTo(cx, 5);
              ctx.lineTo(cx, h - 5);
              ctx.stroke();
            }

            // Waveform peaks in crisp ink (#181818) — matches slicin WaveformView
            const bins = peaks.length / 2;
            const ampY = h * 0.42;
            ctx.fillStyle = '#181818';
            const barW = Math.max(1, w / bins);
            for (let b = 0; b < bins; b++) {
              const x = (b / bins) * w;
              const min = peaks[b * 2];
              const max = peaks[b * 2 + 1];
              const yTop = midY - max * ampY;
              const yBot = midY - min * ampY;
              ctx.fillRect(x, yTop, barW, Math.max(1, yBot - yTop));
            }

            // Clean uniform top/bottom ink ticks at all 32 cue points (matching slicin)
            for (let i = 0; i < cuesMs.length; i++) {
              const cx = Math.round((cuesMs[i] / fileDur) * w);
              const isSelected = i === selectedVoiceIndex;
              ctx.fillStyle = isSelected ? '#181818' : '#535353';
              ctx.fillRect(cx - 1, 0, 2, 5);
              ctx.fillRect(cx - 1, h - 5, 2, 5);
            }

            // Subtle dashed hairline for manual selection point (for Assign)
            if (selectionStartMs > 0) {
              const selX = Math.round((selectionStartMs / fileDur) * w) + 0.5;
              ctx.strokeStyle = '#858585';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(selX, 5);
              ctx.lineTo(selX, h - 5);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            // Unified slicin-style precision playhead(s):
            // 1px hyperlink blue (#0000ee) vertical line + top & bottom ink triangles
            const triH = 6.5;
            const triHalfW = 5.5;
            const drawPlayhead = (norm: number) => {
              const px = Math.round(norm * w) + 0.5;

              ctx.strokeStyle = '#0000ee';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(px, triH);
              ctx.lineTo(px, h - triH);
              ctx.stroke();

              ctx.fillStyle = '#181818';
              ctx.beginPath();
              ctx.moveTo(px - triHalfW, 0);
              ctx.lineTo(px + triHalfW, 0);
              ctx.lineTo(px, triH);
              ctx.closePath();
              ctx.fill();

              ctx.beginPath();
              ctx.moveTo(px - triHalfW, h);
              ctx.lineTo(px + triHalfW, h);
              ctx.lineTo(px, h - triH);
              ctx.closePath();
              ctx.fill();
            };

            let anyActive = false;
            for (let i = 0; i < t.playheadNorms.length; i++) {
              const norm = t.playheadNorms[i];
              if (norm < 0) continue;
              anyActive = true;
              drawPlayhead(norm);
            }

            // When idle, park the unified playhead at the selected voice's cue point
            if (!anyActive && cuesMs.length > 0) {
              const idx = Math.max(0, Math.min(cuesMs.length - 1, selectedVoiceIndex));
              drawPlayhead(cuesMs[idx] / fileDur);
            }
          } else {
            // Minimalist empty state
            ctx.strokeStyle = '#e0e0e0';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(16, midY);
            ctx.lineTo(w - 16, midY);
            ctx.stroke();
            ctx.setLineDash([]);

            const label = 'drop audio file or click to load · play keys to trigger 32 cues';
            ctx.font = '13px Courier, monospace';
            const textW = ctx.measureText(label).width;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(w / 2 - textW / 2 - 12, midY - 11, textW + 24, 22);

            ctx.fillStyle = '#535353';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, w / 2, midY);
            ctx.textBaseline = 'alphabetic';
          }

          ctx.restore();
        }
      }
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [sample, cuesMs, selectedVoiceIndex, selectionStartMs]);

  const selectFromPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sample || sample.durationMs <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    controller.setSelectionStartMs(norm * sample.durationMs);
  };

  return (
    <div className="graph-wrap">
      <div className={`waveform-container ${isDraggingFile ? 'drop-active' : ''}`}>
        <canvas
          ref={canvasRef}
          className={`waveform-canvas ${!sample ? 'empty' : ''}`}
          onPointerDown={(e) => {
            if (!sample) {
              onRequestLoadFile();
              return;
            }
            e.currentTarget.setPointerCapture(e.pointerId);
            isScrubbingRef.current = true;
            selectFromPointer(e);
          }}
          onPointerMove={(e) => {
            if (isScrubbingRef.current) selectFromPointer(e);
          }}
          onPointerUp={() => {
            isScrubbingRef.current = false;
          }}
          onPointerCancel={() => {
            isScrubbingRef.current = false;
          }}
        />
        {isDraggingFile && (
          <div className="drop-overlay">
            <span>Drop audio file to load into keyin</span>
          </div>
        )}
      </div>
    </div>
  );
};
