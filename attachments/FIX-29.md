# FIX-29: List toolbar, Start over, duplicate stats, home link

1. **Duplicate stats:** the user still sees both "19 chapters · 11h 48m · 340 MB" and "19 chapters · 11h 48m" (e.g. a list header/summary elsewhere). Search the whole UI and remove every chapter-count/duration summary except ONE, which includes the size.
2. **Toolbar above the chapter list** (one row, muted 13px):
   - Left: the single stats line "19 chapters · 11h 48m · 340 MB".
   - Right: "+ Add more" (moved here from below the list) and "Start over" (icon-sized text button with a small rotate-left SVG icon), separated by a "·".
   - Remove the old "+ Add more" from below the list. Keep "Drag to reorder." hint, placed right under the toolbar in the same muted style or merged into the empty space — no extra row if avoidable.
3. **Start over:** removes all files, chapters, title/author/narrator, cover and lookup state, returning to the empty drop zone. Show "Cleared. Undo" in the toolbar spot for 5 s (same Undo pattern as Recent books); Undo restores everything exactly. Hidden/disabled while stitching.
4. **Clicking the "Stitch" title** returns to the home (empty drop zone) state: same as Start over (with the same Undo toast) when files are loaded; from the done screen it also returns home (the finished book remains in Recent books). While stitching, clicking it does nothing (cursor default). Make it a button/link with `aria-label="Stitch home"`, pointer cursor, no visual change otherwise.

Add tests. Change nothing else.
