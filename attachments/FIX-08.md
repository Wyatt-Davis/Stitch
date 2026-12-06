# FIX-08: Chapter titles must keep real chapter numbers

**Bug:**
- Files named `Chapter 1 of 17.mp3`, `Chapter 2 of 17.mp3`, `Chapter 9 of 17.mp3`, `Chapter 17 of 17.mp3` (a partial set) get the titles "Part 1, Part 2, Part 3, Part 4…", so "Chapter 9" is labelled "Part 4". Stripping the "of 17" counter leaves the same word, "Chapter", for every file, and the identical-titles fallback then renumbers them all.
- In a folder named `0, 00, 000, 1, 01, 001, 2, 0010`, every file becomes "Part N" except `0010`, which keeps "0010".
- With no tags, "Epilogue.mp3" sorts first and "Prologue.mp3" last.
- A Mac filename containing a backslash (`06 back\slash.mp3`) is titled "slash", because `\` is treated as a folder separator.

**Change:**
- When removing an "N of M" or "(N of M)" counter leaves only a generic word (Chapter, Part, Track, Book, Disc, Section, Episode) or nothing, keep the word and its own number: "Chapter 9". Use "Part N", numbered by position, only when there's no number at all.
- If the titles end up purely numeric, apply one rule to all of them: either every one becomes "Part N", or every one keeps its number.
- In filename-based ordering (no usable track tags), sort these words before everything else: Prologue, Intro, Introduction, Foreword, Preface, Opening Credits. Sort these after everything else: Epilogue, Afterword, Acknowledgments, Credits, End Credits, Outro. Within those groups, keep the natural sort.
- Treat only `/` as a path separator for files from folder drops and pickers (`webkitRelativePath` and `entry.fullPath`). Never split a bare filename on `\`.

**Tests:**
- The 1, 2, 3, 9, 10, 11, 17 "of 17" set gives Chapter 1, 2, 3, 9, 10, 11, 17, in that order.
- The zeros set gets consistent titles.
- Prologue comes first and Epilogue last.
- `06 back\slash.mp3` is titled "back\slash".

Add tests. Change nothing else.
