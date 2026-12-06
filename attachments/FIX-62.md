# FIX-62: Stop busy narration from passing the timing gate, and cap memory on long decodes

Apply this on top of FIX-61 (live build main-PljUMkya.js). Nothing here may depend on a particular book, author, narrator, publisher or ASIN. Fixture titles are neutral.

## Problem 1: random placements pass on busy narration
**Repro.** Use a recording with busy narration: many pauses of 1.5–3 s spread throughout, and no stand-out chapter pauses. Give it an edition whose chapter times are random but whose count and runtime match. Both timing gates (`Yr` strict, `Xr` relaxed) accept, and the line says "Chapter names found on Audible." with breaks in the wrong places. Every predicted time has some long-enough pause within ±span, so ≥80% snap and enough of them look confident.

**Why.** On a true match, each snapped pause sits a similar distance from its predicted time, because pacing drift changes slowly. On a false match, the snapped pauses land anywhere within the ±span window, so the offsets scatter.

### Fix: offset-consistency check (both gates)
After the existing checks pass in the placement routine:
1. For each chapter that snapped, `off = snappedT − predictedT`, where `predictedT` is `startOffsetMs/1000 × T/R`, the same value used for snapping.
2. `m = median(off)`.
3. `band = max(90 s, 0.3 × o)`, where `o = max(60, T × spanRatio)` is the gate's existing span.
4. Count the offsets with `|off − m| ≤ band`. If that count is less than `ceil(0.8 × number snapped)`, the gate fails.
5. Apply this to the strict gate and the relaxed gate alike. Nothing else changes: thresholds, snapping, the prominence rule, count-match, and the breaks-only and transplant paths all stay as they are.

### Offline results (reference implementation, FIX-60 clean-narration fixture plus busy corpus)
| Case | Before | After |
|---|---|---|
| Busy narration, random placements, strict gate accepted | 123 / 200 | 8 / 200 |
| Busy narration, random placements, relaxed gate accepted | 200 / 200 | 13 / 200 |
| Busy narration, true placements | placed (strict) | placed (strict) |
| clean_gap14 true | placed, 6/7 confident | placed, 6/7 confident |
| clean_gap18 true | placed | placed |
| Clean narration, random placements | 0 accepted | 0 accepted |
| True placements shifted by a constant | – | all rejected |

**Known trade-off.** If an edition's drift against the recording varies by more than about 90–130 s across more than 1 in 5 chapters, timing placement now fails. On clean audio, FIX-61 count-match can still rescue those cases.

## Problem 2: renderer crash on long recordings
**Repro.** Use a recording of about 2.5 h in 3 MP3 files of about 49 min each, with no matching edition (FIX-52 setup). The lookup runs count-match's whole-recording decode (about 43 s). Then click "Find chapter breaks". The tab's renderer crashed in 3 of 3 runs. Its memory reached about 2.5 GB while about 3.5 GB was free on the machine.

**Why.** `Fn` decodes up to `Mi` = 600 s per chunk to stereo float PCM: about 210 MB, plus the mixed and filtered copies made by `Dn`/`En` and the WASM decoder heap. Count-match decodes the whole recording, and so does "Find chapter breaks" on recordings over 2 h. Garbage collection does not keep up, so peak memory grows with length.

### Fix (generic)
1. Lower the chunk size used by `Fn` for whole-recording scans (count-match and the breaks-only scan) from 600 s to 120 s or less. Keep the per-chunk dB threshold computed over a rolling 600 s of RMS values, so detection results stay the same.
2. Convert each chunk to 8 kHz mono RMS straight away. Do not keep the left, right, mixed or filtered arrays after `wn` has run; null them out before the next chunk.
3. Reuse a single decoder for the whole scan (`resetSync` between chunks) and free it when the scan ends. Do not create a new decoder per lookup step.
4. Cache the pauses from the lookup's whole-recording scan (keyed by file set). "Find chapter breaks" then reuses them instead of decoding again.

## Tests
1. **Busy random rejected.** For a busy-narration fixture with 200 random placements of the right count and runtime, the strict gate accepts at most 5% and the relaxed gate at most 10%.
2. **Busy true kept.** The same fixture with the true placements is still placed by the strict gate.
3. **Clean unchanged.** clean_gap14, clean_gap18 and clean_gap25 place exactly as in FIX-61, and FIX-61 count-match tests still pass.
4. **Shifted rejected.** Applying a constant offset larger than the span to the true placements is rejected.
5. **Drift tolerated.** True placements plus a linear drift of up to 60 s over the book are still accepted.
6. **Memory.** For a 2.5 h, 3-file MP3 fixture, a lookup followed by "Find chapter breaks" completes without a crash. Peak JS heap plus WASM memory during the scan stays under 800 MB, measured with `performance.measureUserAgentSpecificMemory` or a heap snapshot in the test harness.
7. **Same pauses.** The 120 s chunked scan returns the same pauses (t within 0.05 s, d within 0.05 s) as the 600 s scan on the clean and busy fixtures.
8. **Code check.** There are no title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-61) pass.
