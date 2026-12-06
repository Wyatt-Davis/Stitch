# FIX-36: Chapter lookup returns wrong or no names (region, file order, title match)

Three P1/P2 bugs in the Audible chapter lookup, all reproduced on the live site on 2026-11-23.

## Bug 1 (P1): non-US editions always fail
Every Audnexus chapter request made by the automatic lookup omits the region. Examples are the tier-1 loop, the tier-2 fetch, and the `rr()` helper that calls `${audnexUrl}/books/${asin}/chapters`. Audnexus defaults to `us` and returns 404 `REGION_UNAVAILABLE` for an ASIN sold only in the UK, CA or AU store. Stitch then shows "Audible has no chapter list for this book." Only the pasted-link path (`lr()`) sends `?region=`.
- **Repro:** 8 files totalling 425.2 min, tagged "The Remains of the Day" / Kazuo Ishiguro / narrator Dominic West. The UK edition is B008PTT3N8, runtime 25,511,578 ms. The requests are `/books/B008PTT3N8/chapters`, B07BDQP3RF and B00FEZ3UAI, and all three return 404. Pasting `https://www.audible.co.uk/pd/B008PTT3N8` works.
- **Also:** "It" by Stephen King picks the UK ASIN B01H0JQSGS, which returns 404, then shows the wrong message.
- **Fix:** every Audnexus call (chapters and book or cover) must send `?region=<the region the candidate came from>`. Use `us|uk|ca|au|de|fr` (Audnexus uses `uk` for audible.co.uk). Key the chapter cache by `asin+region`.

## Bug 2 (P1): files in the wrong order still get tier-1 names
The tier-1 boundary check `xn(fileDurations, chapterStarts)` returns `true` whenever the number of files differs from the number of chapters. So for The Buried Giant (17 files, 19 chapters) the check never runs.
- **Repro:** swap files 02 and 03 (names and track tags). Stitch shows "✓ Chapter names found on Audible" and writes 19 Audible chapters, but "Chapter Two" now points at Chapter Three's audio and the Chapter Three marker lands mid-file.
- **Fix:** in tier 1, after the length check passes, check that the file boundaries line up with the markers:
  - Let `fileStarts` be the cumulative decoded start of each file after the first. Let `markers` be the folded Audnexus starts, shifted by the brand intro when `shifted` is set.
  - **Aligned book:** if at least 80% of `fileStarts` are within `2 s + 0.02% × position` of some marker, the book is file-aligned. Then **every** file start must be within that tolerance of a marker, or tier 1 fails for this candidate. Swapped or missing files fail this way.
  - **Unaligned book:** if fewer than 80% align (library or CD rips split at arbitrary points), require instead that at least 80% of markers have a pause of at least 1.5 s within ±2 s. Use the same pause list tier 2 uses. If neither condition holds, try the next candidate, then tier 2.
  - The tolerance grows with position because per-file MP3 padding adds up. A 46-file, 5-hour book drifted 5.9 s at the last file and wrongly fell to tier 2.

## Bug 3 (P2): title prefix match picks the wrong book and stops at one candidate
`Gn()` keeps only the text before the first ":", "—", "–" or " - ". So "Dune: The Road to Dune" (UK B09M4BJSH8) and "Dune: Mentats of Dune" both normalize to "dune". `Yn()` then returns the single closest-runtime candidate. For a 22-min "Dune" that's B09M4BJSH8, which is UK-only (Bug 1), returns 404 and gives "Audible has no chapter list for this book". The right message is "Found the book, but its chapters didn't line up with your files."
- **Fix (tier-2 candidate selection):**
  1. Compare the **full** normalized title first. Strip "(Unabridged)", "(Abridged)" only for the comparison, "Book N", and a leading the/a/an. Accept the colon-prefix match only if no full-title match exists, and only if the remote subtitle field is empty.
  2. Never treat abridged and unabridged as the same edition. Skip candidates with `format === "abridged"` unless the user's title says abridged.
  3. Return a ranked list (narrator match, then closest runtime), not one item. Try candidates in order until one has chapters. Classify the final failure from all attempts:
     - any chapters fetched but not aligned → `misaligned`;
     - all 404 → `no-chapters`;
     - any network error → `offline`.

## Bug 4 (P3): Audnexus garbage response is reported as "no chapter list"
A 200 response with non-JSON body is reported as "no chapter list". Treat it as `offline` ("Couldn't reach Audible. Add a link or try again."). A relay 200 with a non-JSON body also says "Couldn't find this book"; treat that as `offline` too.

## Acceptance tests (add as unit tests with recorded fixtures)
1. UK-only edition: products from the uk region only (B008PTT3N8, 425 min, Dominic West). The Audnexus mock returns 404 without `region=uk` and chapters with it. Expect tier 1 with 8 names, and the request URL contains `region=uk`.
2. Buried Giant real data (17 files, B00RDN62Z4): in order, expect tier 1 with 19 chapters (FIX-35 test stays green). With files 2 and 3 swapped, expect not tier 1; expect tier 2 or fallback and never the 19 Audible starts. With file 16 removed, expect not tier 1.
3. Drift: 46 files whose cumulative starts drift linearly to +5.9 s at 17,718 s against 46 Audnexus markers. Expect tier 1 with no "different edition" note.
4. Unaligned rip: 3 files of 3 h with arbitrary split points, and pauses of at least 1.5 s at 90% of the markers. Expect tier 1.
5. "Dune", 22 min, 3 files. The candidates are B002V1OF70 "Dune" (1262 min, us, chapters ok) and B09M4BJSH8 "Dune: The Road to Dune" (878 min, uk). Expect B002V1OF70 to be chosen, tier 2 to fail, and the message "Found the book, but its chapters didn't line up with your files. Add a link to your edition."
6. Abridged-only result for unabridged files: expect no match.
7. Audnexus 200 `<html>`: expect "Couldn't reach Audible. Add a link or try again."

Keep all existing tests passing. Change nothing else.
