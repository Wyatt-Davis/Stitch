# FIX-47: A series prefix in the title stops the Audible lookup

Reproduced on the live site (bundle `app-CDG8Jw5W.js`, FIX-44) on 2026-11-24. Fix it, add the tests, and change nothing else.

## 1. "Series, Book N: Title" album tags find nothing (P3)
- **Repro:** 3 MP3s tagged album "The Stormlight Archive, Book 2: Words of Radiance", artist "Brandon Sanderson" (corpus `qa/bh3/corpus/t7_series`). Title fills in as the album tag.
- **Actual:** relay is queried with `The Stormlight Archive, Book 2: Words of Radiance Brandon Sanderson` in us/uk/ca/au, then the title alone, both empty. Line: "Couldn't find this book on Audible. Add a link to the right book."
- **Expected:** the book is found. Querying `Words of Radiance Brandon Sanderson` returns B00HWF0MHW "Words of Radiance" (subtitle "Book Two of the Stormlight Archive", 2,895 min). With these short test files the result is then "Found the book, but its chapters didn't line up…", which is correct; with the real edition it would match.
- **Cause:** `ar()` (prettified ~line 3297) only tries `${title} ${author}` and then `title`. Audible titles never include the series prefix, so the relay's search misses.
- **Fix:** when both searches return no candidates, and the title matches a series pattern, retry once with the cleaned title and the author, then apply the existing title and author checks to the cleaned title:
  - `^(.+?),?\s*(Book|Volume|Vol\.?|Part|#)\s*\d+\s*[:\-–—]\s*(.+)$` → group 3 ("The Stormlight Archive, Book 2: Words of Radiance" → "Words of Radiance").
  - `^(.+?)\s*\d+\s*[:\-–—]\s*(.+)$` only when group 1 is 3+ words (e.g. "Dune Chronicles 1 - Dune" → "Dune").
  - Also drop a trailing `(Unabridged)`, `[Unabridged]`, `(Book N)` or `(Series Name, Book N)`.
  - The Title field the user sees and the file's title tag are not changed.
  - At most one extra round of relay calls (4 requests). No retry when the user pasted a link.
- **Tests (recorded relay fixtures):**
  - Title "The Stormlight Archive, Book 2: Words of Radiance", author "Brandon Sanderson": the third query is `Words of Radiance Brandon Sanderson`, B00HWF0MHW is a candidate, and the failure is not `none`.
  - "Dune: The Road to Dune" is not cleaned (no series word or number), so it keeps excluding "Dune".
  - A title with no prefix makes exactly the same relay calls as today.

## Acceptance
Each test above passes, and all existing tests pass.
