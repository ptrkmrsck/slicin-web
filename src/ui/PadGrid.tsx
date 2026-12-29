import React, { useEffect, useState } from 'react';
import type { ABSlotState, SlodanceController } from '../audio/controller';
import type { SlodanceParams } from '../audio/types';
import type { MappingsConfig } from '../audio/mappings';
import { SLODANCE_DIATRANS_LABELS } from '../audio/scales';

interface PadGridProps {
  controller: SlodanceController;
  params: SlodanceParams;
  mappings: MappingsConfig;
  cueAB: ABSlotState;
  pitchAB: ABSlotState;
  lastTriggeredPad: number | null;
  lastPadTimestamp: number;
  showLabels: boolean;
}

interface PadMeta {
  pad: number;
  title: string;
  subtitle: string;
}

// SPD-SX physical row order (bottom-up numbering: top row P7–P9, mid row P4–P6, bottom row P1–P3)
export const PAD_META: PadMeta[] = [
  { pad: 7, title: 'Pitch A / B', subtitle: '2× tap rnd' },
  { pad: 8, title: 'Repeat loop', subtitle: 'Metro · stop seq' },
  { pad: 9, title: 'Step loop', subtitle: 'Main metro' },
  { pad: 4, title: 'Cue A / B', subtitle: '2× tap rnd' },
  { pad: 5, title: 'Little rep', subtitle: 'Tap · hold cue' },
  { pad: 6, title: 'Big rep', subtitle: 'Tap · hold cue' },
  { pad: 1, title: 'Big + verb', subtitle: 'Step · accent' },
  { pad: 2, title: 'Little step', subtitle: 'Tap tempo' },
  { pad: 3, title: 'Big step', subtitle: 'Tap tempo' },
];

export const PadGrid: React.FC<PadGridProps> = ({
  controller,
  params,
  mappings,
  cueAB,
  pitchAB,
  lastTriggeredPad,
  lastPadTimestamp,
  showLabels,
}) => {
  // Track per-pad pulse timestamps so multiple non-loop pads can fade independently
  // over their own slice duration (and rapid re-triggers restart the fade cleanly).
  const [padPulses, setPadPulses] = useState<Record<number, { ts: number; durMs: number }>>({});

  const getNonLoopDurationMs = (pad: number): number => {
    switch (pad) {
      case 1:
        // Big + verb: 8x the long chunk duration to echo the plate tail
        return Math.max(1120, Math.round(params.chunkmax * 8));
      case 2:
      case 5:
        // Little step / Little rep
        return Math.max(100, Math.round(params.chunkmin));
      case 3:
      case 6:
        // Big step / Big rep
        return Math.max(140, Math.round(params.chunkmax));
      case 4:
      case 7:
      default:
        // Cue A/B & Pitch A/B
        return 180;
    }
  };

  useEffect(() => {
    if (lastTriggeredPad === null || lastTriggeredPad === 8 || lastTriggeredPad === 9) return;
    const durMs = getNonLoopDurationMs(lastTriggeredPad);
    const ts = lastPadTimestamp;
    setPadPulses((prev) => ({ ...prev, [lastTriggeredPad]: { ts, durMs } }));

    const id = window.setTimeout(() => {
      setPadPulses((prev) => {
        if (prev[lastTriggeredPad]?.ts !== ts) return prev;
        const next = { ...prev };
        delete next[lastTriggeredPad];
        return next;
      });
    }, durMs + 30);

    return () => window.clearTimeout(id);
  }, [lastTriggeredPad, lastPadTimestamp]);

  const getPadStatusBadge = (pad: number): string | null => {
    switch (pad) {
      case 4:
        return `SLOT ${cueAB.activeSlot} (${cueAB.activeSlot === 'A' ? cueAB.slotA : cueAB.slotB})`;
      case 7:
        return `${pitchAB.activeSlot}: ${SLODANCE_DIATRANS_LABELS[params.diatonicIndex].split(' ')[0]} st`;
      case 8:
        return params.repeatMetro ? 'RUNNING' : 'OFF';
      case 9:
        return params.metonoff ? (params.grainFreeze ? 'FREEZE' : 'RUNNING') : 'OFF';
      default:
        return null;
    }
  };

  const isPadLatched = (pad: number): boolean => {
    if (pad === 8) return params.repeatMetro;
    if (pad === 9) return params.metonoff;
    return false;
  };

  return (
    <div
      className={`pad-grid ${showLabels ? 'labels-visible' : 'labels-minimal'}`}
      aria-label="SPD-SX 3x3 Pad Matrix"
    >
      {PAD_META.map((meta) => {
        const latched = isPadLatched(meta.pad);
        const isLoopBlinking =
          (meta.pad === 8 && params.repeatMetro) ||
          (meta.pad === 9 && params.metonoff && !params.grainFreeze);
        const isSolidLatched = meta.pad === 9 && params.metonoff && params.grainFreeze;
        const pulse = padPulses[meta.pad];
        const badge = getPadStatusBadge(meta.pad);

        return (
          <button
            key={meta.pad}
            type="button"
            className={`pad-btn ${isSolidLatched ? 'latched' : ''} ${
              isLoopBlinking ? 'loop-active' : ''
            }`}
            aria-label={`Pad ${meta.pad}: ${meta.title} (${meta.subtitle})`}
            aria-pressed={latched}
            onPointerDown={(e) => {
              e.preventDefault();
              controller.triggerPad(meta.pad);
            }}
          >
            {isLoopBlinking && (
              <span
                className="pad-loop-overlay"
                style={{ animationDuration: `${Math.max(80, Math.round(params.tempo))}ms` }}
                aria-hidden="true"
              />
            )}
            {pulse && !latched && (
              <span
                key={pulse.ts}
                className="pad-pulse-overlay"
                style={{ animationDuration: `${pulse.durMs}ms` }}
                aria-hidden="true"
              />
            )}
            <div className="pad-top">
              <span className="pad-num pad-reveal">{meta.pad}</span>
              <span className="pad-led" />
              <span className="pad-key pad-reveal">
                {mappings.padKeys[meta.pad] || '—'} · N{mappings.padMidiNotes[meta.pad]}
              </span>
            </div>
            <div className="pad-body pad-reveal">
              <div className="pad-title">{meta.title}</div>
              <div className="pad-sub">{meta.subtitle}</div>
            </div>
            {badge && <div className="pad-badge pad-reveal">{badge}</div>}
          </button>
        );
      })}
    </div>
  );
};
