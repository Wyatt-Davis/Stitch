# FIX-09: File intake must handle duplicates and ignored drops, and show rejects in a clear order

**Bug:**
1. Adding the same files again (+ Add more or a second drop) silently doubles the book: 5 chapters become 10, interleaved Chapter 1, Chapter 1, Chapter 2…
2. Files dropped or picked while a book is being stitched, or on the Done screen, are thrown away with no feedback.
3. Dropping a folder with no usable files (only .txt or .pdf) does nothing and shows no message.
4. Rejected files ("This isn't an MP3", "This file is empty") appear at their raw drop position among the sorted chapters. For example, `07_text_renamed.mp3` sits between "Good 1" and "Good 3".

**Change:**
1. Skip incoming audio files that are already in the list, matched by relative path + size + lastModified (or by name + size when there's no path). Announce "Skipped N files already in the list." in the live region and as a brief note under the list.
2. While stitching, a drop or pick shows a brief note: "Wait for this book to finish, or cancel it, before adding files." On the Done screen, treat a drop or pick as starting a new book: do exactly what Start over does, then load the files. If the current book hasn't been downloaded and isn't saved in Recent books, ask "Start a new book? This one hasn't been downloaded." first.
3. If nothing usable was found, show "No MP3s found in that folder." (or "…in those files.") in the empty state.
4. Show all rejected rows together after the valid chapters, sorted by name. Keep their messages and their × buttons.

**Tests:**
- Adding happy-path twice gives 5 chapters plus the skipped note.
- A drop during stitching shows the note and doesn't change the list.
- A drop on the Done screen starts a new book with the new files.
- A folder of only .txt and .pdf shows "No MP3s found".
- In the broken fixture, the rejects are listed after the 6 valid chapters.

Add tests. Change nothing else.
