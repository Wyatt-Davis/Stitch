# FIX-56: Audible search fallback has empty keywords on same-edition matches

Apply this **on top of FIX-55** (live build `app-B-MD4ERn.js`). Minified names (`hr`, `yr`, `vr`) are from that build and are only there to help you find the code. Fix only this, add the tests, and change nothing else.

## Repro (verified live 2026-11-24)
Same-edition Audible match whose ASIN fails validation (relay product `asin: "12345"`, title "Dune", author "Frank Herbert"; Audnexus returns matching chapters). The source line links:

`https://www.audible.com/search?keywords=&ipRedirectOverride=true` (empty search)

Expected: `https://www.audible.com/search?keywords=Dune%20Frank%20Herbert&ipRedirectOverride=true`

## Cause
The same-edition "Chapter names found on Audible." branch calls `hr(I.match.asin, I.match.region)` with no third argument, so the fallback builds `keywords` from an empty title and author. Only the `listed === false` branch passes `{ title, author }`.
The misaligned line's "the book" link calls `hr(n.asin, n.region, { title: n.title })`, which has no author.

## Fix
Every `hr()` call passes `{ title: match.title || bookTitle, author: bookAuthor }`: the same-edition branch, the misaligned "the book" link, and any other caller. Make the third argument required, and if title and author are both empty, render plain text (no link) instead of an empty search.

## Tests
- Same-edition match with ASIN `"12345"` gives the href `https://www.audible.com/search?keywords=Dune%20Frank%20Herbert&ipRedirectOverride=true`.
- Misaligned line with an invalid ASIN gives the same search URL, title + author.
- Empty title and author with an invalid ASIN: no `<a>`, plain "Audible".
- DOM: no rendered href contains `keywords=&` or ends in `keywords=`.
- Regression: valid ASINs unchanged (`https://www.audible.com/pd/B00RDN62Z4?ipRedirectOverride=true` for Buried Giant).

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-55) pass.
