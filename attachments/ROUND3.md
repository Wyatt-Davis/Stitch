# Bindery round 3: instructions for Grok Build

Apply to the round-2 code. Paths are under `src/bindery/` unless noted; line numbers are round-2.
Rules: do NOT change `packages/engine`. Keep it a static SPA. Keep all round-2 behavior. Add or update unit tests (`src/bindery/model.test.ts`, run by `npm test`) for items 1, 2, 3, 4, 5, 14. In your reply, report per item what changed.

## Bug fix
1. **Download/Make another race** (`reset()` app.tsx:556, `releaseBook()` :108, `download()` :536, revoke at :547). Store `lastDownloadAt` (ref) in `download()`. "If Download was clicked in the last 60 s, reset() waits to call dispose() until 60 s after that click (same time the link URL is revoked), and still clears the screen right away." Implement as: in `reset()`, take the book out of `bookRef`, clear all state as now, and call `dispose()` via `setTimeout(remaining)`, where remaining = `max(0, 60_000 - (now - lastDownloadAt))`. Put the delay math in a pure helper in `format.ts` (e.g. `disposeDelay(now, lastDownloadAt)`) and test it. The `pagehide` handler (:299) still disposes immediately.

## Progress and time
2. **Title matches n.** At app.tsx:590 replace `runRows.current[progress.chapterIndex]` with `runRows.current[statusN - 1]?.title ?? ""`. Move into a tested helper `chapterTitle(rows, n)`.
3. **Two-line progress while making** (replaces `makingStatus` and the 10 s swap; remove the `elapsed < 10` branch and the `startedAt`/`now` timer if nothing else uses them; app.tsx:587-602, :863; format.ts `makingStatus`). Under the bar:
   - Line 1, text color, 14px: `Working on {title} ({n} of {total})`, shown from the first progress event (title per item 2).
   - Line 2, muted, 13px: `{pct}% · {eta}` (eta from item 4), or `{pct}% · Estimating time…` until the first estimate.
   - Before the first progress event, line 1 is empty and line 2 is `Estimating time…`. No timer, no swap. `.progress-meta` (styles.css:486) becomes two elements; line 1 must not use `--muted`.
4. **ETA** (`formatEta`, format.ts:50). Round UP to the minute (`Math.ceil(s/60)`). Show a new value only after it has held for 5 s (keep `shown` + `candidate` + `since`; pure helper `stableEta` for tests). Under 60 s: `Less than a minute left`. 60 min and over: `About 1 h 20 min left` (h and min, drop `0 min`: `About 2 h left`). Otherwise `About 7 min left`. Capital A.

## Copy and format
5. **Cover note** (app.tsx:825). `Didn't use {name} as the cover because it's too wide.` when width>height, else `…because it's too tall.` Replace "isn't square". Helper `coverNote(name,w,h)` with tests; use the image dimensions already known for the pool image.
6. **Decimal sizes** (`formatBytes`, format.ts:26). MB = bytes/1,000,000; GB = bytes/1,000,000,000; KB = /1000; same rounding (one decimal under 10, else integer). 354,717,128 → `355 MB`. Applies everywhere, including the storage message (`neededSpace`, app.tsx:47) and the done line (:875). Update tests.

## Visual and flow
7. **Scroll fade** (`.rows.fade` styles.css:188, state app.tsx:976-993). "When the chapter list overflows, add a 24px gradient from transparent to the surface color over its bottom edge, and hide it when scrolled to the end."
8. **Empty-screen links** (app.tsx:655-668): one line, `or choose files · choose a folder`, both accent links, separator muted. Hide the "Add the cover image too" hint (:670) while the image-only state (`coverWait`) shows.
9. **Desktop cover hover** (styles.css:339-341, `.touch-x` app.tsx:1226): also show the 24px circular × top-right, inset 6px, as on touch, on hover and focus-within.
10. **Rejected rows** (`.row.bad` styles.css:206-212): file name muted, message danger. **TRUNCATED row** (`.row.cut`): normal title color, danger icon, message muted.
11. **`+ Add more`** (app.tsx:719): right-align to the card's content edge.
12. **Handle and × at rest** (styles.css:227-230): 100% opacity, muted token (#78716C light, #A1A1AA dark); text color on row hover/focus. Add a one-time hint under the list footer, muted 13px: `Drag to reorder. Click a name to rename it.` Hide after the first reorder, rename or removal.
13. **No list jump on Make.** Starting a book (`make()` :405) must not scroll the list: keep its scroll position, and don't scroll anything into view. It reproduces after a drag-reorder or when the list is scrolled partway, not from scrollTop 0. If the list remounts when the phase changes, save `scrollTop` before `setPhase("making")` and restore it in a layout effect when `ready` returns (cancel, error). Also stop any focus() call that scrolls (use `preventScroll: true`).
14. **Progress text contrast:** covered by item 3 (line 1 text color 14px). Line 2 muted must be 4.5:1 or better on the surface in both themes; use the existing muted token, or darken it if it fails.
15. **Image alone** (`coverWait`, app.tsx:669): show the image as a 48px thumbnail above `Cover added. Now add the chapter MP3s.` in text color, not danger (replaces "Add the chapter MP3s too…").
16. **No chapter left.** If no chapter is left in the book, stay on/return to the drop screen (phase `empty`; this includes the × path at app.tsx:707 and the audioIn=0 path at :200), list rejected files under it with their messages (`rowProblemText`), and keep any cover. Never show an "Untitled, 0 chapters" form (:678). Test with a pure helper `nextPhase(rows)`.
17. **Drop zone** (app.tsx:644-668): a `div` with `role="group"` (drop `role="button"`, `tabIndex`, and the key handler); only the two links are `<button>`s. Click on the zone background may still open the picker.

## Cleanup
18. Delete `server/`, `public/__grok/` (so no `dist/__grok/`) and `scripts/grok-pwa*`; remove their references in package.json, vite.config.ts, tsconfig.json, index.html if any, and any test for them. In `copy.ts` remove only the `OUT_OF_MEMORY` case (:27) and its use at app.tsx:59. KEEP `UNKNOWN` as the fallback message for every unexpected error.

Done when: `npm test`, typecheck and build pass, `dist/` has no `__grok`, and the report lists each item 1-18.
