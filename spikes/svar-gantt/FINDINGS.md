# SVAR React Gantt spike — findings (2026-10-31)

Package: `@svar-ui/react-gantt` 2.8.2 (MIT). Run: `bun run dev`, then `?n=10000`, `&push=exec|props`, `&dark`.

**Verdict: use it.** Our engine owns scheduling and SVAR acts as a renderer plus interaction layer. Everything the spec needs from the chart either works out of the box or can be drawn on top through `taskTemplate`.

## The free build switches PRO features off

`gantt-store` `init()` resets these settings on every init, whatever props are passed: `baselines`, `markers`, `undo`, `schedule`, `criticalPath`, `slack`, `resources`, `assignments`, `calendars`, `deadlines`, `rollups`, `splitTasks`, `wbs`, `groupBy`, `progressLine`, `sCurve`, `unscheduledTasks`.
The CSS and render code for them still ships; only the switches are forced off.

## What works (verified in headless Chromium)

| Need | How | Result |
|---|---|---|
| Proposal ghost bars | `taskTemplate` draws a div at the accepted dates; CSS `.wx-bar { overflow: visible }` | ✅ Dashed bars at the old positions; they stay put while a bar is dragged |
| Critical path colouring | `taskTemplate` fill based on our `isCritical` field | ✅ |
| Slack | `taskTemplate` dashed line after the bar | ✅ Correct at day and week zoom |
| Today line, weekends | `highlightTime(date, unit)` returns CSS classes | ✅ Day zoom only. Other zoom levels need an overlay. |
| Drag to move / resize | `api.intercept("update-task")` → our engine → push the result back | ✅ Successors follow. 19 ms from mouse release to repaint at 40 tasks. |
| Create a dependency | Click the source bar's circle, then the target's circle → `add-link` intercept | ✅ (a drag gesture between circles didn't fire in the test) |
| Grid editing | Double-click a cell (or F2), Tab moves to the next editable cell, arrow keys move between rows | ✅ Edits go through the engine |
| Dark theme | `<WillowDark>` | ✅ |

## Performance (production build, M-series Mac, headless)

| | 1k tasks | 10k tasks |
|---|---|---|
| Initial render | 70–100 ms ¹ | ~200 ms ¹ |
| Small edit → repaint (`exec` patching) | 11 ms | **27 ms** |
| Small edit → repaint (re-passing `tasks` prop) | 22 ms | 150 ms |
| Worst case: edit moves every task | 11–22 ms | ~150 ms (engine 5–7 ms of that) |
| Wheel scroll | 60 fps | 60 fps (p95 16.8 ms); ~25 bars in the DOM |

JS bundle: ~157 KB gzipped, React included.

¹ **Correction (later the same day):** these numbers timed SVAR's `init` callback, not bars appearing on screen. Measured properly (time until `.wx-bar` is visible), first load is ~4.4 s at 10k tasks in this demo and ~0.8 s / 1.6 s / 2.9 s at 1k / 3k / 10k in the real app. Most of the time is SVAR's first React render (DOM insertion in React's commit phase). Edits and scrolling numbers above are unaffected.

## Gotchas for the real build

1. **Patch with `api.exec("update-task")` for the changed tasks only.** Re-passing the `tasks` prop re-imports everything (150 ms at 10k).
2. **Drag events send the original dates plus `diff`**, in scale length units, not the new dates. A move sends `{start, end}`, a right-edge resize sends `{end}` only. Check the units of `diff` at week and month zoom.
3. **Grid edits send the whole row** (including `id`, start and end). Tell them apart from chart drags.
4. **The theme wrapper needs an explicit height** (`.wx-theme { height: 100% }`). Without it the page scrolls when a cell gets focus, and the first double-click edits the wrong row.
5. **`zoom` overrides custom `scales` and `cellWidth`.** Define zoom levels ourselves.
6. **Milestones:** only the inner `.wx-content` diamond is rotated, so template content beside it needs no counter-transform. (I first assumed the whole bar rotated; it doesn't.)
7. **The keyboard layer is thin.** A single click doesn't edit, Enter doesn't start editing, Tab keeps the old text (it isn't selected), Tab doesn't indent. Add our own hotkeys via the `hotkeys` prop / `intercept("hotkey")` and `api.exec("indent-task")`.

## Not tested

Touch, screen readers, SS/FF/SF link drawing, dragging summary bars, copy/paste hotkeys, type-to-edit.

## Design prototype (Linear-style), 2026-10-31

The same app restyled: `src/theme.css` holds the tokens and the SVAR variable mapping, `src/App.css` the components, `src/demo.ts` a realistic sample project. Run `bun run dev` and open `/` (dark), `?theme=light`, or `?n=10000&debug`.

What we learned while theming:
- About 90 `--wx-*` CSS variables cover fonts, colours and borders. Override them on `.sg .wx-theme` (higher specificity than SVAR's theme class).
- **`<Willow fonts>` loads Open Sans and the `wxi` icon font from `cdn.svar.dev`.** For a local-first app use `fonts={false}`, bundle Inter and Geist Mono via `@fontsource-variable/*`, and redraw the icons we use (tree chevrons so far) with CSS masks.
- **Every grid row carries `aria-expanded`.** Find summary rows with `.wx-col-text:has(.wx-toggle-icon)`.
- **Bars:** make SVAR's own bar transparent (`--wx-gantt-task-color: transparent`) and draw a thinner fill in `taskTemplate`; the bar stays as the hit area for drag, resize and links.
- **Milestones:** only the inner `.wx-content` is rotated, not the bar, so labels need no counter-rotation.
- **Today line:** portal a div into `.wx-bars` and place it from a reference bar's `$x` and `$w`. Recompute two animation frames after a zoom change, because SVAR lays out after React renders. Each bar measures its own px-per-day; a global value is stale for one frame after zooming.
- `zoom={{ level, levels }}` with our own scale formats works as a controlled prop.
- Not yet polished: the cursor stays `pointer` at bar edges (no resize cursor), labels can cross link lines, and the today line is a few px off at month/quarter zoom (linear day mapping).
