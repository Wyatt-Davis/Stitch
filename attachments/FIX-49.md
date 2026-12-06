# FIX-49: Rows still clip their warning text (root cause found), and the series-prefix lookup still misses

Re-tested on the live site (bundle `main-BRYf1OJp.js` / `app-Ct5X9QS6.js`, CSS `main-CKFtxk5r.css`, FIX-45 to FIX-48) on 2026-11-24. FIX-45, FIX-46, FIX-48 #2 and #4 are fixed. These two are not. Fix both, add the tests, and change nothing else.

## 1. Warning rows are squashed to 55 px by the list's flex layout (P2, FIX-41 #2 / FIX-48 #1 still open)
- **Repro:** at 1280 px choose `qa/bh3/corpus/l4_stacked`: row 17 "This file is cut off…" still draws 11 px below its row (`qa/bh3/l4-row17.png`). At 390 px with corpus20 `x_invalid_malicious`: the cut-off row overflows 32 px and every red reject row 25 px (22 px at 320 px) (`qa/bh3/u2-390-badrows.png`).
- **Root cause (measured):** the row's grid is now right. Computed `grid-template-rows` is `35px 21px`, which needs about 71 px. But the row's parent `.rows.scroll` is `display: flex; flex-direction: column` with a capped height (`max-height: 456px`, scrolls). The flex items keep the default `flex-shrink: 1`, so when the list is taller than the cap, every row shrinks to its `min-height: 55px` and the second line spills out. Injecting `.rows > .row { flex-shrink: 0 }` on the live page removed every overflow at 1280, 390 and 320 px (0 rows overflowing).
- **Fix:**
  - Add `flex-shrink: 0` (or `flex: none`) to `.rows > .row` and to any other direct children of the scroll list (drop indicator, undo bar).
  - Separately, FIX-48 #1's narrow-width change is still missing. Below 480 px, the reject message ("Couldn't read this file. Remove it.") still sits in the right-hand `.len` cell and wraps to 3 lines, squeezing the name to "03…". Move it to the second grid row under the name, the same way as `.cut-line`.
- **Test:** the FIX-41/48 descendant-bottom test must run with enough rows to make the list scroll (for example, 19 rows including one cut-off and three reject rows) at 320, 390, 960 and 1280 px and at 200% zoom. That's the case the earlier tests missed.

## 2. Series-prefix title still gives "Couldn't find" (P3, FIX-47 not effective)
- **Repro:** choose `qa/bh3/corpus/t7_series` (album "The Stormlight Archive, Book 2: Words of Radiance", artist "Brandon Sanderson").
- **Actual:** 4 relay calls with the full title, then "Couldn't find this book on Audible. Add a link to the right book." No Audnexus call.
- **Cause:** the relay now returns B00HWF0MHW "Words of Radiance" for the full-title query (checked with curl). So `c.length > 0`, and the new cleaned-title retry in `ar()`/`lookup` (`if (c.length === 0) { let e = ar(t) … }`) never runs. The later title match still compares the product title "Words of Radiance" against the full "The Stormlight Archive, Book 2: Words of Radiance", fails, and returns `failure: 'none'`.
- **Fix:** when the series cleaner `ar(title)` returns a cleaned title, use it as the match title (`l`) for the title checks whenever the original title matches no candidate, whether the products came from the first search or the retry. Order:
  1. Match with the original title.
  2. If nothing matches and there's a cleaned title, match the same products against the cleaned title.
  3. If still none, run the cleaned-title search (the current retry) and match again.
- **Tests (recorded fixtures):**
  - The relay returns B00HWF0MHW for the full-title query: the title match succeeds with "Words of Radiance", Audnexus is called for B00HWF0MHW, and with the short test files the line is "Found the book, but its chapters didn't line up…".
  - The relay returns nothing for the full title: the retry query `Words of Radiance Brandon Sanderson` is sent (existing FIX-47 test).
  - "Dune: The Road to Dune" is not cleaned and still doesn't match "Dune".

## Acceptance
Each test above passes, and all existing tests pass.
