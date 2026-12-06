# FIX-52: Remains of the Day gets wrong chapter names and a dead link; file-name fallback unreachable

Apply this **on top of FIX-51** (live build `app-a2caQ3H2.js`). Minified names (`ni`, `Mr`, `Lr`, `Fr`, `ei`, `fr`, `Vn`) are from that build and are only there to help you find the code. Fix all five parts, add the tests, and change nothing else.

## Background (measured 2026-11-24 on stitch-m4b.grok.me)
- Wyatt's Simon Prebble/Tantor *Remains of the Day* (10 MP3s, 8 h 13 min) now shows: "Chapter names from another edition (link → https://www.audible.ca/pd/B07BDQP3RF) on Audible, matched to pauses in your recording." The names are "Chapter 1" … "Chapter 8" and the link opens the audible.com home page.
- **B07BDQP3RF** is a real audible.ca product: *The Remains of the Day*, read by **Dominic West** (Vintage Canada, 7 h 05 min). Its Audnexus chapters are literally "Chapter 1" … "Chapter 8". The Nicholas Guy Smith edition (0593209699, us, 9 h 23 min) has the descriptive names ("Prologue: July 1956: Darlington Hall" … "Chapter 7: Day Six - Evening: Weymouth"), 8 chapters too.
- Reproduced on a simulated Prebble set (10 files, 29,580 s, real speech, 3 s pauses at the true boundaries): the app picked West, so all names are generic. 6 of 7 boundaries landed exactly; chapter 3 snapped to a natural 4.1 s pause 539 s late; chapter 1 starts at 13.3 s, not 0.
- Everything else in FIX-50/51 verified fine: Buried Giant 19 chapters, drag, CD1/CD2 wrappers, phone block, ingest edge cases, M4B (AAC, chapters, 680×680 cover), portrait cover backdrop, "the book" link on us, logo padding, Hoopla source line, the two pause fixtures.

## 1. Wrong names: the generic-titled edition wins (P1)
**Cause.** `ni()` orders candidates with `Mr()`, which sorts only by `|runtimeMin×60 − totalSeconds|`. For 29,580 s: West 425 min → Δ 68 min, Smith 563 min → Δ 70 min. West is tried first, snaps, and wins, so its generic names are used.
**Fix.**
- Add `isGeneric(chapters)`: true when ≥ 80% of non-credit titles match `/^\s*(chapter|chap\.?|part|track|kapitel|chapitre|capítulo|section)?\s*[\divxlc]+\s*$/i` or are empty.
- In `ni()`, after building `c` (fetched candidates), sort by: descriptive names first, then narrator match (`X()`), then `region === 'us'`, then runtime Δ.
- **Name transplant:** if the winning edition is generic and another fetched edition (Audible or `/alt`) has the same non-credit chapter count and descriptive names, keep the winner's positions and take the titles from the descriptive one. The source line then names the edition the titles came from.

## 2. Low-confidence pause matches still "succeed" (P1)
**Cause.** `Fr`/`Lr` accepts any pause ≥ 0.7 s in the window. Ordinary speech has ~80 such pauses per 15-min window (simulated Prebble: median 1.25 s, p90 1.8 s), so ≥ 80% of chapters always snap. A mocked unrelated edition (4 chapters at 0/5/10/3610 s) "matched" a 3-file speech set and produced nonsense chapters.
**Fix.** After snapping, count a chapter as confident when its chosen pause has `d ≥ 2.0 s` **and** `d ≥ 1.6 × median(d of pauses in that window)`. Accept the match only if ≥ 75% of the snapped chapters are confident; otherwise try the next candidate, and finally fall to step 4 (file names + "Find chapter breaks"). Real chapter breaks pass easily (simulated: 2.95 s vs median 1.25 s = 2.4×; Buried Giant real breaks ≈ 3–4 s).

## 3. First chapter not pinned to 0 (P2)
**Cause.** Chapter 1 (start 0) gets a window too and snaps to the first pause (13.3 s in the Prebble sim, 39 s in the mock case), so the first 13 s fall before any chapter.
**Fix.** In `Lr`/`Fr`, never snap index 0; force `start = 0`. Exclude it from the 80% / confidence counts.

## 4. Source link: dead for non-US regions, raw-looking text (P2)
**Cause.** `fr(asin, region)` builds `https://www.audible.ca/pd/B07BDQP3RF`. Audible geo-redirects US visitors on audible.ca/.co.uk/.com.au to the audible.com home page (`?ipRedirectFrom=CA`), so the link looks invalid. Adding `?ipRedirectOverride=true` loads the real CA and UK product pages (checked with curl). The line also reads like a bare URL to the user.
**Fix.**
- `fr()`: for `region !== 'us'` append `?ipRedirectOverride=true`. Prefer us candidates when otherwise equal (part 1), so most links are .com.
- Link text is descriptive, never the URL: "Chapter names from **the Nicholas Guy Smith edition** on Audible, matched to pauses in your recording." Use `the {narrator} edition`, else `another edition`.
- If there's no ASIN/region (or no `url` for `/alt` sources), render plain text with no link.
- With a transplant (part 1), the line links the title source: "Chapter names from the Nicholas Guy Smith edition on Audible, placed using the Dominic West edition's timing, matched to pauses…" (keep it one sentence; short is fine).

## 5. File-name fallback and "Find chapter breaks" unreachable when the book isn't found (P2)
**Cause.** `ni()` returns `ei(e)` only when a pause attempt ran (`d` true). If no candidate passes title/author (`Mr` empty and no `/alt` editions), the lookup ends with "Couldn't find this book on Audible." The titles stay raw ("Part 01"), and there's no "Find chapter breaks", even for 3 files over 2 h (FIX-51 part 3 says step 4 always runs).
**Fix.** When steps 1–3 produce nothing (including not found at all), run `ei(e)`: title cleanup, the `ri` line "No chapter list online for this edition, so chapters use your file names.", and `offerBreaks` per the existing rule. Keep the "Add a link" affordance. "Find chapter breaks" itself works once shown (verified: 3×49 min tone set → eight 20:00 chapters at the silences).

## Tests
- **Ordering (unit):** candidates West (425 min, "Chapter 1–8", ca) and Smith (563 min, descriptive, us), total 29,580 s, both snap: result titles are Smith's, region us, link `https://www.audible.com/pd/0593209699`.
- **Transplant (unit):** only West snaps, and Smith is fetched with the same 8 chapters: positions from West, titles from Smith, and the line names Smith.
- **Confidence (unit):** pauses where every window's best `d` is 1.3 s with a median of 1.0 s → rejected → file-name fallback with `offerBreaks`. Planted 3 s pauses against a 1.25 s median → accepted.
- **Pin (unit):** first chapter start is exactly 0 for any snapped match.
- **Link (unit):** `fr('B07BDQP3RF','ca')` → `https://www.audible.ca/pd/B07BDQP3RF?ipRedirectOverride=true`; `fr(x,'us')` unchanged. The source-line anchor text never contains `http`. With a missing ASIN, there's no `<a>`.
- **Not found (integration, relay mocked empty, `/alt` empty):** 3 files "Part 01..03", 2 h 28 min → titles "Chapter 1..3", the `ri` line, and a "Find chapter breaks" button; clicking it finds the planted silences.
- **Regression:** Buried Giant 19 chapters on Audible tier 1; Hoopla same-edition line; FIX-51 pause fixtures (`pauses-64k-mono.mp3`, `pauses-32k-22k-lsf.mp3` → pauses at 22.25 s (2.5 s) and 43.25 s (1.0 s)).

## Acceptance
Each test above passes, and all existing tests (including FIX-50's and FIX-51's) pass.
