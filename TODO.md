# slicin — Optional Ideas & Future TODOs

Things to consider adding later (keeping the UI minimal and paper-and-ink):

- [ ] **Export `.wav` / `Rec out`** — One-click download of the active buffer (after `Resample`, `Mic`, or `Tab` capture) as a `.wav` file, plus an optional `Rec out` toggle to record a full live performance directly to `.wav`.
- [ ] **4-Slot Sample Bank (`1 2 3 4` in `Source`)** — Persist 4 sample buffers in IndexedDB for instant switching mid-set (and resampling from one slot into another).
- [ ] **Trim / Crop Silent Edges** — Auto-trim leading/trailing silence (or draggable start/end crop handles on the waveform) for tighter loops after `Mic`, `Tab`, or `Resample`.
- [ ] **One-Step Buffer `Undo`** — Revert the last `Resample`, `Normalize`, or file drop in case a good loop is overwritten.
- [ ] **Scale Picker for `Pitch A/B`** — Keep `slodance_diatrans` as default, with optional alternate pitch tables (`Octaves + 5ths`, `Minor`, `Whole tone`, `Chromatic`).
- [ ] **Scene Snapshots (`A B C D`)** — Save and recall full parameter + Cue/Spread/Steps presets in one click (or keys `1–4`).
