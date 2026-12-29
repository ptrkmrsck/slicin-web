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
  const [flashingPad, setFlashingPad] = useState<number | null>(null);

  useEffect(() => {
    if (lastTriggeredPad === null) return;
    setFlashingPad(lastTriggeredPad);
    const id = window.setTimeout(() => {
      setFlashingPad((curr) => (curr === lastTriggeredPad ? null : curr));
    }, 130);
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
    if (pad === 1) return params.reverbAccent;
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
        const flashing = flashingPad === meta.pad;
        const badge = getPadStatusBadge(meta.pad);

        return (
          <button
            key={meta.pad}
            type="button"
            className={`pad-btn ${latched ? 'latched' : ''} ${flashing ? 'flashing' : ''}`}
            aria-label={`Pad ${meta.pad}: ${meta.title} (${meta.subtitle})`}
            aria-pressed={latched}
            onPointerDown={(e) => {
              e.preventDefault();
              controller.triggerPad(meta.pad);
            }}
          >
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
