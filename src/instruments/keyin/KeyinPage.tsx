import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioCaptureManager, type CaptureSource } from '../../audio/capture';
import { scopeToSpread, spreadToScope } from '../../audio/scales';
import { navigateTo } from '../../router';
import { KeyinController, type KeyinSnapshot } from './keyin-controller';
import { KeyinMidiManager, type KeyinMidiState } from './keyin-midi';
import { formatKeyCap, KEYIN_KEY_PRESETS, type KeyinKeyPresetId } from './types';
import { KeyinWaveform } from './ui/KeyinWaveform';
import { KeyinKeyboard } from './ui/KeyinKeyboard';
import { KeyinControlDeck } from './ui/KeyinControlDeck';
import { KeyinMidiModal } from './ui/KeyinMidiModal';

export const KeyinPage: React.FC = () => {
  const controller = useMemo(() => new KeyinController(), []);
  const captureManager = useMemo(() => new AudioCaptureManager(), []);
  const midiManager = useMemo(() => new KeyinMidiManager(controller), [controller]);

  const [snap, setSnap] = useState<KeyinSnapshot>(() => controller.getSnapshot());
  const [midiState, setMidiState] = useState<KeyinMidiState>(() => midiManager.getState());
  const [midiOpen, setMidiOpen] = useState(false);
  const [showKeyLabels, setShowKeyLabels] = useState(true);
  const [captureSource, setCaptureSource] = useState<CaptureSource | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const keyBindingsRef = useRef(snap.keyBindings);
  keyBindingsRef.current = snap.keyBindings;

  const showStatus = (msg: string, durationMs = 3500) => {
    setStatusMessage(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMessage(null), durationMs);
  };

  useEffect(() => controller.subscribe(setSnap), [controller]);
  useEffect(() => midiManager.subscribe(setMidiState), [midiManager]);

  useEffect(() => {
    void controller.restoreSavedSample();
  }, [controller]);

  // Clean unmount: stop looper, capture, release all voices, close worklet/context, detach MIDI
  useEffect(() => {
    return () => {
      if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
      void captureManager.stopCapture();
      midiManager.dispose();
      controller.dispose();
    };
  }, [controller, midiManager, captureManager]);

  // Configurable keyboard performance layer (Voices 1-13 + Looper Rec/Play)
  useEffect(() => {
    if (midiOpen) return;

    const heldKeyToVoice = new Map<string, number>();

    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      return (
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable ||
        (el.tagName === 'INPUT' &&
          !['range', 'checkbox', 'radio', 'button', 'file'].includes(
            (el as HTMLInputElement).type
          ))
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const lookup = e.key === ' ' ? ' ' : e.key.toLowerCase();
      const bindings = keyBindingsRef.current;

      // Ignore OS key repeat so held keys never retrigger
      if (e.repeat) {
        if (heldKeyToVoice.has(lookup)) e.preventDefault();
        return;
      }

      // MIDI Looper shortcuts
      if (bindings.looperRecKey && lookup === bindings.looperRecKey) {
        e.preventDefault();
        void controller.startAudio();
        controller.looper.toggleRecord();
        return;
      }
      if (bindings.looperPlayKey && lookup === bindings.looperPlayKey) {
        e.preventDefault();
        void controller.startAudio();
        controller.looper.togglePlayback();
        return;
      }

      // Voices 1..13
      const voiceIdx = bindings.voiceKeys.indexOf(lookup);
      if (voiceIdx !== -1) {
        e.preventDefault();
        if (!heldKeyToVoice.has(lookup)) {
          heldKeyToVoice.set(lookup, voiceIdx);
          controller.noteOn(voiceIdx, true);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const lookup = e.key === ' ' ? ' ' : e.key.toLowerCase();
      const voiceIdx = heldKeyToVoice.get(lookup);
      if (voiceIdx !== undefined) {
        heldKeyToVoice.delete(lookup);
        controller.noteOff(voiceIdx, true);
      }
    };

    const onBlur = () => {
      if (heldKeyToVoice.size > 0) {
        for (const v of heldKeyToVoice.values()) {
          controller.noteOff(v, true);
        }
        heldKeyToVoice.clear();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (heldKeyToVoice.size > 0) {
        for (const v of heldKeyToVoice.values()) {
          controller.noteOff(v, false);
        }
        heldKeyToVoice.clear();
      }
    };
  }, [controller, midiOpen]);

  // Clear sticky pointer focus from sliders and buttons
  useEffect(() => {
    const onPointerUp = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return;
      if (
        el.tagName === 'BUTTON' ||
        (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range')
      ) {
        el.blur();
      }
    };
    window.addEventListener('pointerup', onPointerUp);
    return () => window.removeEventListener('pointerup', onPointerUp);
  }, []);

  const handleLoadFile = async (file: File) => {
    try {
      showStatus(`Decoding ${file.name}...`, 10000);
      const info = await controller.loadFile(file);
      showStatus(`Loaded ${info.name} (${(info.durationMs / 1000).toFixed(2)}s)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to decode audio file.';
      showStatus(`Load failed: ${msg}`, 5000);
    }
  };

  const handleToggleCapture = async (source: CaptureSource) => {
    try {
      await controller.startAudio();
      if (captureSource === source) {
        await captureManager.stopCapture();
        setCaptureSource(null);
        return;
      }
      if (captureSource !== null) {
        await captureManager.stopCapture();
      }
      await captureManager.startCapture(source, async (ab, label) => {
        setCaptureSource(null);
        try {
          const info = await controller.loadFromArrayBuffer(ab, label);
          showStatus(`Captured ${info.name} (${(info.durationMs / 1000).toFixed(2)}s)`);
        } catch (err) {
          showStatus(
            `Capture decode failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
            5000
          );
        }
      });
      setCaptureSource(source);
      showStatus(
        source === 'mic'
          ? 'Recording microphone — click Stop mic to load into keyin'
          : 'Capturing browser tab audio — click Stop tab to load into keyin',
        8000
      );
    } catch (err) {
      setCaptureSource(null);
      showStatus(err instanceof Error ? err.message : 'Capture failed', 5000);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDraggingFile(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleLoadFile(file);
    }
  };

  const fileDurMs = snap.sample?.durationMs ?? 0;
  const midiConnectedCount = midiState.inputs.filter(
    (d) => d.enabled && d.state === 'connected'
  ).length;

  return (
    <div
      className="slodance-app"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <main className="page">
        <header className="masthead">
          <nav className="masthead-nav" aria-label="Instruments">
            <a
              href="#/"
              className="masthead-nav-link"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('slicin');
              }}
            >
              slicin
            </a>
            <span className="masthead-nav-sep" aria-hidden="true">/</span>
            <a
              href="#/keyin"
              className="masthead-nav-link active"
              aria-current="page"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('keyin');
              }}
            >
              keyin
            </a>
            <span className="masthead-nav-sep" aria-hidden="true">/</span>
            <a
              href="#/about"
              className="masthead-nav-link"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('about');
              }}
            >
              about
            </a>
          </nav>
        </header>

        <details className="source-section" open>
          <summary>Source</summary>

          <div className="source-toolbar">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,video/*,.wav,.aif,.aiff,.mp3,.ogg,.flac,.m4a,.mp4,.mov,.webm"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleLoadFile(f);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              className="btn-tool"
              onClick={() => fileInputRef.current?.click()}
            >
              Load
            </button>

            <button
              type="button"
              className="btn-tool"
              disabled={!snap.sample}
              onClick={() => {
                const res = controller.normalizeCurrentBuffer();
                if (res.applied) {
                  const sign = res.gainDb >= 0 ? '+' : '';
                  showStatus(`Normalized (${sign}${res.gainDb.toFixed(1)} dB)`);
                }
              }}
              title="Peak-normalize buffer to −1 dBFS"
            >
              Normalize
            </button>

            <button
              type="button"
              className={`btn-tool ${snap.isResampling ? 'active' : ''}`}
              aria-pressed={snap.isResampling}
              onClick={() => controller.toggleResample()}
              title="Record master bus directly back into buffer"
            >
              {snap.isResampling ? 'Stop resample' : 'Resample'}
            </button>

            <button
              type="button"
              className={`btn-tool ${captureSource === 'mic' ? 'active' : ''}`}
              aria-pressed={captureSource === 'mic'}
              onClick={() => void handleToggleCapture('mic')}
            >
              {captureSource === 'mic' ? 'Stop mic' : 'Mic'}
            </button>

            <button
              type="button"
              className={`btn-tool ${captureSource === 'tab' ? 'active' : ''}`}
              aria-pressed={captureSource === 'tab'}
              onClick={() => void handleToggleCapture('tab')}
              title="Capture audio from a desktop browser tab"
            >
              {captureSource === 'tab' ? 'Stop tab' : 'Tab'}
            </button>

            <button
              type="button"
              className={`btn-tool ${snap.looper.isRecording ? 'active' : ''}`}
              aria-pressed={snap.looper.isRecording}
              onClick={() => {
                void controller.startAudio();
                controller.looper.toggleRecord();
              }}
              title="Record MIDI/QWERTY loop (shortcut: \)"
            >
              {snap.looper.isRecording ? `Stop (${snap.looper.eventCount})` : 'Rec'}
            </button>

            <button
              type="button"
              className={`btn-tool ${snap.looper.isPlaying ? 'active' : ''}`}
              aria-pressed={snap.looper.isPlaying}
              disabled={snap.looper.eventCount === 0 && !snap.looper.isPlaying}
              onClick={() => {
                void controller.startAudio();
                controller.looper.togglePlayback();
              }}
              title="Play/Stop MIDI loop (shortcut: ])"
            >
              {snap.looper.isPlaying ? 'Stop loop' : 'Loop'}
            </button>

            <button
              type="button"
              className="btn-tool"
              onClick={() => {
                controller.looper.stopPlayback();
                controller.releaseAll();
              }}
              title="Silence all sounding voices"
            >
              Panic
            </button>

            <button
              type="button"
              className="btn-tool"
              onClick={() => {
                controller.resetParams();
                showStatus('Reset parameters to defaults');
              }}
              title="Reset all parameters to defaults"
            >
              Reset
            </button>

            <button type="button" className="btn-tool" onClick={() => setMidiOpen(true)}>
              MIDI / keys{midiConnectedCount > 0 ? ` (${midiConnectedCount})` : ''}
            </button>
          </div>

          <div className="source-meta">
            <span className="sample-readout">
              {snap.sample
                ? `${snap.sample.name} · ${(snap.sample.durationMs / 1000).toFixed(2)}s`
                : 'Empty'}
            </span>
            {statusMessage && <small className="status-note">· {statusMessage}</small>}
          </div>
        </details>

        <section className="monitor">
          <div className="monitor-bar">
            <div className="inline-toggles">
              <button
                type="button"
                className={`btn-toggle ${snap.params.cueMode === 'chronological' ? 'active' : ''}`}
                onClick={() => controller.setCueMode('chronological')}
              >
                Chronological
              </button>
              <button
                type="button"
                className={`btn-toggle ${snap.params.cueMode === 'random' ? 'active' : ''}`}
                onClick={() => controller.randomizeCues()}
                title="Scatter all 32 cues uniformly at random across the track"
              >
                Random Reset
              </button>
            </div>
          </div>

          <KeyinWaveform
            controller={controller}
            sample={snap.sample}
            cuesMs={snap.cuesMs}
            selectedVoiceIndex={snap.selectedVoiceIndex}
            selectionStartMs={snap.selectionStartMs}
            isDraggingFile={isDraggingFile}
            onRequestLoadFile={() => fileInputRef.current?.click()}
          />

          <div className="wave-controls">
            <label className="slider-field">
              <span>Cue Offset</span>
              <output>
                {fileDurMs > 0 ? `${Math.round((snap.params.cueOffsetMs / fileDurMs) * 100)}%` : '0%'}
              </output>
              <input
                type="range"
                min={0}
                max={100}
                step={0.1}
                disabled={fileDurMs <= 0}
                value={fileDurMs > 0 ? (snap.params.cueOffsetMs / fileDurMs) * 100 : 0}
                onChange={(e) => controller.setCueOffsetMs((Number(e.target.value) / 100) * fileDurMs)}
              />
            </label>

            <label className="slider-field">
              <span>Spread</span>
              <output>{Math.round(scopeToSpread(snap.params.scope))}%</output>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={scopeToSpread(snap.params.scope)}
                onChange={(e) => controller.setScope(spreadToScope(Number(e.target.value)))}
              />
            </label>

            <div className="slider-field">
              <span>Manual Assign</span>
              <span className="step-controls">
                <span className="status-note">V{snap.selectedVoiceIndex + 1}</span>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => controller.setSelectedVoiceIndex(snap.selectedVoiceIndex - 1)}
                >
                  −
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => controller.setSelectedVoiceIndex(snap.selectedVoiceIndex + 1)}
                >
                  +
                </button>
              </span>
              <button
                type="button"
                className="btn-toggle"
                style={{ gridColumn: '1 / -1', width: '100%' }}
                disabled={fileDurMs <= 0}
                onClick={() => {
                  controller.assignSelectionToSelectedVoice();
                  showStatus(
                    `Pinned Voice ${snap.selectedVoiceIndex + 1} to ${(
                      snap.selectionStartMs / 1000
                    ).toFixed(2)}s`
                  );
                }}
              >
                Assign {(snap.selectionStartMs / 1000).toFixed(2)}s → Voice{' '}
                {snap.selectedVoiceIndex + 1}
              </button>
            </div>
          </div>

          <div className="pad-toolbar">
            <button
              type="button"
              className="btn-toggle"
              style={{ marginRight: 'auto' }}
              onClick={() => {
                const order: KeyinKeyPresetId[] = ['colemak', 'qwerty', 'piano'];
                const curIdx =
                  snap.keyBindings.preset === 'custom'
                    ? -1
                    : order.indexOf(snap.keyBindings.preset);
                const nextPreset = order[(curIdx + 1) % order.length];
                controller.applyKeyPreset(nextPreset);
              }}
              title="Cycle key presets (Colemak, QWERTY, Piano) · Open MIDI / keys for custom bindings"
            >
              Keys:{' '}
              {snap.keyBindings.preset === 'custom'
                ? 'Custom'
                : KEYIN_KEY_PRESETS[snap.keyBindings.preset].label}
            </button>
            <button
              type="button"
              className={`btn-help ${showKeyLabels ? 'active' : ''}`}
              aria-pressed={showKeyLabels}
              aria-label="Toggle keyboard labels"
              title={showKeyLabels ? 'Hide key labels' : 'Show key labels'}
              onClick={() => setShowKeyLabels((v) => !v)}
            >
              ?
            </button>
          </div>

          <KeyinKeyboard
            controller={controller}
            lowestMidiNote={snap.params.lowestMidiNote}
            selectedVoiceIndex={snap.selectedVoiceIndex}
            keyBindings={snap.keyBindings}
            showLabels={showKeyLabels}
          />

          {showKeyLabels && (
            <small className="monitor-help">
              Voices 1–13: {snap.keyBindings.voiceKeys.map(formatKeyCap).join(' ')} · Looper:{' '}
              {formatKeyCap(snap.keyBindings.looperRecKey)} Rec ·{' '}
              {formatKeyCap(snap.keyBindings.looperPlayKey)} Loop · Click waveform to move Voice 1
              or pin with Assign
            </small>
          )}
        </section>

        <KeyinControlDeck
          controller={controller}
          params={snap.params}
          lastDiatonicSemitones={snap.lastDiatonicSemitones}
        />
      </main>

      <KeyinMidiModal
        open={midiOpen}
        onClose={() => setMidiOpen(false)}
        controller={controller}
        lowestMidiNote={snap.params.lowestMidiNote}
        keyBindings={snap.keyBindings}
        ccMappings={snap.ccMappings}
        midiManager={midiManager}
        midiState={midiState}
      />
    </div>
  );
};

export default KeyinPage;
