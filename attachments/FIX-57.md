# FIX-57: Remains still gets generic "Chapter 1–8" under "Chapter names found on Audible", and links to a broken audible.ca page

Apply this **on top of FIX-56** (live build `app-Bc4Wb-pB.js`). Minified names (`vi`, `p`, `f`, `Xr`, `Rr`, `qr`, `Wr`, `mi`, `fi`, `yr`, `hr`, `Yr`) are from that build and are only there to help you find the code. Fix all four parts, add the tests, and change nothing else.

## Repro (Wyatt, 2026-11-25, real Simon Prebble / Tantor MP3s, from the US)
- **Result:** "Chapter names found on Audible." with rows "Chapter 1" … "Chapter 8" (the Dominic West edition).
- **Link:** `https://www.audible.ca/pd/B07BDQP3RF?ipRedirectOverride=true`. In his Chrome this shows Audible's "Whoops. We're not sure what happened, but something went wrong." page.
- **Box reproduction:** I built a stand-in with his 10-file layout (file sizes from his upload → 2,361 / 3,020 / 2,242 / 2,572 / 3,627 / 3,482 / 3,284 / 3,007 / 3,703 / 2,058 s, total 29,580 s = Tantor's 8 h 13 min). It gets the Smith names when Audnexus answers fast. When the Audnexus chapters request for the Smith edition (`0593209699`, us) is delayed by 8 s, the live app shows exactly his result: West "Chapter 1–8", "Chapter names found on Audible.", and a foreign `/pd/` link (co.uk in my run, .ca in his). With a 4 s delay it still gets Smith.

**Audible candidates for this book (relay + Audnexus):**

| ASIN | Store | Narrator | Runtime | Chapters |
|---|---|---|---|---|
| 0593209699 | us | Nicholas Guy Smith | 33,812 s | Opening Credits, "Prologue: July 1956: Darlington Hall" … "Chapter 7: Day Six - Evening: Weymouth", End Credits (8 named) |
| B008PTT3N8 | uk | Dominic West | 25,512 s | "Chapter 1" … "Chapter 8" |
| B07BDQP3RF | ca | Dominic West | 25,511 s | "Chapter 1" … "Chapter 8" |
| B00FEZ3UAI | au | Dominic West | 25,512 s | "Chapter 1" … "Chapter 8" |

## Root cause
1. **One 8 s timer for the whole lookup.**
   - `vi()` starts `setTimeout(() => s.abort(), timeoutMs = 8000)` once, and every Audnexus chapters request (`f` → `Xr`) uses that same `s.signal`.
   - The tier-2 loop in `p()` fetches candidates **one after another** in `Rr()` order, which is sorted only by runtime distance. West (Δ 68 min) comes before Smith (Δ 70 min), so the Smith request goes out last.
   - On a slower connection, or with an uncached Audnexus response, it starts or finishes after the 8 s mark, is aborted, and `Xr` returns `'error'`.
   - `f` caches that promise per ASIN and region, so the step-3 pause matcher (`mi`) also gets `'error'` and drops Smith from its candidates.
2. **Generic names presented as "found".**
   - With Smith gone, `mi` tries only the generic West editions. The pause snap succeeds, because the breaks really are at those pauses.
   - The FIX-52 name transplant needs Smith among the candidates, so it can't happen, and the line still says "Chapter names found on Audible."
3. **Foreign store link.**
   - The West candidate's region is uk, ca or au, so `yr`/`hr` builds `https://www.audible.<ca|co.uk|com.au>/pd/<ASIN>?ipRedirectOverride=true`.
   - Audible's non-US stores show their "Whoops" error page to US visitors even with the override (Wyatt's screenshot). From the box, these pages also return 503 "Whoops." intermittently.

## 1. Don't lose the descriptive edition (P1)
- **Per-request timeouts.** Replace the single lookup-wide abort timer with per-request timeouts: relay search 8 s, `/alt` 9 s, each Audnexus chapters request 10 s. The user's abort (`e.signal`) still cancels everything.
  - Keep an overall soft budget of 30 s for the whole lookup. When it runs out, finish with what you have; don't abort requests that are already running.
- **No cached failures.** Never cache an `'error'` result in `f`. On error, retry that ASIN once (after 1 s) before giving up. Cache only successes and `'missing'` (404 or empty chapters).
- **Parallel fetches.** Fetch every title-matched candidate's chapters **in parallel** (max 4 at a time), not one after another.
- **Candidate order.** In both the tier-2 loop and `mi`, order candidates by:
  1. descriptive names (not `Vr` generic)
  2. narrator match
  3. `region === 'us'`
  4. runtime distance

  Apply the same us-first tiebreak in `Rr()`, and in `Yr()` when products tie.
- **Tier 2 too.** The tier-2 direct mapping (`qr` → `Wr` when chapter count equals file count) gets the same descriptive-first order and the same transplant rule as `mi`. If the winner is generic and a descriptive edition has the same non-credit chapter count, use the descriptive titles.

## 2. Never claim names that weren't found (P1)
- If the final match's titles are generic (`Vr` true), or every title is just "Chapter N", **don't** show "Chapter names found on …".
- **Try the descriptive editions first.** Before accepting a generic match, run every descriptive candidate through the pause snap (`Gr` pause branch) with a relaxed gate for a different narrator's pacing:
  - window ±2.5% of the total (was 1.5%)
  - accept when ≥ 60% of the snapped chapters are confident (was 75%)
  - confident = `d ≥ 1.5 s` and `d ≥ 1.4 ×` the window median (was 2.0 s / 1.6×)

  On success, use those titles (link to that edition, see part 3).
- **If that still fails but the generic edition's breaks pass the normal gate:**
  - Keep those break positions.
  - Name the chapters from cleaned file names when they're descriptive (`An`/`Dn`); otherwise use "Chapter 1…N".
  - Show: **"Chapter breaks matched to pauses. No chapter names found online."**, followed by `Add a link`. No "found on" claim, no Audible link.
- **If nothing passes,** use the existing file-name fallback line (`No chapter list online for this edition, so chapters use your file names.`) and the "Find chapter breaks" rule, unchanged.
- If an Audnexus request for a descriptive candidate ultimately failed (error after the retry), don't silently fall back to a generic edition. Show the generic-breaks line above plus "Couldn't reach Audible for chapter names. Try again", and make "Try again" re-run the lookup.

## 3. Links: US store only (P1)
- An Audible product link (`/pd/<ASIN>?ipRedirectOverride=true`) is only ever built for `region === 'us'` with a valid ASIN.
- For a uk, ca or au edition, link `https://www.audible.com/search?keywords=<title> <author>&ipRedirectOverride=true` instead (title and author from FIX-56). Never link a foreign `/pd/` page. This applies to the source line, the misaligned line's "the book" link, and the "Add a link" result display.
- If the same title has a us edition among the candidates, prefer linking that us edition only when its titles are the ones shown (descriptive or transplant source). Otherwise use the audible.com search.
- Tooltip unchanged: "{title}, narrated by {narrator} (opens Audible)". For a search link, use "{title} by {author} (Audible search)".

## 4. Relay
No relay change needed.

## Tests (reproduce his case)
- **Fixture:** 10 files with durations `[2361, 3020, 2242, 2572, 3627, 3482, 3284, 3007, 3703, 2058]` s (total 29,580 s), title "The Remains of the Day", author "Kazuo Ishiguro". Pauses: 3.0 s at `[2410.07, 5395.29, 13636.97, 15473.47, 17241.09, 24562.56, 27311.43]` plus normal 0.7–1.3 s speech pauses. Relay products are as in the table above; Audnexus chapters are the real lists for those four ASINs.
- **Slow Smith (fake timers):** delay the `0593209699` chapters response by 9 s. Result: Smith titles ("Prologue: July 1956: Darlington Hall" …), link `https://www.audible.com/pd/0593209699?ipRedirectOverride=true`, and the West editions never chosen.
- **Smith errors once, then succeeds:** a 503 on the first request, 200 on the retry, gives Smith titles.
- **Smith always fails (503 ×2):** rows are not named from West without the honest line. The line contains "No chapter names found online" and "Couldn't reach Audible"; it doesn't contain "Chapter names found on"; it has no Audible link and offers "Try again".
- **Only generic editions exist (Smith removed from relay results):**
  - The line is "Chapter breaks matched to pauses. No chapter names found online."
  - Rows are "Chapter 1…8" at the West-snapped positions.
  - No `a[href*="audible"]`.
- **Different pacing:** Smith positions ±2% off and chapter pauses of 1.6 s against a 1.1 s median (fails the 75%/2.0 s gate, passes the relaxed one): Smith titles are shown.
- **Ordering (unit):** with candidates uk-West, ca-West, au-West and us-Smith all fetched, the attempt order is Smith first, and any tie between uk, ca and au comes after us.
- **Links (unit):**
  - `region 'ca'`, ASIN `B07BDQP3RF`, title "The Remains of the Day", author "Kazuo Ishiguro" → `https://www.audible.com/search?keywords=The%20Remains%20of%20the%20Day%20Kazuo%20Ishiguro&ipRedirectOverride=true`.
  - The same for uk and au.
  - `region 'us'` keeps `/pd/`.
- **DOM:** no rendered `href` contains `audible.ca`, `audible.co.uk` or `audible.com.au`.
- **Network:** the four Audnexus chapters requests start within 100 ms of each other (parallel), and none uses a signal aborted by an earlier request's timer.
- **Regression:**
  - Buried Giant: 19 chapters, link `https://www.audible.com/pd/B00RDN62Z4?ipRedirectOverride=true`.
  - The Remains stand-in (fast Audnexus) is unchanged: Smith names, Prologue at 0:00.
  - The FIX-56 search fallback has title and author.
  - Undo still works.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-56) pass.
