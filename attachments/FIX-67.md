# FIX-67: Status-line wording, buttons and the "online" source link

Apply on top of FIX-66 (live main-BLYEmIqu.js). This is UI and wording only; lookup, matching, durations and markers logic don't change. Everything is generic: no title, author, narrator or ASIN literals.

Icon components: **check** = `svg.lookup-mark.check`, **X** = `svg.lookup-mark.miss`. "Add a link" always means the existing `button.link` that opens the add-link field (handler `Z`, or `di` on the result screen), disabled while making.

## Changes
| # | State (code) | Today | New text | Icon | Buttons/links |
|---|---|---|---|---|---|
| 1 | `match.origin === 'markers'` (FIX-65) | "Chapters from your files' chapter markers." | **Chapter names found in the files.** | check | Add a link |
| 2 | `match.countMatched` (`go()` / `va`) | "Chapter names found online (from another edition, matched by chapter count)." | **Chapter names found online.** The word "online" is `<a class="link" href={Ti.href} target="_blank" rel="noopener noreferrer">`; it is plain text when `Ti?.href` is null. Keep the existing title/aria-label (`Ti.label`). | check | (wrong chapter names?) |
| 3 | `match.origin === 'files'` (`da`) | "No chapter list online for this edition, so chapters use your file names." + Add a link + Find chapter breaks | **No chapter names found online.** | X | Add a link + **Split at silences** (the renamed "Find chapter breaks", same `mi()` handler, shown under the same `offerBreaks` condition as today) |
| 4 | failure `not-found` (`ho()` default branch) | "Couldn't find this book on Audible." + Add a link + "to the right book." | **No chapter names found online.** | X | Add a link (drop the trailing "to the right book.") |
| 5 | Result screen, `chapterSource === 'files'` (`.encode-fallback`) | "Chapters didn't line up, so Stitch used one chapter per file." + Add a link + "to your edition." | **No chapter names found online.** | X | Add a link (`di`; drop "to your edition.") |
| 6 | Lookup skipped (`Si.length > 0 && gr(...)`, `.lookup-skipped`) | "Want Audible chapter names?" + Add a link | **Search online for chapter names** (the whole phrase is a `button.link`) | none | the phrase button, then Add a link; when `F.edited` is true, also `<span class="lookup-alt">(replaces your edits)</span>` after the phrase button. See the behaviour below. |
| 7 | `match.breaksOnly` line (`ha`, `namesUnreachable`) | "No chapter names found online." Add a link [+ "Couldn't reach Audible for chapter names." Try again] | **No chapter names found online.** | X | Add a link only. Remove the "Try again" button (`li`) and its sentence, so this text never shows a Try again button anywhere. |
| 8 | `match.origin === 'recording'` (`fa`) | "Chapters placed at pauses in your recording." + Add a link | **Chapters split at long silences in the audio.** | check (unchanged) | Add a link (unchanged) |

Constants: `da`, the not-found text, the result-screen text and `ha` all render the one shared string `No chapter names found online.` Define it once.

### Row 6 behaviour ("Search online for chapter names")
This state is shown when the automatic lookup was **skipped**: the user edited titles, title or author is empty, or the file titles already look like real chapter names (`gr()` is true). No search has run yet, so the line offers the search rather than claiming a result. Clicking the phrase:
1. If title and author are both set, run the online lookup now, ignoring the skip gate, with the normal "Searching online for chapter names" progress. Then show the normal result line for whatever came back:
   - On a match: the matching found line (for example "Chapter names found online." with "online" linked, or "Chapter names found on Audible."), with the names applied. If the user had edited titles, the names replace the edits, and Undo restores the edits.
   - On no match or failure: row 7's line (X, "No chapter names found online.", Add a link, plus Split at silences when `offerBreaks`).
2. If title or author is empty, open the add-link field, as "Add a link" does.

There is no "Use them" button and no "Chapter names found." text in this state. The existing `F.offer` line ("Chapter names found. Use them (replaces your edits)") is a different state and stays unchanged.

### Pause detection
It stays reachable. "Find chapter breaks" is renamed **Split at silences**, keeps its `mi()` handler and its `offerBreaks` condition, and appears after "Add a link" on "No chapter names found online." wherever that line comes from the file-name fallback (row 3). After it runs, the line reads "Chapters split at long silences in the audio." with a check and Add a link (row 8). Other "No chapter names found online." variants (rows 4, 5, 7) show Split at silences only if their state already has `offerBreaks`; don't add new entry points.

### Unchanged
- "Chapter names found on Audible/Hoopla." lines and their suffixes
- "(wrong chapter names?)" rules (FIX-64)
- the misaligned line
- "Audible has no chapter list for this book."
- the offline line "Couldn't reach Audible. Add a link or try again."
- "Chapter names found. Use them (replaces your edits)" (the existing `F.offer` line)
- invalid link and wrong-book messages

## Tests (each: exact text, icon class, buttons present and absent)
1. **Markers** (any parts carrying OverDrive MediaMarkers): "Chapter names found in the files." · `lookup-mark check` · exactly one button "Add a link", which opens the field. No "(wrong chapter names?)". The old text is absent.
2. **Count-matched** (mock a count-matched edition):
   - "Chapter names found online." · `check` · "online" is an `<a>` with `href === Ti.href`, `target="_blank"` and `rel="noopener noreferrer"` · "(wrong chapter names?)" present.
   - With `Ti.href` null, "online" is a text node (no `<a>`).
   - The text "matched by chapter count" is absent.
3. **Files fallback** (no edition, `origin: 'files'`):
   - With `offerBreaks` true: "No chapter names found online." · `miss` · buttons "Add a link" and "Split at silences", in that order.
   - With `offerBreaks` false: only "Add a link".
   - "chapters use your file names" and "Find chapter breaks" are absent in both cases.
   - Clicking "Split at silences" runs pause detection (the same `mi()` path as before); see test 3b.
3b. **After Split at silences:** "Chapters split at long silences in the audio." · `check` · "Add a link", which opens the field. No "(wrong chapter names?)". "Chapters placed at pauses" is absent.
4. **Not found** (`failure: 'not-found'`): "No chapter names found online." · `miss` · "Add a link". "Couldn't find this book on Audible" and "to the right book." are absent.
5. **Result screen** (made with `chapterSource === 'files'`): `.encode-fallback` reads "No chapter names found online." · `miss` · "Add a link" opens the field. "Chapters didn't line up" and "to your edition." are absent.
6. **Skipped lookup** (generic book, files titled like real chapters, title and author set):
   - The line shows a button "Search online for chapter names", then "Add a link", with no icon. There is no "(replaces your edits)", no "Use them", no "Chapter names found." and no "Want Audible chapter names?".
   - After editing a title, "(replaces your edits)" appears after the phrase button.
   - Click with a mock count-matched result: "Searching online for chapter names" progress, then "Chapter names found online." with "online" linked to `Ti.href` and a check. The names are applied, and Undo restores the previous titles.
   - Click with a mock Audible exact match: "Chapter names found on Audible.", check.
   - Click with a mock miss: "No chapter names found online." · `miss` · Add a link, with no Try again.
   - With the author empty, clicking opens the add-link field and makes no network request.
7. **Names unreachable** (`breaksOnly` + `namesUnreachable`, for example relay 503): "No chapter names found online." · `miss` · "Add a link" only. No "Try again" and no "Couldn't reach Audible for chapter names." anywhere on the page.
8. **Global:**
   - The rendered DOM never contains a "Try again" button next to "No chapter names found online.".
   - No "Find chapter breaks", "Want Audible chapter names?" or "Chapters placed at pauses" text appears in any state.
   - The string "No chapter names found online." is defined once in the source.
9. **Regression:** the FIX-50 to FIX-66 suites pass, updated only for the strings above. The real-files manifest (FIX-66) still gives 8 chapters and 8h 8m.
10. **Code check:** no title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
All tests pass.
