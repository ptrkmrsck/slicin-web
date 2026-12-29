import React from 'react';
import type { LoadedSampleInfo } from '../audio/engine';
import type { CaptureSource } from '../audio/capture';
import type { PhraseLooperState } from '../audio/phrase-looper';
import { navigateTo } from '../router';

interface SourceBarProps {
  sample: LoadedSampleInfo | null;
  isResampling: boolean;
  captureSource: CaptureSource | null;
  looper: PhraseLooperState;
  midiConnectedCount: number;
  statusMessage: string | null;
  onLoadFile: (file: File) => void;
  onNormalize: () => void;
  onToggleResample: () => void;
  onToggleCapture: (source: CaptureSource) => void;
  onTogglePhraseRec: () => void;
  onStopPhrase: () => void;
  onResetParams: () => void;
  onOpenMidi: () => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
}

export const SourceBar: React.FC<SourceBarProps> = ({
  sample,
  isResampling,
  captureSource,
  looper,
  midiConnectedCount,
  statusMessage,
  onLoadFile,
  onNormalize,
  onToggleResample,
  onToggleCapture,
  onTogglePhraseRec,
  onStopPhrase,
  onResetParams,
  onOpenMidi,
  fileInputRef,
}) => {

  return (
    <>
      <header className="masthead">
        <nav className="masthead-nav" aria-label="Instruments">
          <a
            href="#/"
            className="masthead-nav-link active"
            aria-current="page"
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
            className="masthead-nav-link"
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
            accept="audio/*,video/*,.wav,.aif,.aiff,.mp3,.ogg,.mp4,.mov,.webm"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onLoadFile(f);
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
            disabled={!sample}
            onClick={onNormalize}
            title="Peak-normalize buffer to −1 dBFS"
          >
            Normalize
          </button>

          <button
            type="button"
            className={`btn-tool ${isResampling ? 'active' : ''}`}
            aria-pressed={isResampling}
            onClick={onToggleResample}
            title="Record master bus directly into soundblocks"
          >
            {isResampling ? 'Stop resample' : 'Resample'}
          </button>

          <button
            type="button"
            className={`btn-tool ${captureSource === 'mic' ? 'active' : ''}`}
            aria-pressed={captureSource === 'mic'}
            onClick={() => onToggleCapture('mic')}
          >
            {captureSource === 'mic' ? 'Stop mic' : 'Mic'}
          </button>

          <button
            type="button"
            className={`btn-tool ${captureSource === 'tab' ? 'active' : ''}`}
            aria-pressed={captureSource === 'tab'}
            onClick={() => onToggleCapture('tab')}
            title="Capture audio from a desktop browser tab"
          >
            {captureSource === 'tab' ? 'Stop tab' : 'Tab'}
          </button>

          <button
            type="button"
            className={`btn-tool ${looper.isRecording || looper.isPlaying ? 'active' : ''}`}
            aria-pressed={looper.isRecording || looper.isPlaying}
            onClick={onTogglePhraseRec}
            title="Record & loop pad phrases"
          >
            {looper.isRecording
              ? `Stop (${looper.eventCount})`
              : looper.isPlaying
              ? `Loop (${looper.eventCount})`
              : 'Phrase'}
          </button>

          {(looper.isPlaying || looper.isRecording) && (
            <button type="button" className="btn-tool" onClick={onStopPhrase}>
              Stop
            </button>
          )}

          <button
            type="button"
            className="btn-tool"
            onClick={onResetParams}
            title="Reset all parameters to defaults"
          >
            Reset
          </button>

          <button type="button" className="btn-tool" onClick={onOpenMidi}>
            MIDI / keys{midiConnectedCount > 0 ? ` (${midiConnectedCount})` : ''}
          </button>
        </div>

        <div className="source-meta">
          <span className="sample-readout">
            {sample ? `${sample.name} · ${(sample.durationMs / 1000).toFixed(2)}s` : 'Empty'}
          </span>
          {statusMessage && <small className="status-note">· {statusMessage}</small>}
        </div>
      </details>
    </>
  );
};
