import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SlodanceController, type ControllerSnapshot } from '../audio/controller';
import { AudioCaptureManager, type CaptureSource } from '../audio/capture';
import { MidiManager, type MidiManagerState } from '../audio/midi';
import {
  scopeToFreezeSpread,
  scopeToSpread,
  spreadToScope,
} from '../audio/scales';
import { WaveformView } from '../ui/WaveformView';
import { PadGrid } from '../ui/PadGrid';
import { ControlDeck } from '../ui/ControlDeck';
import { SourceBar } from '../ui/SourceBar';
import { MidiModal } from '../ui/MidiModal';

export const SlicinPage: React.FC = () => {
  const controller = useMemo(() => new SlodanceController(), []);
  const captureManager = useMemo(() => new AudioCaptureManager(), []);
  const midiManager = useMemo(() => new MidiManager(controller), [controller]);

  const [snap, setSnap] = useState<ControllerSnapshot>(() => controller.getSnapshot());
  const [midiState, setMidiState] = useState<MidiManagerState>(() => midiManager.getState());
  const [midiOpen, setMidiOpen] = useState(false);
  const [showPadLabels, setShowPadLabels] = useState(false);
  const [captureSource, setCaptureSource] = useState<CaptureSource | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showStatus = (msg: string, durationMs = 3500) => {
    setStatusMessage(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMessage(null), durationMs);
  };

  useEffect(() => controller.subscribe(setSnap), [controller]);
  useEffect(() => midiManager.subscribe(setMidiState), [midiManager]);

  useEffect(() => {
    void controller.engine.restoreSavedSample();
  }, [controller]);

  // Cleanly tear down audio, looper, capture, and MIDI on route switch / unmount
  useEffect(() => {
    return () => {
      if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
      controller.looper.stopPlayback();
      midiManager.dispose();
      void captureManager.stopCapture();
      controller.engine.dispose();
    };
  }, [controller, midiManager, captureManager]);

  // Configurable QWERTY keyboard mirror (paused while MIDI/Key modal is open)
  useEffect(() => {
    if (midiOpen) return;

    const keyToPad: Record<string, number> = {};
    for (let pad = 1; pad <= 9; pad++) {
      const k = snap.mappings.padKeys[pad];
      if (k) keyToPad[k.toLowerCase()] = pad;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const isTextInput =
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' &&
            !['range', 'checkbox', 'radio', 'button', 'file'].includes(
              (target as HTMLInputElement).type
            ));
        if (isTextInput) return;
      }

      const key = e.key.toLowerCase();
      const pad = keyToPad[key];
      if (pad !== undefined) {
        e.preventDefault();
        controller.triggerPad(pad);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller, snap.mappings.padKeys, midiOpen]);

  // Clear sticky pointer focus from sliders and buttons after drag/click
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
      const info = await controller.engine.loadFromFile(file);
      showStatus(`Loaded ${info.name} (${(info.durationMs / 1000).toFixed(2)}s)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to decode audio/video file.';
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
          const info = await controller.engine.loadFromArrayBuffer(ab, label);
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
          ? 'Recording microphone — click Stop mic to load into soundblocks'
          : 'Capturing browser tab audio — click Stop tab to load into soundblocks',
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

  return (
    <div
      className="slodance-app"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <main className="page">
        <SourceBar
          sample={snap.sample}
          isResampling={snap.isResampling}
          captureSource={captureSource}
          looper={snap.looper}
          midiConnectedCount={midiState.inputs.filter((d) => d.enabled && d.state === 'connected').length}
          statusMessage={statusMessage}
          onLoadFile={(file) => void handleLoadFile(file)}
          onNormalize={() => {
            const res = controller.engine.normalizeCurrentBuffer();
            if (res.applied) {
              const sign = res.gainDb >= 0 ? '+' : '';
              showStatus(`Normalized (${sign}${res.gainDb.toFixed(1)} dB)`);
            }
          }}
          onToggleResample={() => controller.toggleResample()}
          onToggleCapture={(src) => void handleToggleCapture(src)}
          onTogglePhraseRec={() => {
            void controller.startAudio();
            controller.looper.toggleRecord();
          }}
          onStopPhrase={() => controller.looper.stopPlayback()}
          onResetParams={() => {
            controller.resetParams();
            showStatus('Reset parameters');
          }}
          onOpenMidi={() => setMidiOpen(true)}
          fileInputRef={fileInputRef}
        />

        <section className="monitor">
          <WaveformView
            controller={controller}
            sample={snap.sample}
            params={snap.params}
            cueAB={snap.cueAB}
            isDraggingFile={isDraggingFile}
            onRequestLoadFile={() => fileInputRef.current?.click()}
          />

          <div className="wave-controls">
            <label className="slider-field">
              <span>Cue</span>
              <output>{Math.round((snap.params.cueOffset / 127) * 100)}%</output>
              <input
                type="range"
                min={0}
                max={127}
                step={0.1}
                value={snap.params.cueOffset}
                onChange={(e) => controller.setCueOffset(Number(e.target.value))}
              />
            </label>

            <label className="slider-field">
              <span>{snap.params.grainFreeze ? 'Freeze blur' : 'Spread'}</span>
              <output>
                {snap.params.grainFreeze
                  ? `${Math.round(scopeToFreezeSpread(snap.params.sampleScope))}%`
                  : `${Math.round(scopeToSpread(snap.params.sampleScope))}%`}
              </output>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={
                  snap.params.grainFreeze
                    ? scopeToFreezeSpread(snap.params.sampleScope)
                    : scopeToSpread(snap.params.sampleScope)
                }
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (snap.params.grainFreeze) {
                    controller.setFreezeSpread(v);
                  } else {
                    controller.setSampleScope(spreadToScope(v));
                  }
                }}
              />
            </label>

            <div className="slider-field">
              <span>Steps</span>
              <span className="step-controls">
                <button type="button" className="mini-btn" onClick={() => controller.stepSteps(-1)}>
                  −
                </button>
                <output>{snap.params.steps}</output>
                <button type="button" className="mini-btn" onClick={() => controller.stepSteps(1)}>
                  +
                </button>
              </span>
              <input
                type="range"
                min={1}
                max={32}
                step={1}
                value={snap.params.steps}
                onChange={(e) => controller.setSteps(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="pad-toolbar">
            <button
              type="button"
              className={`btn-help ${showPadLabels ? 'active' : ''}`}
              aria-pressed={showPadLabels}
              aria-label="Toggle pad labels"
              title={showPadLabels ? 'Hide pad labels' : 'Show pad labels'}
              onClick={() => setShowPadLabels((v) => !v)}
            >
              ?
            </button>
          </div>

          <PadGrid
            controller={controller}
            params={snap.params}
            mappings={snap.mappings}
            cueAB={snap.cueAB}
            pitchAB={snap.pitchAB}
            lastTriggeredPad={snap.lastTriggeredPad}
            lastPadTimestamp={snap.lastPadTimestamp}
            showLabels={showPadLabels}
          />

          {showPadLabels && (
            <small className="monitor-help">
              Double-tap 4 or 7 (&lt;200 ms) to randomize A/B · Drag waveform to scrub
            </small>
          )}
        </section>

        <ControlDeck controller={controller} params={snap.params} />
      </main>

      <MidiModal
        open={midiOpen}
        onClose={() => setMidiOpen(false)}
        controller={controller}
        mappings={snap.mappings}
        midiManager={midiManager}
        midiState={midiState}
      />
    </div>
  );
};

export default SlicinPage;
