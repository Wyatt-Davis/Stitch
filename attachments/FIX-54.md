# FIX-54: Pin chapter 1 to 0:00 after dropped credits; add noreferrer to the same-edition Audible link

Apply this **on top of FIX-53** (live build `app-JR9TCLL5.js`). Minified names (`Br`, `Hr`, `Pr`, `fr`) are from that build and are only there to help you find the code. Fix both parts, add the tests, and change nothing else.

## Background (measured 2026-11-24 on stitch-m4b.grok.me)
Everything else in FIX-52/53 passed live: Smith names on the simulated Prebble set (all 7 boundaries correct), the confidence gate falling back to file names, the audible.ca link with `?ipRedirectOverride=true`, the not-found fallback with "Add a link" and "Find chapter breaks", the "Chapter names found on Audible/Hoopla." wording, and no "another edition" / "matched to pauses" text.

## 1. Chapter 1 still starts at 13 s (P2)
**Repro.** On a 10-file, 29,580 s Remains recording matched to pauses against the Smith edition (0593209699), chapter 1 "Prologue" shows 39:57 and every later start is right. So chapter 1 starts at the first pause (≈13.3 s), not 0:00. With the West edition (whose chapter 1 is at 0), chapter 1 correctly shows 40:10.
**Cause.** `Hr()` drops "Opening Credits" (`Pr`) before calling `Br()`. Smith's first remaining chapter, the Prologue, has `startOffsetMs` 18,992, which scales to ≈16.6 s. `Br()` pins index 0 only when `t === 0 && n <= 0.5`, so the Prologue gets snapped to the nearest pause instead.
**Fix.** In the pause branch of `Br()`, always set the first chapter's start to 0 (drop the `n <= 0.5` condition). Index 0 still doesn't count toward the 80% or confidence ratios. Apply the same rule in the no-`d` branch: the first output start is 0.

## 2. The same-edition Audible link has no `noreferrer` (P3)
**Repro.** On Buried Giant (a tier-1 same-edition match), the "Audible" link in "Chapter names found on Audible." has `rel="noopener"`. The other-edition, Hoopla and MusicBrainz links already have `rel="noopener noreferrer"`.
**Cause.** The `z.status === 'found' && z.match` branch of the lookup line still has `rel: 'noopener'`.
**Fix.** Use `rel: 'noopener noreferrer'` there. Every `target="_blank"` link in the app must carry both.

## Tests
- **Pin (unit):** remote chapters [Opening Credits 0, Prologue 18,992 ms, Chapter 1 2,759,714 ms, …] with a pause at 13.3 s: the first output chapter is "Prologue" at `startSeconds === 0`.
- **Pin (unit):** first remote chapter at 0 still gives 0 (no regression).
- **Links (DOM):** every rendered `a[target=_blank]` has a `rel` that contains both `noopener` and `noreferrer` (same-edition Audible, other-edition Audible, Hoopla, MusicBrainz, "the book" in the misaligned line).
- **Regression:** Buried Giant 19 chapters; the Remains pause-matched set keeps the Smith names and the link `https://www.audible.com/pd/0593209699`.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-53) pass.
