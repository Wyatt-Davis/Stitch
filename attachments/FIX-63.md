# FIX-63: Require agreement between editions before trusting a timing placement

Apply this on top of FIX-62 (live build main-CDMF5Fj6.js). Nothing here may depend on a particular book, author, narrator, publisher or ASIN. Fixture titles are neutral.

## Problem
On busy narration, the FIX-62 timing gate still accepts a wrong placement about 4% of the time per edition at the strict gate (`Z`) and 8% at the relaxed gate (`fi`). One lookup tries several editions, so those chances add up. In live QA, 1 of 3 random-chapter runs on a busy 8.2 h, 10-file recording was accepted. A generic edition was placed by `yi` → `_i` (strict) and borrowed names through `Ui`. The line read "Chapter names found on Audible (from another edition)." with wrong breaks.

The audio alone cannot fix this. On the busy fixture, the true chapter gaps (about 3 s) are no longer than the scene breaks. The pause score for the true placement (21.6) is within the range of the same placement shifted by 2–5 spans (18.1–21.9), and the same holds for random placements. Any stricter pause rule would also reject the true busy placement, which must keep working.

## Signal to use
Real editions of the same book have nearly the same chapter proportions, because the text is the same. For example, three editions of one 8-chapter book differ by a median of 0.0003–0.0024 of total runtime. Unrelated or wrong chapter lists do not agree: two random 8-chapter lists agree only 0.55% of the time at the threshold below.

## Fix: cross-edition agreement (timing-gate paths only)
1. **Proportions.** For each candidate edition, after the existing credits, intro and outro filtering and `_r` merging, take the body chapter starts `p_i = startOffsetMs / runtimeLengthMs`.
2. **Agreement.** Two editions agree if they have the same body count `K ≥ 2` and `median_i |p_i − p'_i| ≤ 0.02`.
3. **Rule.** When an edition is accepted by `_i` (strict or relaxed) on the timing path:
   - That covers the descriptive loops, the generic loop at `for (let t of r) { if (!t.generic) continue; … }`, and the same gate where it is used in the other lookup function.
   - If at least one other candidate edition (any region, generic or not) has the same body count, the accepted edition must agree with at least one of them. Otherwise, treat it as not placed and continue with the next candidate, as if `_i` had returned null.
   - If no other candidate has the same body count, nothing changes.
4. **Unchanged:** the exact-runtime path (`wr`/`Cr`), the chapters-equal-files path (`gi`), the off-by-one path (`vi`), FIX-61 count-match, Hoopla, user-pasted links, and "Find chapter breaks". Thresholds, snapping, prominence and the FIX-62 offset check also stay the same.

## Tests
1. **Busy random rejected.** For the busy-narration fixture, give 4 editions (1 descriptive with 10 rows including credits, and 3 generic with 8) independent random body starts (uniform 4–96%) and real runtimes. Over 200 seeds, at most 1% end in a timing placement. Before this fix, the expected rate is about 15–25%.
2. **Busy true kept.** The same fixture with real, agreeing proportions across all 4 editions is still placed with the descriptive names.
3. **Clean unchanged.** clean_gap14, clean_gap18 and clean_gap25 with real editions are placed exactly as in FIX-62.
4. **Single edition unchanged.** With only one candidate edition, results equal FIX-62.
5. **One edition disagrees.** 3 agreeing editions plus 1 random one with the same count: if the random one passes the gate first, it is rejected and an agreeing one is placed.
6. **Count-match unaffected.** FIX-61 count-match tests still pass, including when all editions have random timings.
7. **Code check.** There are no title, author, narrator or ASIN literals outside test fixtures.

## Offline reference
- Pause score (sum of snapped d) at shift 0 compared with shifts of ±2…±5 spans on the busy fixture: true 21.6 against 18.1–21.9; accepted random placements 19.4–22.9 against 15.3–25.0. The audio does not distinguish them, so the fix uses edition agreement instead.
- Agreement of real editions of an 8-chapter book (median |Δp|): 0.0003, 0.0021, 0.0024. Random pairs at ≤ 0.02 agree 0.55% of the time.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-62) pass.
