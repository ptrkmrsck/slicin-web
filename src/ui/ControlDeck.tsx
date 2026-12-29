import React from 'react';
import type { SlodanceController } from '../audio/controller';
import type { SlodanceParams } from '../audio/types';
import {
  filterDialToHz,
  SLODANCE_DIATRANS_LABELS,
} from '../audio/scales';

interface ControlDeckProps {
  controller: SlodanceController;
  params: SlodanceParams;
}

export const ControlDeck: React.FC<ControlDeckProps> = ({ controller, params }) => {
  const bpm = 60000 / Math.max(1, params.tempo * params.bpmMult);
  const cutoffHz = filterDialToHz(params.filterDial);

  return (
    <div className="panels">
      {/* SLICE */}
      <section className="panel">
        <div className="panel-header">
          <h2>Slice</h2>
          <div className="inline-toggles">
            <button
              type="button"
              className={`btn-toggle ${params.reverse ? 'active' : ''}`}
              aria-pressed={params.reverse}
              onClick={() => controller.setReverse(!params.reverse)}
            >
              Reverse
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.grainFreeze ? 'active' : ''}`}
              aria-pressed={params.grainFreeze}
              onPointerDown={(e) => {
                e.preventDefault();
                controller.triggerGrainFreeze();
              }}
            >
              Freeze
            </button>
          </div>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>Tempo</span>
            <output>{params.tempo.toFixed(0)} ms · {bpm.toFixed(0)} BPM</output>
            <input
              type="range"
              min={10}
              max={2000}
              step={1}
              value={params.tempo}
              onChange={(e) => controller.setTempoMs(Number(e.target.value))}
            />
          </label>

          <div className="inline-actions">
            <button
              type="button"
              className={`btn-toggle ${params.tapTempoEnabled ? 'active' : ''}`}
              aria-pressed={params.tapTempoEnabled}
              onClick={() => controller.setTapTempoEnabled(!params.tapTempoEnabled)}
            >
              Tap
            </button>
            <button
              type="button"
              className="btn-toggle"
              onClick={() => controller.triggerRandomTempo()}
            >
              Rnd
            </button>
            <label className="mini-num">
              ×
              <input
                type="number"
                min={0.5}
                max={4}
                step={0.5}
                value={params.bpmMult}
                onChange={(e) => controller.setBpmMult(Number(e.target.value))}
              />
            </label>
          </div>

          <label className="slider-field">
            <span>Pitch</span>
            <output>{SLODANCE_DIATRANS_LABELS[params.diatonicIndex]}</output>
            <input
              type="range"
              min={0}
              max={11}
              step={1}
              value={params.diatonicIndex}
              onChange={(e) => controller.setDiatonicIndex(Number(e.target.value))}
            />
          </label>

          <label className="slider-field">
            <span>Speed</span>
            <output>{params.speed.toFixed(2)}×</output>
            <input
              type="range"
              min={-5}
              max={5}
              step={0.01}
              value={params.speed}
              onChange={(e) => controller.setSpeedContinuous(Number(e.target.value))}
            />
          </label>

          <div className="two-col">
            <label className="slider-field">
              <span>Little</span>
              <output>{params.chunkmin} ms</output>
              <input
                type="range"
                min={30}
                max={90}
                step={1}
                value={params.chunkmin}
                onChange={(e) => controller.setChunkMin(Number(e.target.value))}
              />
            </label>

            <label className="slider-field">
              <span>Big</span>
              <output>{params.chunkmax} ms</output>
              <input
                type="range"
                min={150}
                max={1500}
                step={5}
                value={params.chunkmax}
                onChange={(e) => controller.setChunkMax(Number(e.target.value))}
              />
            </label>
          </div>

          <div className="two-col">
            <label className="slider-field">
              <span>Fade in</span>
              <output>{params.fadein.toFixed(1)} ms</output>
              <input
                type="range"
                min={0}
                max={200}
                step={0.5}
                value={params.fadein}
                onChange={(e) => controller.setFadeIn(Number(e.target.value))}
              />
            </label>

            <label className="slider-field">
              <span>Fade out</span>
              <output>{params.fadeout.toFixed(1)} ms</output>
              <input
                type="range"
                min={0}
                max={200}
                step={0.5}
                value={params.fadeout}
                onChange={(e) => controller.setFadeOut(Number(e.target.value))}
              />
            </label>
          </div>
        </div>
      </section>

      {/* EFFECTS */}
      <section className="panel">
        <div className="panel-header">
          <h2>Effects</h2>
          <div className="inline-toggles">
            <button
              type="button"
              className={`btn-toggle ${params.randomPan ? 'active' : ''}`}
              aria-pressed={params.randomPan}
              onClick={() => controller.setRandomPan(!params.randomPan)}
            >
              Rnd pan
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.panMode === 'perVoice' ? 'active' : ''}`}
              title="Switch between authentic Max mono-sum pan2 and per-voice stereo panning"
              onClick={() =>
                controller.setPanMode(params.panMode === 'authentic' ? 'perVoice' : 'authentic')
              }
            >
              {params.panMode === 'authentic' ? 'Mono pan' : 'Voice pan'}
            </button>
          </div>
        </div>

        <div className="sliders">
          <label className="slider-field">
            <span>Reverb{params.reverbAccent ? ' · accent' : ''}</span>
            <output>
              {Math.round(params.reverbDry * 100)} / {Math.round(params.reverbWet * 100)}%
            </output>
            <input
              type="range"
              min={0}
              max={127}
              step={0.25}
              value={params.reverbDial}
              onChange={(e) => controller.setReverbDial(Number(e.target.value))}
            />
          </label>

          <div className="inline-actions">
            <button
              type="button"
              className={`btn-toggle ${params.delaySend ? 'active' : ''}`}
              aria-pressed={params.delaySend}
              onClick={() => controller.setDelaySend(!params.delaySend)}
            >
              Delay
            </button>
            <button
              type="button"
              className={`btn-toggle ${params.delayTempoSync ? 'active' : ''}`}
              aria-pressed={params.delayTempoSync}
              onClick={() => controller.setDelayTempoSync(!params.delayTempoSync)}
            >
              Sync
            </button>
            <output className="delay-readout">{params.delayTimeMs.toFixed(0)} ms</output>
          </div>

          <div className="two-col">
            <label className="slider-field">
              <span>{params.delayTempoSync ? 'Subdiv' : 'Time'}</span>
              <output>
                {params.delayTempoSync
                  ? `÷ ${params.delaySubDiv.toFixed(1)}`
                  : `${params.delayTimeMs.toFixed(0)} ms`}
              </output>
              {params.delayTempoSync ? (
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={0.5}
                  value={params.delaySubDiv}
                  onChange={(e) => controller.setDelaySubDiv(Number(e.target.value))}
                />
              ) : (
                <input
                  type="range"
                  min={0}
                  max={127}
                  step={0.25}
                  value={params.delayManualDial}
                  onChange={(e) => controller.setDelayManualDial(Number(e.target.value))}
                />
              )}
            </label>

            <label className="slider-field">
              <span>Feedback</span>
              <output>{Math.round(params.delayFeedback * 100)}%</output>
              <input
                type="range"
                min={0.2}
                max={1.0}
                step={0.005}
                value={params.delayFeedback}
                onChange={(e) => controller.setDelayFeedback(Number(e.target.value))}
              />
            </label>
          </div>

          <label className="slider-field">
            <span>Filter</span>
            <output>
              {cutoffHz >= 1000 ? `${(cutoffHz / 1000).toFixed(1)} kHz` : `${Math.round(cutoffHz)} Hz`}
            </output>
            <input
              type="range"
              min={0}
              max={127}
              step={0.25}
              value={params.filterDial}
              onChange={(e) => controller.setFilterDial(Number(e.target.value))}
            />
          </label>

          <label className="slider-field">
            <span>Gain</span>
            <output>
              {params.masterGainDb <= -70
                ? 'Mute'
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
