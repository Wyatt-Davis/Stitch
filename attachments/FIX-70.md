# FIX-70: lookup misses an exact Audible copy with plain chapter names; narrator autofill; author/narrator split

Assumes HOTFIX-71 and FIX-69 are live. Every rule here is generic, with nothing specific to one book. Fixtures are in `FIX-70-fixtures/`.

## 1. Why "A Head Full of Ghosts" said "No chapter names found online."

Traced on the real file (`real-headfull.json`):

- **Tags:** TIT2/TALB "A Head Full Of Ghosts", TPE2 "Paul Tremblay", and no TPE1. The author already falls back to album-artist, so the author is "Paul Tremblay". **The search query is fine:** "A Head Full Of Ghosts Paul Tremblay".
- **Search:** the relay returns B00V3YBQV4 first in us (529 min, Joy Osmanski) and B01N9F5L32 in uk. Hoopla `/alt` returns no editions.
- **Timing:** the file is 31,758.08 s and Audible is 31,757.65 s, so the gap is 0.43 s against a tolerance of 31.8 s. The match is exact and not shifted.
- **Chapter check on the real audio:** all 32 Audible starts sit on the file's own pauses (`silencedetect` −45 dB, 0.7 s):
  - Chapters 1–26 and End Credits all land on 1.6–3.6 s pauses.
  - Epigraph is 2.9 s before a 4.6 s pause, inside the opening-credits music.
  - No offset or snapping is needed. This is the same recording.
- **Cause:** Audible's titles are "Opening Credits, Epigraph, Part One, Chapter 1 … Chapter 26, Part Two/Three, End Credits".
  - The generic-names test `li()` scores 26 of 30 as "digit", which is at least 80 %, so the edition counts as **generic**.
  - With no named peer edition to borrow from, the lookup returns `Yi()`: Audible's breaks, Stitch's renumbered names, and `breaksOnly: true`.
  - `breaksOnly` renders "No chapter names found online." with no narrator (`Yi` sets `narrator: ''`).
  - So the right edition was found and then thrown away as "unnamed".

## 2. Fix: use the matched edition's own titles

1. When the Audible edition that passed the timing check (`Tr` and `wr` ok, same edition) has generic titles, and no named peer donor (`Ji`) exists, return it as a normal match:
   - its own titles verbatim, including Opening/End Credits and Part lines, exactly as the named path keeps them;
   - `listed: true`, `breaksOnly` not set;
   - narrator per section 4.
2. The same applies wherever `Yi(e, chapters)` is built from Audible chapters: in the auto lookup's generic-donor path, the adjusted (`Vi`) path, and the Hoopla-generic path.
   - Exception: when the book has 2 or more files and the files' own titles are real names (`li(fileTitles) === false` and every file title is non-empty), keep the current behaviour (the files' names on Audible's breaks).
   - A single file's title never counts as chapter names.
3. Named peers still win: if `Ji` finds an edition with real names and a matching count, borrow them as today.
4. Status line: the existing "Chapter names found online." line with "online" linked to the Audible page. With the timing exact, there's no suffix.

## 3. Lookups with a missing author (generic gap found while tracing)

`ya()` returns before searching when the author is empty (`if (!t || !n) return { match: null }`), so books tagged with only a title never get a lookup. Fix:
1. If the author is empty, search by title alone, in all regions.
2. Accept a candidate only if all of these hold:
   - its normalised title equals the book title (`X()` or the existing `Zr` rule);
   - it is unabridged (not `Yr`);
   - its runtime passes `br()` (exact band only, no FIX-69 band B);
   - its chapters pass `wr`.
3. If candidates with different author sets pass, pick the one with the smallest runtime gap, but only when it is at least 60 s closer than the next one. Otherwise there is no match.
4. On a match, fill the empty Author field from `product.authors` joined with ", " (author source `audible`, overwritten only while the field is empty or still holds that autofill).

Composer is **not** added as an author fallback. In audiobook rips TCOM usually holds the narrator (Stitch already reads it as the narrator in `ce()`), and the title-only search covers books with no author.

## 4. Narrator autofill from the online source

1. Every accepted match carries `narrators: string[]` (all of them) and `narrator = narrators.join(', ')`:
   - auto lookup: `product.narrators`;
   - pasted Audible link: the audnex `/books/{asin}` `narrators[].name`, fetched in parallel with chapters on every accepted path. That covers the exact path, the isAccurate path and the band-B/FIX-69 path, not only the different-length path. If that fetch fails, apply the chapters and leave the narrator alone;
   - Hoopla: `edition.narrators`.
2. `Ia()` change: fill when the narrator source is `none`, `tags` or `audible`. **Never when it is `user`.** So a tag-derived narrator is replaced by the online one, and anything the user typed stays.
3. Opening the field after an autofill shows the value. "+ Add narrator" isn't shown when a narrator is filled.
4. Undoing or replacing the online match (`La()`) restores the previous tag value when the source was `tags`, rather than clearing it. Keep that tag value in a ref.

## 5. Author/narrator split from tags (Remains: TPE1 "Kazuo Ishiguro/Simon Prebble")

1. **Read every value of a text frame.** ID3v2.4 separates values with NUL. `G()` currently stops at the first NUL, so keep all values. For ID3v2.3, split TPE1, TPE2 and TCOM on "/" (with or without spaces around it).
2. **Narrator labels:** before any use, strip a leading label from TCOM, TPE1/TPE2 values and comment lines: `^(narrated by|narrator|read by|reader|performed by)\s*[:.\-–—]*\s*` (dots of any length).
   - A value that had a label is a narrator.
   - Comment lines are scanned per line for `^(Narrator|Narrated by|Read by|Reader)[\s.:]+(.+)$`, in addition to the existing in-text "read by X".
3. **Assignment**, for multi-value artist (or album-artist when artist is empty):
   - If a labelled narrator was found (step 2, the bracketed `T` regex, or a comment), values equal to it go to the narrator and the rest stay authors (joined with ", ").
   - Otherwise the first value is the author and the remaining values are the narrator (the common "Author/Narrator" rip convention), with narrator source `tags`.
4. When an online match is accepted, reconcile: values found in `match.authors` are authors and values in `match.narrators` are narrators (case- and space-insensitive). The author field is only rewritten if it still holds the tag-derived value.
5. The search query uses the split author (Remains → "The Remains of the Day Kazuo Ishiguro"), so the author check `ei()` sees the real author.

## Acceptance

**Real files** (`real_headfull/`, `real_remains/`, `real_slowhorses/`), live and in the build tests:
1. **A Head Full of Ghosts, no link:**
   - status "Chapter names found online." (check icon, "online" links to the B00V3YBQV4 page);
   - 32 chapters titled and timed as `real-headfull.json → expected.chapters` (±0.05 s);
   - Narrator "Joy Osmanski" filled; Author "Paul Tremblay".
   - Make succeeds, and `ffprobe -show_chapters` lists 32.
2. **A Head Full of Ghosts, pasted link** `https://www.audible.com/pd/A-Head-Full-of-Ghosts-Audiobook/B00V3YBQV4?...` (with tracking params): same chapters, and Narrator "Joy Osmanski".
3. A Head Full of Ghosts with "Jane Smith" typed in Narrator before the lookup or link: it stays "Jane Smith".
4. **Remains:**
   - Author "Kazuo Ishiguro" and Narrator "Simon Prebble" (from tags) at load;
   - chapters still come from the markers (8, Prologue at 38:53), unchanged from FIX-66.
5. **Slow Horses:**
   - Narrator "Sean Barrett" at load (the TCOM label is stripped; before this fix the field held "Narrator..................Sean Barrett"), Author "Mick Herron".
   - After pasting B0CP4HLN95: chapters per FIX-69, and Narrator still "Sean Barrett" (source `audible`).
6. Every existing book that previously showed "Chapter names found online." shows the same chapters as before. Run the existing lookup regression suite.

**Unit tests** (`tags.json`; the synthetic rows are unit-only):
7. `tags.json` remains/slowhorses/headfull rows produce the expected author, narrator and source.
8. Synthetic rows:
   - "Neil Gaiman/Terry Pratchett" + "Read by Stephen Briggs" → authors "Neil Gaiman, Terry Pratchett", narrator "Stephen Briggs";
   - v2.4 NUL values → split;
   - "Jane Doe / John Roe" → split;
   - TCOM "Read by: Simon Prebble" → narrator;
   - online reconcile row.
9. Generic edition with an exact timing match and no named peer → match with Audible's titles, `breaksOnly` false. Generic edition with 2+ files whose titles are real names → files' titles kept.
10. Empty author with an exact-title, exact-runtime candidate → match, and the author field is filled. Two candidates within 60 s of each other → no match. Title mismatch → no match.
11. `Ia`:
    - source `tags` + online "A, B" → "A, B" (audible);
    - source `user` → unchanged;
    - `La` after replacing tags → the tag value is restored.
