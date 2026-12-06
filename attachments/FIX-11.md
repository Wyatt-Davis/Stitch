# FIX-11: Lock book details while stitching, and clean up after Cancel

**Bug:**
- While a book is stitching, the Title, Author and Narrator fields (and the cover controls) stay editable, but changes don't reach the file.
  - Repro: set the title to "Original Title", click Stitch It, then change the title to "Edited While Making".
  - The Done screen shows "Edited While Making" above "Original Title.m4b". The file's title tag is "Original Title", and Recent books saves "Original Title".
- Cancel leaves the partial temp file (`bindery-tmp/*.payload`, several MB) in OPFS until the next page load.

**Change:**
- While stitching, disable the Title, Author and Narrator inputs, + Add narrator, the cover change and remove buttons, cover drops and the Other covers thumbnails. Re-enable them on Cancel, error or Start over.
- On the Done screen, show the title and author that were actually written to the file, not the live field values.
- On Cancel, dispose the partial output so its OPFS temp file is deleted right away.

**Tests:**
- The fields are disabled during stitching and re-enabled after Cancel.
- The Done screen's title equals the title tag in the file.
- After Cancel, `bindery-tmp` is empty.

Add tests. Change nothing else.
