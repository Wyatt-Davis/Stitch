# FIX-01: Recent books must keep a real copy of each finished M4B

**Bug:** a Recent books entry can't be downloaded after a refresh, after Start over, or after the tab is closed. The download fails ("File wasn't available") and the app shows nothing.

**Repro:**
1. Stitch any book.
2. Click Start over, or reload the page.
3. Open Menu, then Recent books, then Download. It fails.

Reading the stored record's `blob` throws `NotFoundError`.

**Cause:** the save to IndexedDB (`stitch-recent` / `books`) stores the finished book's `File`, which is only a handle onto the temporary OPFS file `bindery-tmp/<id>.payload`. That temp file is deleted when the book is disposed (Start over or pagehide) and by the orphan cleanup on the next load. IndexedDB keeps only the reference, so the bytes are gone.

**Change:**
- When saving to Recent books, store an independent copy of the bytes, never the OPFS-backed File. Either option works, as long as the copy outlives `bindery-tmp` cleanup:
  - Copy the bytes into a new Blob (`new Blob([await file.arrayBuffer()], {type:'audio/mp4'})`, or read in chunks for large books) and put that in IndexedDB.
  - Or stream the file into a persistent OPFS folder such as `stitch-recent/<id>.m4b` that orphan cleanup never touches. Store the name in IndexedDB, and delete the file when the entry is deleted or evicted.
- After saving, read the stored copy back (size check). If that fails, show the existing "Couldn't save this book on this device." note.
- If a Recent Download can't read its blob, show "This book is no longer available on this device." in the dialog and remove the entry. Don't fail silently.
- The "N MB on this device" total must count only entries that are actually readable.

**Tests:**
- Save, then dispose the temp book (Start over and reload), then the Recent blob reads back with the full size and its bytes equal the original download.
- Evicting the 6th book deletes its stored copy.
- An unreadable entry shows the message and is removed.

Add tests. Change nothing else.
