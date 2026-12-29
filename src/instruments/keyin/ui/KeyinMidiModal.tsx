import React, { useEffect, useState } from 'react';
import type { KeyinController } from '../keyin-controller';
import type { KeyinMidiManager, KeyinMidiState } from '../keyin-midi';
import {
  formatKeyCap,
  KEYIN_KEY_PRESETS,
  type KeyinCCMappings,
  type KeyinCCTargetId,
  type KeyinKeyBindings,
  type KeyinKeyPresetId,
} from '../types';

interface KeyinMidiModalProps {
  open: boolean;
  onClose: () => void;
  controller: KeyinController;
  lowestMidiNote: number;
  keyBindings: KeyinKeyBindings;
  ccMappings: KeyinCCMappings;
  midiManager: KeyinMidiManager;
  midiState: KeyinMidiState;
}

type KeyCaptureTarget =
  | { kind: 'voice'; index: number }
  | { kind: 'looperRec' }
  | { kind: 'looperPlay' };

const CC_TARGETS: { id: KeyinCCTargetId; label: string }[] = [
  { id: 'filterPos', label: 'One-Knob DJ Filter' },
  { id: 'reverbMix', label: 'Plate Reverb Mix' },
  { id: 'speed', label: 'Playback Speed' },
  { id: 'delayTimeMs', label: 'Delay Time' },
  { id: 'delayFeedback', label: 'Delay Feedback' },
  { id: 'masterGainDb', label: 'Master Gain' },
];

const PRESET_IDS: KeyinKeyPresetId[] = ['colemak', 'qwerty', 'piano'];

export const KeyinMidiModal: React.FC<KeyinMidiModalProps> = ({
  open,
  onClose,
  controller,
  lowestMidiNote,
  keyBindings,
  ccMappings,
  midiManager,
  midiState,
}) => {
  const [tab, setTab] = useState<'keys' | 'midi'>('keys');
  const [captureTarget, setCaptureTarget] = useState<KeyCaptureTarget | null>(null);
  const [learningTarget, setLearningTarget] = useState<KeyinCCTargetId | null>(null);

  useEffect(() => {
    if (!open) {
      setCaptureTarget(null);
      if (learningTarget) {
        midiManager.cancelCCLearn();
        setLearningTarget(null);
      }
    }
  }, [open, learningTarget, midiManager]);

  // Capture a single keypress when rebinding a voice or looper shortcut
  useEffect(() => {
    if (!open || !captureTarget) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setCaptureTarget(null);
        return;
      }

      const nextKey = e.key === 'Backspace' ? '' : e.key === ' ' ? ' ' : e.key.toLowerCase();
      if (nextKey.length > 1 && nextKey !== '') {
        // Ignore modifier-only keys like Shift, Control, Meta, Alt
        return;
      }

      if (captureTarget.kind === 'voice') {
        controller.setVoiceKey(captureTarget.index, nextKey);
      } else if (captureTarget.kind === 'looperRec') {
        controller.setLooperRecKey(nextKey);
      } else if (captureTarget.kind === 'looperPlay') {
        controller.setLooperPlayKey(nextKey);
      }
      setCaptureTarget(null);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, captureTarget, controller]);

  if (!open) return null;

  const handleToggleLearn = (target: KeyinCCTargetId) => {
    if (learningTarget === target) {
      midiManager.cancelCCLearn();
      setLearningTarget(null);
      return;
    }
    setLearningTarget(target);
    midiManager.startCCLearn(({ channel, cc }) => {
      controller.setCCBinding(target, { channel, cc });
      setLearningTarget(null);
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>MIDI &amp; Keys</h2>
          <div className="modal-header-actions">
            <div className="modal-tabs">
              <button
                type="button"
                className={`btn-toggle ${tab === 'keys' ? 'active' : ''}`}
                onClick={() => setTab('keys')}
              >
                Keys
              </button>
              <button
                type="button"
                className={`btn-toggle ${tab === 'midi' ? 'active' : ''}`}
                onClick={() => setTab('midi')}
              >
                MIDI
              </button>
            </div>
            <button type="button" className="btn-link" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {tab === 'keys' ? (
          <>
            <div className="midi-section">
              <h3>Presets</h3>
              <div className="inline-toggles">
                {PRESET_IDS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn-toggle ${keyBindings.preset === id ? 'active' : ''}`}
                    onClick={() => {
                      setCaptureTarget(null);
                      controller.applyKeyPreset(id);
                    }}
                  >
                    {KEYIN_KEY_PRESETS[id].label}
                    {id === 'colemak' ? ' (default)' : ''}
                  </button>
                ))}
              </div>
            </div>

            <div className="midi-section">
              <div className="modal-subheader">
                <h3>Key Bindings</h3>
                <span className="status-note">Click to bind · Backspace clears · Esc cancels</span>
              </div>

              <div className="map-scroll">
                <div className="map-list">
                  {keyBindings.voiceKeys.map((k, idx) => {
                    const capturing =
                      captureTarget?.kind === 'voice' && captureTarget.index === idx;
                    return (
                      <div key={idx} className="map-row map-row-note">
                        <span className="map-label">Voice {idx + 1}</span>
                        <span className="status-note">MIDI {lowestMidiNote + idx}</span>
                        <button
                          type="button"
                          className={`btn-toggle map-key-btn ${capturing ? 'active' : ''}`}
                          onClick={() =>
                            setCaptureTarget(capturing ? null : { kind: 'voice', index: idx })
                          }
                        >
                          {capturing ? 'Press key…' : formatKeyCap(k)}
                        </button>
                      </div>
                    );
                  })}

                  <div className="map-row map-row-note">
                    <span className="map-label">Looper Record</span>
                    <span className="status-note">Toggle</span>
                    <button
                      type="button"
                      className={`btn-toggle map-key-btn ${
                        captureTarget?.kind === 'looperRec' ? 'active' : ''
                      }`}
                      onClick={() =>
                        setCaptureTarget(
                          captureTarget?.kind === 'looperRec' ? null : { kind: 'looperRec' }
                        )
                      }
                    >
                      {captureTarget?.kind === 'looperRec'
                        ? 'Press key…'
                        : formatKeyCap(keyBindings.looperRecKey)}
                    </button>
                  </div>

                  <div className="map-row map-row-note">
                    <span className="map-label">Looper Play / Stop</span>
                    <span className="status-note">Toggle</span>
                    <button
                      type="button"
                      className={`btn-toggle map-key-btn ${
                        captureTarget?.kind === 'looperPlay' ? 'active' : ''
                      }`}
                      onClick={() =>
                        setCaptureTarget(
                          captureTarget?.kind === 'looperPlay' ? null : { kind: 'looperPlay' }
                        )
                      }
                    >
                      {captureTarget?.kind === 'looperPlay'
                        ? 'Press key…'
                        : formatKeyCap(keyBindings.looperPlayKey)}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="midi-section">
              <h3>Web MIDI Devices</h3>
              {!midiState.supported ? (
                <p className="midi-warn">
                  Web MIDI API is not available in this browser (e.g. Safari/iOS). You can still
                  play all 32 voices with the on-screen keyboard or your configured keyboard keys.
                </p>
              ) : (
                <>
                  <div className="inline-actions" style={{ marginBottom: '0.75rem' }}>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void midiManager.connect()}
                    >
                      {midiState.connected ? 'Refresh MIDI' : 'Connect MIDI'}
                    </button>
                    {midiState.error && <span className="midi-err">{midiState.error}</span>}
                  </div>

                  {midiState.inputs.length === 0 ? (
                    <p className="muted">
                      {midiState.connected
                        ? 'No MIDI input devices detected.'
                        : 'Click Connect MIDI to enable hardware keyboards & controllers.'}
                    </p>
                  ) : (
                    <div className="midi-device-list">
                      {midiState.inputs.map((dev) => (
                        <label key={dev.id} className="midi-device-row">
                          <input
                            type="checkbox"
                            checked={dev.enabled}
                            onChange={() => midiManager.toggleInput(dev.id)}
                          />
                          <span>{dev.name}</span>
                          <span className="state-pill">{dev.state}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="midi-section">
              <h3>32-Voice MIDI Note Window</h3>
              <label className="slider-field">
                <span>
                  Lowest MIDI Note (maps {lowestMidiNote}–{lowestMidiNote + 31} → Voices 1–32)
                </span>
                <output>{lowestMidiNote}</output>
                <input
                  type="range"
                  min={0}
                  max={96}
                  step={1}
                  value={lowestMidiNote}
                  onChange={(e) => controller.setLowestMidiNote(Number(e.target.value))}
                />
              </label>
            </div>

            <div className="midi-section">
              <div className="modal-subheader">
                <h3>FX MIDI CC Map</h3>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => controller.resetCCMappings()}
                >
                  Reset CCs
                </button>
              </div>
              <div className="map-list">
                <div className="map-row map-row-cc map-head">
                  <span>Parameter</span>
                  <span>Ch</span>
                  <span>CC</span>
                  <span>Learn</span>
                </div>
                {CC_TARGETS.map(({ id, label }) => {
                  const b = ccMappings[id];
                  const isLearning = learningTarget === id;
                  return (
                    <div key={id} className="map-row map-row-cc">
                      <span className="map-label">{label}</span>
                      <select
                        className="map-select"
                        value={b.channel}
                        onChange={(e) =>
                          controller.setCCBinding(id, {
                            channel: Number(e.target.value),
                            cc: b.cc,
                          })
                        }
                      >
                        <option value={0}>Omni</option>
                        {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                          <option key={ch} value={ch}>
                            {ch}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        className="map-num"
                        min={0}
                        max={127}
                        value={b.cc}
                        onChange={(e) =>
                          controller.setCCBinding(id, {
                            channel: b.channel,
                            cc: Number(e.target.value),
                          })
                        }
                      />
                      <button
                        type="button"
                        className={`btn-toggle ${isLearning ? 'active' : ''}`}
                        disabled={!midiState.supported}
                        onClick={() => handleToggleLearn(id)}
                      >
                        {isLearning ? 'Move CC…' : 'Learn'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {midiState.log.length > 0 && (
              <div className="midi-section">
                <div className="modal-subheader">
                  <h3>Recent MIDI Input</h3>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => midiManager.clearLog()}
                  >
                    Clear
                  </button>
                </div>
                <div className="midi-log">
                  {midiState.log.map((entry) => (
                    <div key={entry.id} className="midi-log-line">
                      <span>{entry.time}</span>
                      <span>{entry.device}</span>
                      <span>{entry.summary}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
