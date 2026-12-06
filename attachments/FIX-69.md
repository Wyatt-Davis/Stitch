# FIX-69: Accept pasted links to the same recording despite edition-length differences, and map chapters by chained pause snapping

Apply on top of FIX-68's Enter and clear-field changes, which are assumed live. This spec replaces FIX-68 section 1, which was never sent. Everything is generic: no title, author, narrator or ASIN literals outside test fixtures. Validated on a real 10-file CD rip; the data is in `FIX-69-fixtures/real-slowhorses.json`, with no audio.

## What the real files show
- 10 MP3s, 64 kbps CBR mono with no Xing header and no embedded chapters. Album tag `[Slough House 01] - Slow Horses`, artist `Mick Herron`, narrator in the TCOM and COMM tags.
- Stitch's FIX-66 frame count gives **35,165.14 s (9h 46m 5s)**, which matches the ffmpeg decoded sample count. ffprobe's estimate is 35,000.8 s, about 17 s per file too short, so don't use ffprobe-style estimates anywhere.
- The pasted Audible listing has runtime 35,066.14 s, brand intro 1.5 s, outro 3.2 s, 23 chapters, the same narrator, and a long marketing subtitle. The gap is **99.0 s (0.28 %)**.
- **It is the same recording.** All 21 real chapter starts land on 2.2–6.9 s silences. In this book the 99th-percentile silence is 2.5 s. The offset grows by about 10 s per file, which is extra silence and announcements at each disc boundary. Proportional scaling alone is off by up to ±28 s (Chapter 19).

## Why the link was rejected (FIX-64 source, run on these tags)
1. `br(35165.1, 35066.1, 1.5, 3.2)` fails: the tolerance is `yr` = max(3 s, 0.1 %) = 35.2 s, so `lengthMismatch` is true.
2. The title check `ni('[Slough House 01] - Slow Horses', 'Slow Horses', <subtitle>)` returns false. It also returns false for "Slow Horses (Slough House 1)" and "Slow Horses: Slough House, Book 1", and true only for a bare "Slow Horses". So `failure: 'different-book'`, and the message quoted the durations.
3. A third failure would follow even with a matching title. The paste path doesn't pass `pauses` to `yi()`. Its pause-free branch then matches 0 of 22 chapters and returns null. The chapter count (23) isn't the file count ±1, so the result would be "That edition's chapters didn't line up". The pause-gated `_i()` also demands at least 20 s between consecutive starts. This book has "Part One…" 5.6 s before "Chapter 2", and "Part Two…" 5.3 s before "Chapter 10", so `_i()` can never accept it.

## Rule
`gap = |filesTotal − (runtime − brandIntro − brandOutro)|`, and `T = max(600 s, 5 % of filesTotal)`.

| Band | Condition | Behaviour |
|---|---|---|
| A | `br()` passes | Unchanged: exact chapter times. |
| B | gap ≤ T | Not rejected on duration. Rejected only if the **loose title check** fails, or if the titles pass but the authors clearly differ (no shared name token between the files' author and Audible's authors, when both are known). Otherwise accepted and mapped with **chained snapping**. |
| C | gap > T | Today's behaviour: strict title check → "different book" message using the duration wording; otherwise try the existing adjusted mapping. |

For these files, gap/T = 99/1758 = 5.6 % of the allowance, comfortably inside band B. Ten disc boundaries alone added about 100 s, which is why there's a floor rather than a pure percentage.

**Loose title check.**
1. Remove bracketed groups `(…)` or `[…]` that contain a digit or the words series, book, vol, volume or unabridged.
2. Trim leftover leading or trailing separators (`-`, `–`, `—`, `:`, `,`).
3. Then pass if any of these holds:
   - the strict `ni()` passes;
   - `qr(fileTitle) === qr(audibleTitle)`, allowed even when Audible has a subtitle;
   - every token of the shorter normalised title appears in the longer one, with at least one token. Reuse the `ei()` token-set logic.
4. An empty file title passes.

Expected results: `[Slough House 01] - Slow Horses`, "Slough House 01 - Slow Horses" and "Slow Horses (Slough House Thriller 1)" all pass against "Slow Horses". "Dead Lions" fails.

**Band B rejection message:** `That link is a different book ("<Audible title>" on Audible; your files are "<file title>").` Truncate each title at 60 characters with "…". Durations are never quoted in band B.

## Chapter mapping in band B (chained snapping)
Input: the Audible chapters after `vr()` (which merges chapters under 5 s). `k = filesTotal / (runtime − intro − outro)`. Pauses come from the existing detector (`detectPauses`/`Zn`) on the included files. Request windows of ±30 s around each estimate, sequentially or in one batch around the proportional estimates widened to ±45 s. Keep the existing 45 s deadline per window set.

Steps:
1. The first chapter starts at 0.
2. For chapter *i* > 0, `estimate = start[i−1] + (a[i] − a[i−1]) × k`, where `a` is the Audible start with the brand intro removed for i = 1. Using the previous mapped start, rather than scaling from zero, absorbs the per-file drift.
3. Candidates are pauses whose end (speech onset) is within ±30 s of `estimate`, at least 1.5 s long, and later than `start[i−1] + 1 s`.
4. If there's a candidate, `start[i]` is the onset of the longest one (the closer one on a tie). Otherwise `start[i] = estimate`, and the chapter counts as unsnapped.
5. If `a[i] − a[i−1] < 20 s` (a part title followed by its first chapter), don't snap. Use `start[i−1] + (a[i] − a[i−1]) × k`, so both chapters survive.
6. Accept the mapping if at least 70 % of chapters that are 20 s or more apart snapped. Mark it `adjusted: true` (line suffix "(different edition, timing adjusted)"). Otherwise still apply it, but mark it `approximate: true` ("(timing may be approximate)"). A link the user pasted for the right book is never discarded because of the mapping.
7. Chapters that land at or past `filesTotal − 1 s` are dropped.

The pause-gated auto-lookup (`_i`, FIX-60 to FIX-63) is unchanged. This mapping is used only for links the user pastes.

## Tests
These use the real-files fixture `FIX-69-fixtures/real-slowhorses.json`: per-file durations and tags, the recorded Audnexus book and chapters, pauses near each chapter, and the expected starts. Unit tests inject `fixture.pauses` as the detector output. Live tests load the real MP3s.
1. **Duration.** The inspector on the 10 real files gives a total within 0.1 s of 35,165.137, and the UI shows 9h 46m.
2. **Accepted.** With file title `[Slough House 01] - Slow Horses`, author "Mick Herron" and the recorded Audible response, the paste is accepted in band B. There is no "different book" error and no "didn't line up" error. The line shows "Chapter names found on Audible" plus "(different edition, timing adjusted)".
3. **Mapping.** 23 chapters, unchanged titles, each start within ±1.5 s of `expected.chapters[].startSeconds`. Selected expected starts:
   - Opening Credits 0
   - Chapter 1 20.5
   - Part One: Slough House 978.3
   - Chapter 2 984.0
   - Chapter 3 4305.7
   - Chapter 10 16705.2
   - Chapter 13 23302.8
   - Chapter 19 34335.5
   - End Credits 35134.4

   The starts strictly increase, and at least 18 of the 20 eligible chapters (those 20 s or more after the previous one) are snapped; the reference run snapped all 20.
4. **Title variants.** Each of these is accepted: "Slow Horses", "Slow Horses (Slough House Thriller 1)", "Slough House 01 - Slow Horses", "Slow Horses: Slough House, Book 1".
5. **Rejected in band B.** File title "Dead Lions", same author and durations: rejected with `That link is a different book ("Slow Horses" on Audible; your files are "Dead Lions").`, and the field is cleared (FIX-68). Matching title but author "Someone Else": rejected.
6. **Band C.** The same files against a recorded listing whose runtime differs by more than 1758 s, with a different title: rejected with the duration wording.
7. **Boundary.** filesTotal 3600 s: gap 599 s is band B, 601 s is band C. filesTotal 36,000 s: 1799 s is band B, 1801 s is band C.
8. **Live (real files).** Load the 10 MP3s, paste the listing URL with its tracking query string, and press Enter. The chapter list matches test 3 within ±1.5 s, the total is 9h 46m, and the exported M4B's `ffprobe -show_chapters` starts are within ±1.5 s of test 3.
9. **Regression.** All earlier suites pass, including the real Remains files (markers, 8 chapters, 8h 8m) and the bg, bguk, bggen and badasin link tests.
10. **Code check.** No title, author, narrator or ASIN literals outside fixtures.

## Acceptance
All tests pass.
