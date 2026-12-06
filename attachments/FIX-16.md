# FIX-16: Metadata leftovers

**Bug:**
- Every output M4B carries the iTunes encoder tag `©too` = "Bindery" (ffprobe shows `encoder=Bindery`), left over from the old project name.
- When the Author field is left blank, the file is still tagged `©ART` and `aART` = "Unknown Author", text the user never entered.

**Change:**
- Write `©too` = "Stitch".
- Search the user-visible code and metadata for any remaining "Bindery" (not internal identifiers) and rename those to "Stitch".
- When Author is blank, omit `©ART` and `aART` entirely. The filename already omits the author in that case.

**Tests:**
- ffprobe shows `encoder=Stitch` and no "Bindery" anywhere in the file's metadata.
- With a blank author, the output has no artist or album_artist tags.

Add tests. Change nothing else.
