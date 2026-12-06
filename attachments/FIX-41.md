# FIX-41: Tier-1 runtime prefilter, series-subtitle match, warning-row overlap (FIX-40 #8 still visible), folder name, row hit area

Each item was reproduced on the live site (bundle `main-jkxAr9DF.js`, FIX-40) on 2026-11-23. Fix all of them, add the tests, and change nothing else.

## 1. Tier 1 skips the right edition because the catalog runtime is rounded (P2)
- **Repro:** "Der Vorleser" by Bernhard Schlink, 46 MP3s (one per chapter), decoded total 17,940.51 s.
- **Actual:** "Chapter names found on Audible (different edition, timing adjusted)". The match is B00TLZ1YVY, the exact edition. Its Audnexus `runtimeLengthMs` is 17,940,505, so it is identical to the files to within 8 ms at every file boundary.
- **Cause:** the tier-1 candidate filter `Nr()` drops any product where `|runtimeMin × 60 − totalSeconds| > 60`. The relay/catalog `runtimeMin` is a whole minute that can be one minute low (298 here, real 299.0). |17,880 − 17,940.5| = 60.5, so the right edition never reaches `Yn()`/`Jn()` and only tier 2 sees it.
- **Fix:** use the catalog minutes only as a coarse prefilter. Keep a product when `|runtimeMin × 60 − totalSeconds| ≤ 120 + 0.002 × totalSeconds`. The exact check stays where it is now: `Wn()` against Audnexus `runtimeLengthMs`, then `Jn()`.
- **Test:** a fixture where the relay returns `runtimeMin: 298` and Audnexus `runtimeLengthMs: 17940505` with 46 chapters, against 46 file durations that sum to 17,940.51 s. Expect tier 1, no "different edition" note, and 46 Audnexus starts.

## 2. The warning sub-line still overlaps the next row (FIX-40 #8 not fixed visually) (P2)
- **Repro:** at 390 px, add a folder with a truncated MP3 (row "truncated", sub-line "This file is cut off. Check that it plays through.").
- **Actual:** the `<p class="cut-line">` (42 px, two lines) draws over row 5 ("garbage middle"). It overflows the row's bottom edge by 14 px at 390 px, 12 px at 320 px and 3 px at 1280 px.
- **Cause:** `.row.cut` is a grid with `grid-template-rows: 35px 5px` and a fixed 55 px height, so the sub-line's track is 5 px tall. The row boxes themselves don't overlap, which is why FIX-40's adjacent-rect test passes.
- **Fix:**
  - Use `grid-template-rows: auto auto` with no fixed height for `.row.cut`/`.row.bad`. The `.cut-line` spans the name and length columns.
  - Keep the two-line clamp with an ellipsis and the full text in `title`.
  - Drag offsets stay measured from real row heights.
- **Test (DOM, at 320, 390 and 1280 px):** for every `.row`, the max `getBoundingClientRect().bottom` of all its descendants is ≤ the row's own bottom + 0.5. Adjacent rows don't overlap (the existing test).

## 3. Tag-less folder name ignored when the folder is inside another folder (P3)
- **Repro:** drop or choose the folder `b14_tagless_hobbit/`, which contains `The Hobbit - J.R.R. Tolkien/01.mp3…` (no tags).
- **Actual:** Title "b14_tagless_hobbit", Author empty, no lookup. Choosing the inner folder directly works (Title "The Hobbit", Author "J.R.R. Tolkien", lookup runs).
- **Cause:** `Ce()` returns the top path segment when all files share it, before it checks the immediate parent.
- **Fix:** when all audio files share the same immediate parent folder, use that (the deepest common folder). Fall back to the top folder only if the parents differ.
- **Test:** paths `wrap/The Hobbit - J.R.R. Tolkien/01.mp3` and `…/02.mp3` give Title "The Hobbit" and Author "J.R.R. Tolkien".

## 4. Chapter-name buttons are 36 px tall (P3, FIX-40 #5 remainder)
- **Measured (`elementFromPoint` hit area) at 390 and 320 px:** every row's name button is 36 px tall. At 320 px the grips are 40×44. Everything else now meets 44 px.
- **Fix:** extend the name button's hit area to the full row height (≥44 px) and the grips to ≥44 wide, using padding or `::before` with no visual change.
- **Test:** add `.row .name` and `.row .handle` to the FIX-40 hit-area test at 320 px.

## 5. A series subtitle on the Audible listing hides the book from tier 2 and the link check (P2)
- **Repro:** "Dune" by Frank Herbert, 3 MP3s, 22 min.
- **Actual:** "Couldn't find this book on Audible. Add a link to the right book." The relay does return B002V1OF70 "Dune" with the subtitle "Book One in the Dune Chronicles".
- **Expected:** "Found the book, but its chapters didn't line up with your files. Add a link to your edition." This is FIX-36 acceptance test 5.
- **Cause:** `Sr()` keeps a candidate only if `gr(product)`, the title plus subtitle, equals the user's title. Its fallback, the colon-prefix match, also needs an empty subtitle. Most Audible listings carry a series subtitle ("Book One in the …", "A Novel", "Der Wüstenplanet 1"), so they are dropped, `Sr` returns `[]`, and the failure is classed `none`. `xr()` has the same rule, so a pasted link to the right book with a different length is refused as "a different book".
- **Fix:** in `Sr()` and `xr()`, a candidate also matches when `fr(product.title) === fr(userTitle)`, ignoring the subtitle. Keep these rules unchanged:
  - The colon-prefix fallback still needs an empty subtitle, so "Dune: The Road to Dune" stays out.
  - Author matching stays as it is.
  - Abridged products stay skipped.
- **Tests:**
  - With the recorded relay fixture for "Dune Frank Herbert" and 1,320 s of files, B002V1OF70 is the first tier-2 candidate, the failure is `misaligned`, and the message is the "Found the book, but…" one.
  - `xr("Dune", "Dune", "Book One in the Dune Chronicles")` is true.
  - `xr("Dune", "Dune: The Road to Dune", "")` stays false.

## 6. An empty Title blocks Stitch It; remove the block (P3)
- **Live:** with the Title left empty (placeholder "Untitled"), Stitch It does nothing. It sets `aria-invalid` on `#book-title`, focuses the field and shows "Add a title".
- **FIX-37 said:** leave Title empty with the placeholder "Untitled", and still write "Untitled" into the file if it stays empty.
- **Fix:** an empty Title makes the book with the title tag "Untitled" and the filename `Untitled.m4b`, or `Untitled - Author.m4b` when there's an author. Remove the block.
- **Test:** tag-less files with an empty Title produce `Untitled.m4b`, and its `©nam` is "Untitled".

## Acceptance
Each item has its automated test, and all existing tests pass.
