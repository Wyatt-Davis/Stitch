# FIX-38: Removing one Audible chapter deletes a whole file (P1, data loss)

## Bug
When chapter names come from Audible and the chapters don't map one-to-one to files, Remove deletes the whole source MP3 behind a row, plus every other chapter in that file. Example: The Buried Giant has 19 Audible chapters from 17 files.
- **Repro:**
  1. Load The Buried Giant (17 MP3s). The list shows 19 rows: "Opening Credits", "Chapter One" and so on.
  2. Click Edit, then "Remove chapter 1" on "Opening Credits" (0:13).
- **Actual:** the list drops to **16** rows, from "11h 48m · 340 MB" to "10h 56m · 315 MB". All of file 1 is gone (Opening Credits, Chapter One and 52 min of audio). Every Audible name is lost, and the line switches to "Found the book, but its chapters didn't line up". Only the 5-second Undo toast saves the user.

## Expected behavior
A row is a chapter, not necessarily a file. Removing a row must never delete audio the user didn't point at.
- **One-to-one rows** (one row is exactly one file): Remove deletes that file, as now.
- **Rows inside a multi-chapter file** (Audible tier-1 or tier-2b markers): Remove deletes **only the chapter marker**. Its audio merges into the previous chapter, or into the next one when it's the first row.
  - The total duration, size and file count stay the same.
  - The other Audible names stay, and the ✓ line stays.
  - The toast says "Chapter marker removed. Undo".
- Set `aria-label` so screen readers hear what will happen: "Remove chapter marker N" for a marker, "Remove chapter N" for a file.
- Delete All keeps its current behavior (clears everything, "Cleared. Undo").

## Acceptance tests
1. Buried Giant tier 1, remove "Opening Credits": 18 rows, the first named "Chapter One" and starting at 0:00. The total stays 11h 48m and the output has 18 chapters with a duration of 42,520.48 s.
2. Remove "End Credits" (inside file 17): 18 rows, and "Chapter Seventeen" runs to the end.
3. Remove a middle chapter: the previous chapter's length grows by the removed length.
4. Plain one-file-per-row book: Remove still deletes the file (existing tests).
5. Undo restores the exact previous rows and names.

Keep all existing tests passing. Change nothing else.
