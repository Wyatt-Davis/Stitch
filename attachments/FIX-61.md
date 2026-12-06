# FIX-61: Use another edition's names when the chapter count lines up

Apply this on top of FIX-60 (live build main-CV2wY6OM.js). Nothing here may depend on a particular book, author, narrator, publisher or ASIN. Fixture titles are neutral.

## Request
If no edition lines up with the recording, but another edition with real chapter names has the same number of chapters, use those names in order, whatever the editions' lengths.

## Repro
Use a recording whose chapter breaks are clean, stand-out pauses, but whose edition proportions or lengths differ too much for the timing-based gate (for example a different narrator with uneven pacing). When every candidate fails the gate, the result is "No chapter list online for this edition, so chapters use your file names." even though a descriptive edition has exactly as many chapters as the recording has clear breaks.

## Where it runs
Only on the path that today ends in `return m ? _i(e) : null`: every candidate failed both gates, and no generic edition was placed. Nothing that matches today changes, including the breaks-only and transplant paths.

## Fix: chapter-count match
1. **Donors.** Use the candidate editions already gathered (same title and author match; for this count-match path, IGNORE the `fi` runtime filter entirely, so an edition of any length can donate names as long as its chapter count matches and the stand-out test passes), in the existing order, keeping only those that are **not generic**. Try each donor in turn and stop at the first one accepted.
2. **Count.**
   - `body` = the donor's titles without credits, intro or outro rows (`Ur`).
   - `K` = `body.length`. It must be at least 2.
3. **Whole-recording pauses.**
   - Count matching needs pauses across the whole recording, not just the windows.
   - Reuse the pauses already decoded, and decode only the uncovered ranges, using the same detector and thresholds (per-chunk threshold, chunks of 10 minutes or less).
   - Give this step its own 60 s budget. If the budget runs out, skip count matching and use the current fallback.
4. **Candidates.** A pause is chapter-like when it passes the FIX-60 stand-out rule with the relaxed ratio:
   - `d ≥ 0.9 s`
   - `d ≥ 1.4 × median(d of pauses within ±max(60 s, 1.5% of total))`
   - `d ≥ 1.25 × (longest other pause within ±90 s)`
5. **Pick K−1 breaks.**
   - Minimum spacing `S = 0.4 × total / K`.
   - Go through the candidates from longest to shortest. Keep a pause if it is at least `S` from the start, from the end, and from every kept break. Stop at K−1.
   - If fewer than K−1 are kept, reject this donor.
6. **Stand-out test.**
   - `weakest` = the shortest kept break.
   - `next` = the longest pause anywhere in the recording that is more than 90 s from every kept break and more than 120 s from the start and end, counting every pause, not just candidates.
   - Accept only if `weakest ≥ 1.3 × next`.
   - Why 1.3: on the offline set, every true match scored at least 1.37, and every wrong-count or busy-narration case scored at most 1.04 (table below). 1.3 sits between them with margin on both sides.
7. **Rows.**
   - Chapter 1 starts at 0, and chapter k+1 starts at the k-th kept break, sorted by time. Titles are `body[0..K-1]` in order.
   - **Opening credits:** if the donor has an opening credits row and a candidate pause lies within the first 120 s, add a row with the donor's credits title at 0 and start the first body chapter at that pause.
   - **End credits:** handle them the same way with the last 120 s.
   - These credits pauses are exempt from the spacing rule and from the stand-out test.
8. **Rejection.** If no donor is accepted, keep the current fallback unchanged (file names, "Add a link", "Find chapter breaks").

## Status line
- Check icon, then `Chapter names found online (from another edition, matched by chapter count).`
- The word **online** is the link to the donor edition. It follows the FIX-57 rules: a US product link `…/pd/<ASIN>?ipRedirectOverride=true`, otherwise an audible.com search for the title and author, or the Hoopla `/audiobook/<id>` link.
- It keeps the existing hover text naming the edition and narrator, and the "(wrong chapter names?)" button.
- `origin` is the donor's source, and the match carries `countMatched: true`, `approximate: true` and `placedAtPauses: true`.

## Tests
Fixture: `FIX-61-fixtures/count-match.json`. It contains:
- `donor8`: a descriptive edition with opening credits, 8 body chapters and end credits.
- `unrelated4`: the FIX-52 4-chapter edition.
- Whole-recording pause sets, each with `totalSeconds`, `pauses` and, where known, `truthStarts`: `clean_gap14`, `clean_gap18`, `clean_gap25`, `busy_gap3`, `busy_17files` and `fix52_longfew`.

1. **Positives.** clean_gap14, clean_gap18 and clean_gap25 with donor8 (K=8) are all accepted. Each body break is within 2 s of `truthStarts`. "Opening Credits" is at 0 and "Part 0…" starts at 31.9 s (the credits pause). With donor8's credits rows removed, the result is 8 rows with the first at 0.
2. **Wrong count.** clean_gap14 with a 6-chapter descriptive donor is rejected (ratio about 1.04). With a 10-chapter donor it is rejected (not enough breaks).
3. **Busy narration.** These are all rejected:
   - busy_gap3 with donor8: ratio about 0.98. It would have picked natural 4 s scene breaks, up to 3,700 s from the true starts.
   - busy_17files with an 8-chapter donor (ratio about 0.99) and with a 12-chapter donor (about 0.96).
4. **FIX-52.** fix52_longfew with unrelated4 is rejected (ratio about 0.71) and keeps the current fallback.
5. **Ordering.** A case that the timing gate accepts today, such as busy_gap3 with the donor's real timings, still goes through the existing path. Count matching is never reached, and the line is unchanged.
6. **Generic donors** (at least 80% placeholder titles) are never used for count matching.
7. **Status line.**
   - The text matches exactly, with the check icon and `online` linked as above.
   - A non-US donor gets an audible.com search link.
   - The hover text names the edition and narrator.
8. **Budget.** If the whole-recording decode passes 60 s, count matching is skipped and the current fallback is shown.
9. **Code check:** there are no title, author, narrator or ASIN literals outside test fixtures.

## Offline results (reference implementation of steps 4–6)
| Case | K | Outcome | weakest / next | Max break error |
|---|---|---|---|---|
| clean_gap14 | 8 | accept | 1.30 / 0.95 = 1.37 | 0.8 s |
| clean_gap18 | 8 | accept | 1.70 / 0.95 = 1.79 | 1.1 s |
| clean_gap25 | 8 | accept | 2.20 / 0.95 = 2.32 | 0.8 s |
| clean_gap14 | 6 | reject | 1.04 | – |
| clean_gap14 | 10 | reject (7 of 9 breaks) | – | – |
| busy_gap3 | 8 | reject | 0.98 | (would be 3,763 s) |
| busy_gap3 | 6 / 10 | reject | 1.01 / 0.77 | – |
| busy_17files | 8 / 12 / 17 | reject | 0.99 / 0.96 / 0.80 | – |
| fix52_longfew | 4 | reject | 0.71 | – |

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-60) pass.
