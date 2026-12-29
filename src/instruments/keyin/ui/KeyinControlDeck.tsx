import React from 'react';
import type { KeyinController } from '../keyin-controller';
import type { KeyinParams } from '../types';

interface KeyinControlDeckProps {
  controller: KeyinController;
  params: KeyinParams;
  lastDiatonicSemitones: number | null;
}

const DELAY_MIN_MS = 20;
const DELAY_MAX_MS = 3000;
const DELAY_RATIO = DELAY_MAX_MS / DELAY_MIN_MS;

function delayMsToNorm(ms: number): number {
  const clamped = Math.max(DELAY_MIN_MS, Math.min(DELAY_MAX_MS, ms));
  return (Math.log(clamped / DELAY_MIN_MS) / Math.log(DELAY_RATIO)) * 100;
}

function normToDelayMs(norm0to100: number): number {
  const u = Math.max(0, Math.min(1, norm0to100 / 100));
  return DELAY_MIN_MS * Math.pow(DELAY_RATIO, u);
}

function speedMagToSemitones(mag: number): number {
  const clamped = Math.max(0.25, Math.min(4.0, mag));
  return 12 * Math.log2(clamped);
}

function semitonesToSpeedMag(st: number): number {
  return Math.pow(2, st / 12);
}

function formatFilterLabel(pos: number): string {
  if (pos < -5) {
    const x = pos / 100 + 1;
    const fc = 80 + 8920 * x * x;
    return `LP ${fc >= 1000 ? `${(fc / 1000).toFixed(1)} kHz` : `${Math.round(fc)} Hz`}`;
  }
  if (pos > 5) {
    const x = pos / 100;
    const fc = 80 + 8920 * x * x;
    return `HP ${fc >= 1000 ? `${(fc / 1000).toFixed(1)} kHz` : `${Math.round(fc)} Hz`}`;
  }
  return 'Bypass';
}

export const KeyinControlDeck: React.FC<KeyinControlDeckProps> = ({
  controller,
  params,
  lastDiatonicSemitones,
}) => {
  const effectiveRate = params.speedMag * (params.reverse ? -1 : 1);
  const currentSemitones = speedMagToSemitones(params.speedMag);

  return (
    <div className="panels">
      {/* 1. Play */}
      <section className="panel">
        <div className="panel-header">
          <h2>Play</h2>
          <div className="inline-toggles">
            <button
              type="button"
              className={`btn-toggle ${params.loopEnabled ? 'active' : ''}`}
              aria-pressed={params.loopEnabled}
              onClick={() => controller.setLoopEnabled(!params.loopEnabled)}
            >
              {params.loopEnabled ? 'Loop' : 'One-shot'}
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.reverse ? 'active' : ''}`}
              aria-pressed={params.reverse}
              onClick={() => controller.setReverse(!params.reverse)}
            >
              Reverse
            </button>
          </div>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>Speed</span>
            <output>
              {effectiveRate.toFixed(2)}× (
              {lastDiatonicSemitones !== null
                ? `${lastDiatonicSemitones >= 0 ? '+' : ''}${lastDiatonicSemitones}`
                : `${currentSemitones >= 0 ? '+' : ''}${currentSemitones.toFixed(1)}`}{' '}
              st)
            </output>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.1}
              value={currentSemitones}
              onChange={(e) => controller.setSpeedMag(semitonesToSpeedMag(Number(e.target.value)))}
            />
          </label>

          <div className="inline-actions">
            <button
              type="button"
              className="btn-toggle"
              onClick={() => controller.triggerDiatonicRandom()}
              title="Draw next interval from 12-note diatonic urn without replacement"
            >
              Diatonic
            </button>
            <button
              type="button"
              className="btn-toggle"
              onClick={() => controller.setSpeedMag(1.0)}
            >
              1.0×
            </button>
          </div>
        </div>
      </section>

      {/* 2. Filter */}
      <section className="panel">
        <div className="panel-header">
          <h2>Filter</h2>
          <button
            type="button"
            className="btn-toggle"
            onClick={() => controller.setFilterPos(0)}
          >
            Bypass
          </button>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>LP ← 0 → HP</span>
            <output>{formatFilterLabel(params.filterPos)}</output>
            <input
              type="range"
              min={-100}
              max={100}
              step={0.25}
              value={params.filterPos}
              onChange={(e) => controller.setFilterPos(Number(e.target.value))}
            />
          </label>

          <label className="slider-field">
            <span>Resonance</span>
            <output>Q {params.filterQ.toFixed(2)}</output>
            <input
              type="range"
              min={1.0}
              max={8.0}
              step={0.05}
              value={params.filterQ}
              onChange={(e) => controller.setFilterQ(Number(e.target.value))}
            />
          </label>
        </div>
      </section>

      {/* 3. Delay */}
      <section className="panel">
        <div className="panel-header">
          <h2>Delay</h2>
          <div className="inline-toggles">
            <button
              type="button"
              className={`btn-toggle ${params.delaySend ? 'active' : ''}`}
              aria-pressed={params.delaySend}
              onClick={() => controller.setDelaySend(!params.delaySend)}
              title="Pre-delay send gate (disabling preserves ringing tails)"
            >
              Send
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.compressorEnabled ? 'active' : ''}`}
              aria-pressed={params.compressorEnabled}
              onClick={() => controller.setCompressorEnabled(!params.compressorEnabled)}
            >
              Comp
            </button>
          </div>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>Time</span>
            <output>{Math.round(params.delayTimeMs)} ms</output>
            <input
              type="range"
              min={0}
              max={100}
              step={0.25}
              value={delayMsToNorm(params.delayTimeMs)}
              onChange={(e) => controller.setDelayTimeMs(normToDelayMs(Number(e.target.value)))}
            />
          </label>

          <label className="slider-field">
            <span>Feedback</span>
            <output>{Math.round(params.delayFeedback * 100)}%</output>
            <input
              type="range"
              min={0.2}
              max={0.99}
              step={0.005}
              value={params.delayFeedback}
              onChange={(e) => controller.setDelayFeedback(Number(e.target.value))}
            />
          </label>
        </div>
      </section>

      {/* 4. Space & Output */}
      <section className="panel">
        <div className="panel-header">
          <h2>Space</h2>
          <div className="inline-toggles">
            <button
              type="button"
              className={`btn-toggle ${params.panMode === 'perVoice' ? 'active' : ''}`}
              onClick={() =>
                controller.setPanMode(params.panMode === 'global' ? 'perVoice' : 'global')
              }
              title="Toggle Global Pan (Classic) vs Per-Voice Stereo Spread (Wide)"
            >
              {params.panMode === 'global' ? 'Mono pan' : 'Voice pan'}
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.reverbPlacement === 'preFilter' ? 'active' : ''}`}
              onClick={() =>
                controller.setReverbPlacement(
                  params.reverbPlacement === 'postPan' ? 'preFilter' : 'postPan'
                )
              }
              title="Post-Pan (Stereo) vs Pre-Filter (Shoegaze)"
            >
              {params.reverbPlacement === 'postPan' ? 'Post-pan' : 'Pre-filter'}
            </button>
          </div>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>Reverb</span>
            <output>{Math.round((params.reverbMix / 127) * 100)}%</output>
            <input
              type="range"
              min={0}
              max={100}
              step={0.5}
              value={(params.reverbMix / 127) * 100}
              onChange={(e) => controller.setReverbMix((Number(e.target.value) / 100) * 127)}
            />
          </label>

          <label className="slider-field">
            <span>Master</span>
            <output>
              {params.masterGainDb <= -70
                ? '−∞ dB'
                : `${params.masterGainDb >= 0 ? '+' : ''}${params.masterGainDb.toFixed(1)} dB`}
            </output>
            <input
              type="range"
              min={-70}
              max={6}
              step={0.1}
              value={params.masterGainDb}
              onChange={(e) => controller.setMasterGainDb(Number(e.target.value))}
            />
          </label>
        </div>
      </section>
    </div>
  );
};
