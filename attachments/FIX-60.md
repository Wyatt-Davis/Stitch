# FIX-60: Status wording, failure icon, and chapter breaks in clean narration

Apply this on top of FIX-59 (live build main-C1EKi-Qj.js). Nothing here may depend on a particular book, author, narrator, publisher or ASIN. Fixture titles are neutral.

## 1. Progress text
**Change.** Replace the status shown while chapters are matched to pauses, `Matching chapters to pauses in your files…`, with `Searching online for chapter names`. Use exactly this text, with no trailing ellipsis or period. Don't change any other status.

## 2. "No chapter names found online." uses the X icon
**Repro.** The breaks-only result (`breaksOnly`, where pauses matched but there are no names) shows the green check (`lookup-mark check`) and the text "No chapter names found online" with no period.

**Change.**
- Render the existing miss icon (`lookup-mark miss`, the X) instead of the check for this result.
- Change the text to exactly `No chapter names found online.` with a period.
- Keep "Add a link" and the optional "Couldn't reach Audible for chapter names. Try again" after it, unchanged.
- Don't change the icon on any success line.

## 3. Chapter names not found when the narration has short chapter gaps
### Repro (live, instrumented)
- **Stand-in.** I built it from a real Tantor narrator sample: the public 5-minute OverDrive preview, 64 kbps.
  - Background pauses as the app's detector sees them are 0.7–1.1 s (median 0.8 s, about 3–4 per minute).
  - The longest gap in the preview is 2.4 s, after the opening credits.
  - Layout: 10 files totalling 29,580 s, 8 sections. The descriptive edition (Audible, US) has 8 body chapters and a 33,812 s runtime. Three generic "Chapter 1…8" editions run 25,512 s.
- **Gaps of about 1.45 s (1.3–1.55 s as detected).**
  - The app snaps all 7 breaks to the exact true pauses (within 1 s).
  - It then rejects them: confident 0/7 on the strict gate and 2/7 on the relaxed gate, and the generic editions also give 0/7.
  - Result: "No chapter list online for this edition, so chapters use your file names." This took 51.9 s, and the 4th candidate was skipped by the 45 s budget.
- **Gaps of about 1.85 s:** passes only through the relaxed gate (strict 0/7), after 26.5 s.
- **Gaps of about 2.5 s:** passes on the strict gate in 14 s.

### Cause
1. **Absolute floors in the confidence gate.** `Zr` needs `d ≥ minPause` (2.0 s strict, 1.5 s relaxed) before it looks at the pause relative to its surroundings.
   - Clean, edited productions have short sentence pauses (about 0.8 s) and chapter gaps of only 1.3–1.9 s.
   - In those productions the chapter gap is clearly the stand-out pause in its window: about 1.7× the median and about 1.5× the next-longest pause. It still fails the absolute floor.
2. **Pauses are decoded again for every candidate and every gate pass.** `p()` calls `detectPauses` for each candidate and for the relaxed retry, about 6,700 s of audio each time, with no cache. With 4 or more candidates this runs past the 45 s `Ln` budget, and later candidates are never tried.

### Fix
1. **Add a prominence test, OR'd with the current test, in both gate passes (strict and relaxed).** A snapped pause `p` counts as confident if the current `Zr` rule passes, OR all of these hold:
   - `p.d ≥ 0.9 s`
   - `p.d ≥ gate.medianRatio × median(d of pauses within the snap window)`
   - `p.d ≥ 1.25 × (longest other pause within ±90 s of p.t)`, or no other pause is within ±90 s
   - Keep everything else the same: the 80% snapped rule, the 20 s spacing, `confidentRatio`, monotonic order, chapter 1 pinned to 0, the generic/descriptive ordering, transplant, links and wording.
2. **Decode pauses once per lookup.**
   - Build the union of windows for every candidate. Use the largest span that any gate uses: ±max(60 s, 2.5% of total).
   - Call `detectPauses` once and pass the same pause list to every candidate and gate pass.
   - If the budget runs out partway, use the pauses decoded so far for all remaining candidates, instead of returning null for them.
3. **When it truly fails, nothing changes.** If no candidate passes, keep the honest results: breaks-only "No chapter names found online." (with the X) or the file-names line.

## Tests
Fixture: `FIX-60-fixtures/clean-narration.json`. It contains a neutral-titled descriptive edition (credits plus 8 body chapters) and three pause sets measured by the app's detector:
- `clean_gap14`: chapter gaps 1.3–1.55 s.
- `clean_gap18`: chapter gaps about 1.85 s.
- `busy_gap3`: noisy narration with 3 s gaps.

Each set has `totalSeconds`, `fileDurations` and `truthStarts`. `busy_gap3.truthStarts` omits the 0 start.

1. **Status text:** while pause matching runs, the lookup line shows "Searching online for chapter names". The bundle no longer contains "Matching chapters to pauses".
2. **Failure line:** a breaks-only match renders `.lookup-mark.miss` (not `.check`) and the text "No chapter names found online." With `namesUnreachable`, it is followed by "Couldn't reach Audible for chapter names. Try again". Success lines still render `.check`.
3. **Prominence pass, clean_gap14:** placement with the strict gate returns 8 chapters. Each body start is within 2 s of `truthStarts`, and chapter 1 is at 0. Confident should be about 6/7 or more.
4. **clean_gap18:** passes on the strict gate (before this fix it passed only on the relaxed gate).
5. **Negatives on clean narration:**
   - The edition's chapter offsets shifted by +700 s, and by −1500 s, return null on both gates.
   - 200 seeded random 7-break placements: none accepted on either gate.
6. **Regressions:**
   - `busy_gap3` true placement passes, as it does today.
   - The FIX-52 unrelated-edition mock (4 chapters at 0/5/10/3610 s on 3-file speech) still returns null.
   - The generic and descriptive tests from FIX-57 and FIX-58 are unchanged.
7. **Single decode:** with 4 candidates (1 descriptive, 3 generic) that all fail, `detectPauses` is called exactly once, and every candidate is evaluated (none skipped by the budget).
8. **End-to-end with a stubbed detector returning clean_gap14:**
   - The result is "Chapter names found on Audible." with the descriptive titles.
   - The link is a US product link when the descriptive edition is US, otherwise an audible.com search, per FIX-57.
9. **Code check:** there are no title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-59) pass.
