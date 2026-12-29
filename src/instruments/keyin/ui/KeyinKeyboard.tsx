import React, { useEffect, useRef, useState } from 'react';
import type { KeyinController } from '../keyin-controller';
import { formatKeyCap, type KeyinKeyBindings } from '../types';

interface KeyinKeyboardProps {
  controller: KeyinController;
  lowestMidiNote: number;
  selectedVoiceIndex: number;
  keyBindings: KeyinKeyBindings;
  showLabels: boolean;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

function midiNoteToLabel(midi: number): string {
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

export const KeyinKeyboard: React.FC<KeyinKeyboardProps> = ({
  controller,
  lowestMidiNote,
  selectedVoiceIndex,
  keyBindings,
  showLabels,
}) => {
  const [activeMask, setActiveMask] = useState(0);
  const pointerVoiceRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    return controller.subscribeTelemetry((t) => {
      setActiveMask(t.activeVoiceMask);
    });
  }, [controller]);

  const keys = Array.from({ length: 32 }, (_, voiceIndex) => {
    const midi = lowestMidiNote + voiceIndex;
    const pc = ((midi % 12) + 12) % 12;
    const bound = voiceIndex < keyBindings.voiceKeys.length ? keyBindings.voiceKeys[voiceIndex] : '';
    return {
      voiceIndex,
      midi,
      isBlack: BLACK_PITCH_CLASSES.has(pc),
      noteLabel: midiNoteToLabel(midi),
      keyLabel: bound ? formatKeyCap(bound) : null,
    };
  });

  const handleDown = (voiceIndex: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerVoiceRef.current.set(e.pointerId, voiceIndex);
    controller.noteOn(voiceIndex, true);
  };

  const handleUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const voice = pointerVoiceRef.current.get(e.pointerId);
    if (voice !== undefined) {
      pointerVoiceRef.current.delete(e.pointerId);
      controller.noteOff(voice, true);
    }
  };

  return (
    <div className="keyin-keyboard" role="group" aria-label="32-voice cue keyboard">
      {keys.map((k) => {
        const isSounding = (activeMask & (1 << k.voiceIndex)) !== 0;
        const isSelected = k.voiceIndex === selectedVoiceIndex;
        return (
          <button
            key={k.voiceIndex}
            type="button"
            className={`keyin-key ${k.isBlack ? 'black' : 'white'} ${isSounding ? 'sounding' : ''} ${
              isSelected ? 'selected' : ''
            }`}
            onPointerDown={(e) => handleDown(k.voiceIndex, e)}
            onPointerUp={handleUp}
            onPointerCancel={handleUp}
            title={`Voice ${k.voiceIndex + 1} · ${k.noteLabel} (MIDI ${k.midi})${
              k.keyLabel ? ` · Key ${k.keyLabel}` : ''
            }`}
          >
            <span className="keyin-key-num">{k.voiceIndex + 1}</span>
            {showLabels && k.keyLabel && (
              <span className="keyin-key-qwerty">{k.keyLabel}</span>
            )}
            {showLabels && <span className="keyin-key-note">{k.noteLabel}</span>}
          </button>
        );
      })}
    </div>
  );
};
