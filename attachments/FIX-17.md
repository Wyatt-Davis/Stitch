# FIX-17: Small polish

1. **"This may take a while on this computer."** shows on every book when the slower encoder is used, even a 100-second book that finishes in 2 seconds. Show it only when the total length is over 30 minutes.
2. **Recent books → Delete** removes a book instantly and permanently. Replace the row with "Deleted. Undo" for 5 seconds, and delete for real only when that runs out or the dialog closes.
3. **Empty Recent books** shows "No finished books yet." and also "0 B on this device". Hide the size line when the list is empty.

**Tests:**
- No note for a 2-minute book, and the note appears for a 1-hour book.
- Undo within 5 s keeps the book after a reload, and no undo removes it.
- The empty list shows no size line.

Add tests. Change nothing else.
