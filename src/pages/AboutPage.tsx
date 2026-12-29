import React from 'react';
import { navigateTo } from '../router';

const REPO_URL = 'https://github.com/ptrkmrsck/slicin-web';

export const AboutPage: React.FC = () => {
  return (
    <div className="slodance-app">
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
              className="masthead-nav-link active"
              aria-current="page"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('about');
              }}
            >
              about
            </a>
          </nav>
        </header>

        <div className="panels about-panels">
          <section className="panel">
            <div className="panel-header">
              <h2>slicin</h2>
            </div>
            <div className="about-body">
              <p>Clocked granular pad slicer. Things that aren&apos;t obvious at a glance:</p>
              <ul className="about-list">
                <li>
                  Double-tap pad 4 or 7 (&lt;200 ms) to randomize the active A/B cue or diatonic
                  pitch slot; single-tap flips A/B.
                </li>
                <li>
                  Drag the waveform to scrub the cue point; drop audio or video files (MP4/MOV/WebM
                  audio decodes directly).
                </li>
                <li>
                  Pad 9 locks into a 15 ms Grain Freeze cloud; Spread then acts as Freeze blur until
                  you trigger another pad.
                </li>
                <li>
                  Resample taps the master bus pre-fader back into the buffer for iterative
                  layering. Press ? to reveal pad labels.
                </li>
              </ul>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>keyin</h2>
            </div>
            <div className="about-body">
              <p>32-voice polyphonic cue keyboard (not a sequencer). Hidden mechanics:</p>
              <ul className="about-list">
                <li>
                  Clicking the waveform immediately moves Voice 1 and sets the cursor for Manual
                  Assign, which auto-tracks the last key you played.
                </li>
                <li>
                  Press \ to record an unquantized loop (stopping record starts looping immediately)
                  and ] to start/stop playback.
                </li>
                <li>
                  Turning Delay Send off cuts only the input, letting existing tails ring out.
                  Pre-filter routes plate reverb into the DJ filter and delay.
                </li>
                <li>
                  Diatonic draws 12 musical intervals without repeating until exhausted. Keyboard
                  input defaults to Colemak with QWERTY, Piano, and per-key custom bindings in MIDI
                  / keys.
                </li>
              </ul>
            </div>
          </section>
        </div>

        <section className="about-footer">
          <p>
            Both instruments share the same local buffer — load, capture, normalize, or resample in
            one and switch straight to the other. Everything stays in your browser.
          </p>
          <p>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="about-inline-link"
            >
              github.com/ptrkmrsck/slicin-web
            </a>
          </p>
        </section>
      </main>
    </div>
  );
};

export default AboutPage;
