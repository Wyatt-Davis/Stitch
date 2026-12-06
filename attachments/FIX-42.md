# FIX-42: Audible line spacing, stats under cover, drag reorder broken

## 1. Spacing around the Audible line
- The line below the chapter list ("✓ Chapter names found on Audible …" and every other state of that line: looking, failed, link input) needs more breathing room.
- Set 16px margin above and 16px below it (currently cramped against the list and the next element). Same spacing in every state, so switching states never shifts the layout.
- Test: computed margin-top and margin-bottom on the Audible line container are 16px in the found, failed and link-input states.

## 2. Move the stats under the cover, one per line
- Remove the stats line ("19 chapters · 11h 48m · 340 MB") from below the chapter list.
- Show the stats directly under the cover thumbnail, left-aligned with the cover, one stat per line with no separators:
  - 19 chapters
  - 11h 48m
  - 340 MB
- Use the same small dim style as the current stats line, with 8px between the cover and the first line and 2px line gap.
- The cover column no longer centers vertically: align it to the top of its row (align-self: flex-start / start).
- Stats update live as files are added or removed, exactly as before. Hide the stats block when there are no files.
- Mobile (390px and 320px): the stats stay under the cover, with no overflow.
- Test: the stats block is the cover's next sibling, has 3 lines, matches the old values, and the cover's top equals its row's top.

## 3. Dragging chapters does not work (P1)
- Live bug: grabbing a row by the six-dot grip (or the row) and dragging it does not reorder the chapters. This is a regression; it worked before the FIX-36 to FIX-41 changes.
- Diagnose the actual cause in the browser (for example, pointer or drag events swallowed by the new hit-area or row-overlap changes, a draggable attribute lost, or the list re-rendering mid-drag) and fix it.
- Required behavior:
  - Mouse: press on the grip or row body (not the name button, remove button or inputs), drag up or down, see the drop indicator, release, and the order updates with chapter names, Audible names and stats following their files.
  - Touch (iPhone and Android): long-press or press on the grip and drag works the same, without scrolling the page.
  - Keyboard reorder still works.
  - Works in normal mode and in Edit mode, with Audible names and with "Chapter N" names.
  - After a reorder with Audible names, the existing file-order check re-runs, as it does today.
- Test: add a real browser-level test (Playwright or equivalent) that drags row 3 above row 1 with a real mouse (mouse.down / move in steps / up) and asserts the new order, plus one touch-emulated drag. Unit tests alone are not enough; this regression slipped through them.

## Acceptance
All three items have tests, all existing tests pass, then Re-Publish.
