# FIX-48: Warning text still spills out of its row (FIX-41 #2), the "didn't line up" icon wraps, and small spacing and hit-area fixes

Reproduced on the live site (bundle `main-BC7oOlnx.js`, CSS `main-B7uXNA0J.css`, FIX-44) on 2026-11-24 in desktop Chrome. Fix each item, add the tests, and change nothing else.

## 1. Cut-off and reject messages still draw past their row (P2, FIX-41 #2 not fixed)
- **Repro:** at 1280 px (same at 960 px and 200% zoom), add a folder with a truncated MP3 that has a long file name (corpus `qa/bh3/corpus/l4_stacked`, row 17 "bonus material with an extremely long file name that keeps going"). Sub-line: "This file is cut off. Check that it plays through."
- **Actual:** the `.row.cut` box is 55 px tall. Its computed `grid-template-rows` resolves to `35px 5px`, so the `p.cut-line` (21 px, one line) runs 11 px past the row's bottom edge and sits on the gap to row 18 (a red "This isn't an MP3" row). Screenshot: `qa/bh3/l4-row17.png`. Row boxes don't overlap, so an adjacent-rect test still passes.
- **Narrow windows are worse (390 px desktop window, `qa/bh3/u2-390.png`, `u2-390-badrows.png`, corpus20 `x_invalid_malicious`):**
  - The "truncated" row's sub-line overflows by 32 px at 390 px and 29 px at 320 px, and is drawn over the gap and the top of row 5.
  - Every red reject row ("This file is empty. Remove it.", "Couldn't read this file. Remove it.", "This isn't an MP3. Remove it.") wraps its message to 3 lines inside the right-hand `.len` cell. It overflows the row by 13 px into the next red row, and the file name is squeezed to "03…".
- **Cause (to confirm in the browser):** the CSS now says `.row.cut { grid-template-rows: auto auto; height: auto; min-height: 55px }`, but the second auto track still resolves to 5 px. `.cut-line` is `display: -webkit-box` + `-webkit-line-clamp: 2` + `overflow: hidden`, which Chrome lays out as `flow-root` and gives no height to the auto track. So the row stays at its 55 px minimum.
- **Fix:** make the second track size to the sub-line. For example, `.row.cut, .row.bad { grid-template-rows: auto minmax(21px, auto) }`, or wrap `.cut-line` text in an inner span that does the clamp, leaving the grid item as `display: block`. Keep the two-line clamp with ellipsis and full text in `title`. Drag offsets stay measured from real row heights.
- **Fix for reject rows:** at widths under 480 px, move the reject message out of the `.len` cell onto its own line under the name (the same second grid row as `.cut-line`, spanning name and length columns), so the name keeps its width and the row grows to fit.
- **Test (the FIX-41 #2 test, which must actually run in a real browser):** at 320, 390, 960 and 1280 px and at 200% zoom, with one- and two-line sub-lines, for every `.row`, the max `getBoundingClientRect().bottom` of all its descendants is ≤ the row's own bottom + 0.5.

## 2. In "Found the book, but…" the × sits alone above the text (P3)
- **Repro:** at 1280 px, a book whose Audible match doesn't line up (e.g. "It" by Stephen King, 2 short files).
- **Actual:** the red × is on its own line, with the sentence on the next two lines below it (`qa/bh3/l1-didnt_line_up.png`). The Audible line is 56 px tall instead of 18–36 px, so everything below jumps about 38 px when the state changes from "Looking up chapter names…". The other states ("Couldn't find…", "Couldn't reach…", found) keep the icon inline.
- **Cause:** `.lookup-reject` / `.lookup-status` are `display: flex; flex-wrap: wrap`. `.lookup-copy` has no `flex` basis, so when its text is wider than the line it wraps as a whole item under the 14 px `.lookup-mark`.
- **Fix:** `.lookup-status, .lookup-reject { flex-wrap: nowrap; align-items: flex-start }`, `.lookup-copy { flex: 1 1 0; min-width: 0 }`, and nudge the mark to sit on the first text line (`margin-top: 2px`). The text wraps beside the icon, not under it.
- **Test (DOM, at 960, 1280 and 390 px):** in the "didn't line up" state, the `.lookup-mark`'s top is within 4 px of `.lookup-copy`'s top, and the mark's right edge is left of the copy's left edge.

## 3. "This may take a while on this computer." sits on the divider (P3, cosmetic)
- Under the cover and fields, the note's baseline is about 4 px above the divider line before Stitch It (`qa/bh3/l1-not_found.png`, `l3-hugecover.png`). Give it the same 16 px spacing above the divider as the Audible line has.

## 4. Remove × is 40 px wide at 320 px (P3)
- In Edit mode at 320 px, each row's remove × hit area measures 40×44 (`elementFromPoint`). It's 44×44 at 390 px and wider. Make it at least 44×44 at 320 px with no visual change, and add it to the hit-area test at 320 px.

## Acceptance
Each test above passes, and all existing tests pass.
