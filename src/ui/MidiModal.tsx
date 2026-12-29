import React, { useEffect, useState } from 'react';
import type { SlodanceController } from '../audio/controller';
import type { MidiManager, MidiManagerState } from '../audio/midi';
import {
  MIDI_CC_LABELS,
  MIDI_NOTE_LABELS,
  type MappingsConfig,
  type MidiCCTargetId,
  type MidiNoteTargetId,
} from '../audio/mappings';
import { PAD_META } from './PadGrid';

interface MidiModalProps {
  open: boolean;
  onClose: () => void;
  controller: SlodanceController;
  mappings: MappingsConfig;
  midiManager: MidiManager;
  midiState: MidiManagerState;
}

type ModalTab = 'pads' | 'cc' | 'devices';
type LearnState =
  | null
  | { kind: 'padKey'; pad: number }
  | { kind: 'padNote'; pad: number }
  | { kind: 'cc'; target: MidiCCTargetId }
  | { kind: 'controlNote'; target: MidiNoteTargetId };

const CC_ORDER: MidiCCTargetId[] = [
  'tempo',
  'sampleScope',
  'steps',
  'cueOffset',
  'diatonic',
  'speed',
  'chunkmin',
  'chunkmax',
  'reverb',
  'delaySubDiv',
  'delayManual',
  'delayFeedback',
  'filter',
  'expPedal',
  'masterGain',
  'masterGainCh1',
];

const NOTE_ORDER: MidiNoteTargetId[] = [
  'stepsDec',
  'stepsInc',
  'reverse',
  'delaySend',
  'delaySync',
  'expRouting',
  'resample',
];

export const MidiModal: React.FC<MidiModalProps> = ({
  open,
  onClose,
  controller,
  mappings,
  midiManager,
  midiState,
}) => {
  const [tab, setTab] = useState<ModalTab>('pads');
  const [learning, setLearning] = useState<LearnState>(null);

  // Cancel any active learn when modal closes
  useEffect(() => {
    if (!open) {
      setLearning(null);
      midiManager.cancelLearn();
    }
  }, [open, midiManager]);

  // Listen for keyboard press when learning a pad key
  useEffect(() => {
    if (!open || !learning || learning.kind !== 'padKey') return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setLearning(null);
        return;
      }
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
        return;
      }
      controller.setPadKey(learning.pad, e.key);
      setLearning(null);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, learning, controller]);

  if (!open) return null;

  const startMidiNoteLearn = (kind: 'padNote', pad: number) => {
    if (learning?.kind === kind && learning.pad === pad) {
      midiManager.cancelLearn();
      setLearning(null);
      return;
    }
    setLearning({ kind, pad });
    midiManager.startLearn((msg) => {
      if (msg.type === 'note') {
        controller.setPadMidiNote(pad, msg.number);
      }
      setLearning(null);
    });
  };

  const startControlNoteLearn = (target: MidiNoteTargetId) => {
    if (learning?.kind === 'controlNote' && learning.target === target) {
      midiManager.cancelLearn();
      setLearning(null);
      return;
    }
    setLearning({ kind: 'controlNote', target });
    midiManager.startLearn((msg) => {
      if (msg.type === 'note') {
        controller.setMidiControlNote(target, msg.number);
      }
      setLearning(null);
    });
  };

  const startCCLearn = (target: MidiCCTargetId) => {
    if (learning?.kind === 'cc' && learning.target === target) {
      midiManager.cancelLearn();
      setLearning(null);
      return;
    }
    setLearning({ kind: 'cc', target });
    midiManager.startLearn((msg) => {
      if (msg.type === 'cc') {
        const prev = mappings.midiCCs[target];
        controller.setMidiCCBinding(target, {
          cc: msg.number,
          channel: prev.channel !== null ? msg.channel : null,
        });
      }
      setLearning(null);
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>MIDI &amp; keys</h2>
          <div className="modal-header-actions">
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                midiManager.cancelLearn();
                setLearning(null);
                controller.resetMappings();
              }}
            >
              Reset defaults
            </button>
            <button type="button" className="btn-tool" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="modal-tabs" role="tablist">
          <button
            type="button"
            className={`btn-toggle ${tab === 'pads' ? 'active' : ''}`}
            onClick={() => setTab('pads')}
          >
            Pads (1–9)
          </button>
          <button
            type="button"
            className={`btn-toggle ${tab === 'cc' ? 'active' : ''}`}
            onClick={() => setTab('cc')}
          >
            CCs &amp; notes
          </button>
          <button
            type="button"
            className={`btn-toggle ${tab === 'devices' ? 'active' : ''}`}
            onClick={() => setTab('devices')}
          >
            Devices{midiState.inputs.length > 0 ? ` (${midiState.inputs.length})` : ''}
          </button>
        </div>

        {tab === 'pads' && (
          <div className="map-list">
            <div className="map-row map-head">
              <span>Pad</span>
              <span>Key</span>
              <span>MIDI note</span>
              <span />
            </div>
            {PAD_META.map((meta) => {
              const isKeyLearning = learning?.kind === 'padKey' && learning.pad === meta.pad;
              const isNoteLearning = learning?.kind === 'padNote' && learning.pad === meta.pad;
              const keyVal = mappings.padKeys[meta.pad] ?? '';
              const noteVal = mappings.padMidiNotes[meta.pad] ?? 60;

              return (
                <div key={meta.pad} className="map-row">
                  <span className="map-label">
                    {meta.pad} · {meta.title}
                  </span>
                  <button
                    type="button"
                    className={`btn-toggle map-key-btn ${isKeyLearning ? 'active' : ''}`}
                    onClick={() => {
                      midiManager.cancelLearn();
                      setLearning(isKeyLearning ? null : { kind: 'padKey', pad: meta.pad });
                    }}
                  >
                    {isKeyLearning ? 'Press key...' : keyVal === ' ' ? 'Space' : keyVal || '—'}
                  </button>
                  <input
                    type="number"
                    className="map-num"
                    min={0}
                    max={127}
                    value={noteVal}
                    onChange={(e) => controller.setPadMidiNote(meta.pad, Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className={`btn-toggle ${isNoteLearning ? 'active' : ''}`}
                    onClick={() => startMidiNoteLearn('padNote', meta.pad)}
                  >
                    {isNoteLearning ? 'Listening...' : 'Learn'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {tab === 'cc' && (
          <div className="map-scroll">
            <div className="midi-section">
              <h3>Control changes</h3>
              <div className="map-list">
                <div className="map-row map-row-cc map-head">
                  <span>Parameter</span>
                  <span>CC</span>
                  <span>Ch</span>
                  <span />
                </div>
                {CC_ORDER.map((id) => {
                  const binding = mappings.midiCCs[id];
                  const isLearning = learning?.kind === 'cc' && learning.target === id;
                  return (
                    <div key={id} className="map-row map-row-cc">
                      <span className="map-label">{MIDI_CC_LABELS[id]}</span>
                      <input
                        type="number"
                        className="map-num"
                        min={0}
                        max={127}
                        value={binding.cc}
                        onChange={(e) =>
                          controller.setMidiCCBinding(id, {
                            ...binding,
                            cc: Number(e.target.value),
                          })
                        }
                      />
                      <select
                        className="map-select"
                        value={binding.channel ?? ''}
                        onChange={(e) =>
                          controller.setMidiCCBinding(id, {
                            ...binding,
                            channel: e.target.value === '' ? null : Number(e.target.value),
                          })
                        }
                      >
                        <option value="">Any</option>
                        {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                          <option key={ch} value={ch}>
                            {ch}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className={`btn-toggle ${isLearning ? 'active' : ''}`}
                        onClick={() => startCCLearn(id)}
                      >
                        {isLearning ? 'Listening...' : 'Learn'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="midi-section">
              <h3>Control notes</h3>
              <div className="map-list">
                {NOTE_ORDER.map((id) => {
                  const noteVal = mappings.midiControlNotes[id];
                  const isLearning = learning?.kind === 'controlNote' && learning.target === id;
                  return (
                    <div key={id} className="map-row map-row-note">
                      <span className="map-label">{MIDI_NOTE_LABELS[id]}</span>
                      <input
                        type="number"
                        className="map-num"
                        min={0}
                        max={127}
                        value={noteVal}
                        onChange={(e) => controller.setMidiControlNote(id, Number(e.target.value))}
                      />
                      <button
                        type="button"
                        className={`btn-toggle ${isLearning ? 'active' : ''}`}
                        onClick={() => startControlNoteLearn(id)}
                      >
                        {isLearning ? 'Listening...' : 'Learn'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {tab === 'devices' && (
          <>
            {!midiState.supported ? (
              <p className="midi-warn">
                Web MIDI API is unavailable in this browser (e.g. iOS Safari). Use desktop Chrome/Edge or Android Chrome for hardware MIDI input.
              </p>
            ) : (
              <div className="midi-connect-row">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void midiManager.connect()}
                >
                  {midiState.connected ? 'Refresh devices' : 'Connect Web MIDI'}
                </button>
                {midiState.error && <span className="midi-err">{midiState.error}</span>}
              </div>
            )}

            <div className="midi-section">
              <h3>Inputs</h3>
              {midiState.inputs.length === 0 ? (
                <p className="muted">No MIDI inputs detected.</p>
              ) : (
                <div className="midi-device-list">
                  {midiState.inputs.map((dev) => (
                    <label key={dev.id} className="midi-device-row">
                      <input
                        type="checkbox"
                        checked={dev.enabled}
                        onChange={() => midiManager.toggleInput(dev.id)}
                      />
                      <span>
                        {dev.name} {dev.manufacturer ? `(${dev.manufacturer})` : ''}
                      </span>
                      <span className="state-pill">{dev.state}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="midi-section">
              <div className="modal-subheader">
                <h3>Monitor</h3>
                <button type="button" className="mini-btn" onClick={() => midiManager.clearLog()}>
                  Clear
                </button>
              </div>
              <div className="midi-log">
                {midiState.log.length === 0 ? (
                  <div className="muted">Waiting for MIDI messages...</div>
                ) : (
                  midiState.log.map((entry) => (
                    <div key={entry.id} className="midi-log-line">
                      <span>{entry.time}</span>
                      <span>{entry.device}</span>
                      <span>{entry.summary}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
