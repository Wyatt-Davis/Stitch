# FIX-37: Lookup never runs for common file titles, and there's no way to add a link

## Bug 1 (P1): no lookup and no link when track titles aren't exactly "Chapter N"
The automatic lookup runs only when every chapter name matches `^chapter\s+\d+$` or `^\d+$` (`_n()` used by `fr()`). Real files are often titled "Track 01", "Part 1", "Kapitel 1", "HP1 Part 1", "Hitchhikers Guide 1", "Disc 1 Track 3" or "<Book title> 01". For all of these Stitch makes no relay request and shows **nothing**: no ✓, no ✗, and no "Add a link". The user has no way to get chapter names.
- **Repro:** these sets all show an empty lookup line and make zero relay calls:
  - 19 files titled "HP1 Part N" (album "Harry Potter and the Sorcerer's Stone", Jim Dale);
  - 18 titled "Track N";
  - 36 titled "Hitchhikers Guide N";
  - 46 titled "Kapitel N" (album "Der Vorleser").
- **Retitled check:** the same audio retitled "<Album> (NN of MM)" matches correctly: HP1 Dale tier 1 with 19 names, Hitchhiker tier 1 with 36, Der Vorleser 46.
- **Fix:** treat a name as generic, so the lookup may replace it, when it matches any of the following after removing the book title, the author and "(NN of MM)":
  - empty or digits only;
  - `(chapter|track|part|disc|cd|side|tape|kapitel|teil|chapitre|partie|capítulo|capitulo|parte|hoofdstuk|rozdział|глава)\s*[\divxlc]+` with an optional "disc N" prefix, case-insensitive;
  - a short constant prefix (≤ 24 chars) followed by a number, when every file shares that prefix and only the number changes. That covers "HP1 Part 1…19" and "Hitchhikers Guide 1…36".

  Keep the current rule that names a user typed (edited) are never replaced.

## Bug 2 (P1): no link prompt when no lookup ran
When the lookup is skipped, show a dim line in the same slot. Skipped means no author, names aren't generic, or the user edited names. The line reads: "Want Audible chapter names? **Add a link**". It opens the same link input. This keeps Wyatt's rule that the user can always supply the right book.

## Bug 3 (P2): renaming one chapter before the lookup lands cancels it silently
Rename row 2 while "Looking up chapter names…" is showing (relay delayed 5 s). The rename is kept, but the lookup result is thrown away and the line ends empty. The other 9 rows stay "Chapter N" with no message.
- **Fix:** when the lookup lands, apply Audible names to every row the user hasn't renamed, keep renamed rows, and show the normal ✓ line. This applies only when the chapter structure is unchanged, i.e. tier 1 or tier 2a one-name-per-file. If the match would change the row structure, as with a 19-chapters-from-17-files match, keep the user's rows and show: "Chapter names found. **Use them**" (replaces your edits).

## Bug 4 (P2): title and author prefill
- "Hitchhiker's Guide to the Galaxy, The (Unabridged)" is kept as is. The title field and the output `©nam`/`©alb` should read "The Hitchhiker's Guide to the Galaxy". Strip trailing "(Unabridged)", "[Unabridged]", "(Abridged)" and "- Unabridged" first, then move a trailing ", The/A/An" to the front.
- Files with no tags get the literal value "Untitled" in the Title input instead of a placeholder, and no lookup runs.
  - **Fix:** use the parent folder name when there are no album or title tags. Parse "Title - Author" or "Author - Title" when the folder name contains " - ", using the side that looks like a person's name ("J.R.R. Tolkien") as the author.
  - Otherwise leave Title empty with placeholder "Untitled", and still write "Untitled" in the file if it stays empty.
  - **Repro:** folder "The Hobbit - J.R.R. Tolkien" holding `01.mp3`…`05.mp3` with no tags. Expected: Title "The Hobbit", Author "J.R.R. Tolkien", and the lookup runs. Live result: Title "Untitled", Author empty, no lookup.

## Acceptance tests
1. 18 files titled "Track 1…18" with album and author tags: relay called, names replaced on match.
2. "Kapitel 1…46", "Part 1…17", "Disc 2 Track 03" style, and the shared prefix "HP1 Part 1…19": each counts as generic.
3. Distinct real titles ("The Boy Who Lived", "Ep 1: News" with differing text): not generic, no automatic lookup, and the "Want Audible chapter names? Add a link" line shows.
4. Rename row 2, then the lookup lands with tier 1 and one name per file: row 2 keeps the user's text, the other rows get Audible names, and the ✓ line shows.
5. Title tag "X, The (Unabridged)" gives the field value "The X".
6. The tag-less folder "The Hobbit - J.R.R. Tolkien" gives Title "The Hobbit", Author "J.R.R. Tolkien" and the relay query `The Hobbit J.R.R. Tolkien`.

Keep all existing tests passing. Change nothing else.
