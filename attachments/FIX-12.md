# FIX-12: Safe output filenames for long, emoji, and dot-leading titles

**Bug:**
- The title is cut with `slice(0, 200)` on UTF-16 code units:
  - A title of 199 letters followed by "🎧" produces a filename containing "�", because the emoji's surrogate pair is split.
  - A 300-character "Ä" title produces a 404-byte name, which is over the 255-byte filesystem limit, and loses " - Author" entirely.
- A title starting with "." (".hidden title") is shown as ".hidden title - Author.m4b". Safari would save it as a hidden file, while Chrome silently strips the dot, so the name shown and the name saved differ.

**Change, in the output filename function:**
- Strip leading and trailing dots and spaces from the title and from the author.
- Truncate by Unicode code points (better, by grapheme clusters via `Intl.Segmenter` when available), never by code units.
- Keep the full name under 180 UTF-8 bytes including " - Author.m4b": shorten the title first, keep the author whole up to 60 bytes, then cut at a word boundary if one is within 20 characters.
- Use exactly this name both on the Done screen and for the download.

**Tests:**
- No lone surrogates or U+FFFD in any output name.
- The 300×"Ä" title keeps " - Auth" and stays ≤ 180 bytes.
- ".hidden title." becomes "hidden title - Auth.m4b".
- Existing sanitizer cases (`/ \ : * ? " < > |`, newlines) are unchanged.

Add tests. Change nothing else.
