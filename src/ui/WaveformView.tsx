import React, { useEffect, useRef } from 'react';
import type { LoadedSampleInfo } from '../audio/engine';
import type { ABSlotState, SlodanceController } from '../audio/controller';
import type { SlodanceParams, WorkletTelemetry } from '../audio/types';
import { euclideanMod } from '../audio/scales';

interface WaveformViewProps {
  controller: SlodanceController;
  sample: LoadedSampleInfo | null;
  params: SlodanceParams;
  cueAB: ABSlotState;
  isDraggingFile: boolean;
  onRequestLoadFile: () => void;
}

export const WaveformView: React.FC<WaveformViewProps> = ({
  controller,
  sample,
  params,
  cueAB,
  isDraggingFile,
  onRequestLoadFile,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const telemetryRef = useRef<WorkletTelemetry>(controller.getSnapshot().telemetry);
  const peaksRef = useRef<Float32Array | null>(null);
  const isScrubbingRef = useRef(false);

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

          // Pure white paper background + single outer hairline border
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = '#cccccc';
          ctx.lineWidth = 1;
          ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

          const midY = Math.round(h * 0.5) + 0.5;
          const t = telemetryRef.current;
          const fileDur = sample?.durationMs ?? t.fileDurMs;

          // Subtle slice-window wash (calm single cloud span during Freeze; per-step wash otherwise)
          if (fileDur > 0) {
            const offsetMs = (params.cueOffset / 127) * fileDur;
            const cueIncMs = fileDur / Math.max(1, params.sampleScope);
            const previewSpanMs = params.duration * Math.abs(params.speed);
            const stepCount = Math.max(1, Math.min(32, Math.round(params.steps)));

            if (params.grainFreeze) {
              const cloudSpanMs = (stepCount - 1) * cueIncMs + previewSpanMs;
              const sx = (euclideanMod(offsetMs, fileDur) / fileDur) * w;
              const sw = Math.max(3, Math.min(w, (cloudSpanMs / fileDur) * w));
              ctx.fillStyle = 'rgba(24, 24, 24, 0.12)';
              if (sx + sw <= w) {
                ctx.fillRect(sx, 1, sw, h - 2);
              } else {
                ctx.fillRect(sx, 1, w - sx, h - 2);
                ctx.fillRect(1, 1, sx + sw - w, h - 2);
              }
            } else {
              const previewSpanW = Math.min(w, (previewSpanMs / fileDur) * w);
              ctx.fillStyle = 'rgba(24, 24, 24, 0.05)';
              for (let k = 0; k < stepCount; k++) {
                const sMs = euclideanMod(offsetMs + k * cueIncMs, fileDur);
                const sx = (sMs / fileDur) * w;
                if (sx + previewSpanW <= w) {
                  ctx.fillRect(sx, 1, previewSpanW, h - 2);
                } else {
                  ctx.fillRect(sx, 1, w - sx, h - 2);
                  ctx.fillRect(1, 1, sx + previewSpanW - w, h - 2);
                }
              }
            }
          }

          // Active slice window highlight while sounding (skipped in Freeze to avoid 66 Hz jitter)
          if (fileDur > 0 && t.activeVoices > 0 && !params.grainFreeze) {
            const spanMs = t.lastSliceDurMs * Math.abs(t.lastSliceSpeed);
            const startNorm = euclideanMod(t.lastSliceCueMs, fileDur) / fileDur;
            const spanNorm = Math.min(1, spanMs / fileDur);
            const isRev = t.lastSliceSpeed < 0;

            ctx.fillStyle = isRev
              ? 'rgba(24, 24, 24, 0.16)'
              : 'rgba(24, 24, 24, 0.11)';

            const x0 = startNorm * w;
            const sw = Math.max(2, spanNorm * w);
            if (x0 + sw <= w) {
              ctx.fillRect(x0, 1, sw, h - 2);
            } else {
              ctx.fillRect(x0, 1, w - x0, h - 2);
              ctx.fillRect(1, 1, x0 + sw - w, h - 2);
            }
          }

          // Waveform peaks in crisp ink (#181818)
          const peaks = peaksRef.current;
          if (peaks) {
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
          } else {
            // Aesthetic minimalist empty state: fine dashed zero-line + crisp corner ticks + prompt
            ctx.strokeStyle = '#e0e0e0';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(16, midY);
            ctx.lineTo(w - 16, midY);
            ctx.stroke();
            ctx.setLineDash([]);

            // Subtle pill-less paper mask behind centered prompt
            const label = 'drop audio or video · click to load';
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

          // Clean uniform top/bottom ink ticks at each slice start point
          if (fileDur > 0) {
            const offsetMs = (params.cueOffset / 127) * fileDur;
            const cueIncMs = fileDur / Math.max(1, params.sampleScope);
            const stepCount = Math.max(1, Math.min(32, Math.round(params.steps)));

            ctx.fillStyle = '#181818';
            for (let k = 0; k < stepCount; k++) {
              const sMs = euclideanMod(offsetMs + k * cueIncMs, fileDur);
              const sx = Math.round((sMs / fileDur) * w);
              ctx.fillRect(sx - 1, 0, 2, 5);
              ctx.fillRect(sx - 1, h - 5, 2, 5);
            }
          }

          // Cue A & B top-edge labels (no vertical lines)
          const drawSlotLabel = (slotVal: number, label: string, active: boolean) => {
            const x = Math.round((slotVal / 127) * w);
            ctx.fillStyle = active ? '#181818' : '#858585';
            ctx.font = '11px Courier, monospace';
            ctx.textAlign = 'left';
            ctx.fillText(label, Math.min(w - 12, x + 3), 13);
          };
          drawSlotLabel(cueAB.slotA, 'A', cueAB.activeSlot === 'A');
          drawSlotLabel(cueAB.slotB, 'B', cueAB.activeSlot === 'B');

          // Precision Playhead: ink top-rail active slice bar + blue hairline + ink top & bottom triangles
          if (fileDur > 0) {
            if (t.activeVoices > 0 && !params.grainFreeze) {
              const spanMs = t.lastSliceDurMs * Math.abs(t.lastSliceSpeed);
              const startNorm = euclideanMod(t.lastSliceCueMs, fileDur) / fileDur;
              const sw = Math.max(2, Math.min(1, spanMs / fileDur) * w);
              const x0 = startNorm * w;
              ctx.fillStyle = '#181818';
              if (x0 + sw <= w) {
                ctx.fillRect(x0, 0, sw, 2.5);
              } else {
                ctx.fillRect(x0, 0, w - x0, 2.5);
                ctx.fillRect(0, 0, x0 + sw - w, 2.5);
              }
            }

            // In Freeze, anchor playhead calmly at Cue offset instead of jittering at 66 Hz
            const anchorMs = params.grainFreeze ? (params.cueOffset / 127) * fileDur : t.cueMs;
            const playNorm = euclideanMod(anchorMs, fileDur) / fileDur;
            const pxInt = Math.round(playNorm * w);
            const px = pxInt + 0.5;
            const triH = 6.5;
            const triHalfW = 5.5;

            // Crisp 1px classic hyperlink blue vertical line between the triangle tips
            ctx.strokeStyle = '#0000ee';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(px, triH);
            ctx.lineTo(px, h - triH);
            ctx.stroke();

            // Matching top (pointing down) & bottom (pointing up) ink triangles
            // Sized cleanly over the 5px slice ticks so no stub peeks out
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
          }

          ctx.restore();
        }
      }
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [sample, cueAB, params]);

  const scrubFromPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    controller.setCueNorm(norm);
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
            scrubFromPointer(e);
          }}
          onPointerMove={(e) => {
            if (isScrubbingRef.current) scrubFromPointer(e);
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
            <span>Drop audio or video file to load into soundblocks</span>
          </div>
        )}
      </div>
    </div>
  );
};
