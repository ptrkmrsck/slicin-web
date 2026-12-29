# slicin — Optional Ideas & Future TODOs

Things to consider adding later (keeping the UI minimal and paper-and-ink):

- [ ] **Export `.wav` / `Rec out`** — One-click download of the active buffer (after `Resample`, `Mic`, or `Tab` capture) as a `.wav` file, plus an optional `Rec out` toggle to record a full live performance directly to `.wav`.
- [ ] **4-Slot Sample Bank (`1 2 3 4` in `Source`)** — Persist 4 sample buffers in IndexedDB for instant switching mid-set (and resampling from one slot into another).
- [ ] **Trim / Crop Silent Edges** — Auto-trim leading/trailing silence (or draggable start/end crop handles on the waveform) for tighter loops after `Mic`, `Tab`, or `Resample`.
- [ ] **One-Step Buffer `Undo`** — Revert the last `Resample`, `Normalize`, or file drop in case a good loop is overwritten.
- [ ] **Scale Picker for `Pitch A/B`** — Keep `slodance_diatrans` as default, with optional alternate pitch tables (`Octaves + 5ths`, `Minor`, `Whole tone`, `Chromatic`).
- [ ] **Scene Snapshots (`A B C D`)** — Save and recall full parameter + Cue/Spread/Steps presets in one click (or keys `1–4`).

## Known Differences vs. `slodance.maxpat`

- **Delay UI & `Delay` / `Sync` interaction (`ControlDeck.tsx` / `controller.ts`):**
  - In `slodance.maxpat`, `subDiv` (`obj-131`) and manual delay `Time` (`obj-101` / `obj-87`) are both visible at all times, and moving either updates the delay time immediately. In `slicin-web`, the UI currently swaps a single slider between `Subdiv` (when `Sync` is ON) and `Time` (when `Sync` is OFF).
  - In `slodance.maxpat`, `Delay` (`obj-197`) feeds `!= 1` into `Sync` (`obj-188`): turning `Delay` ON disables `Sync` (locking the current delay time so tempo changes don't pitch-warp it while ringing), and turning `Delay` OFF re-enables `Sync`. In `slicin-web`, turning `Delay` ON disables `Sync`, while turning `Delay` OFF currently leaves `Sync` unchanged.
- **Default `Steps`:** Set to `5` in `slicin-web` (was `2` in `slodance.maxpat`).
- **`Spread` vs. `Sample Scope`:** Renamed to `Spread` (`0–100%`) and mapped onto an inverted geometric curve (`scope = 500 · 100^(-u)`) so left = tightest (`500`) and right = widest (`5`), with the `scope = 75` default at `41%`.

