# FIX-14: Focus after removing a chapter, and no stray cover after removing all

**Bug:**
- Removing a chapter with the keyboard (focus the × and press Enter) moves focus to `<body>`, so keyboard and screen-reader users lose their place.
- Removing every chapter returns to the drop zone with "Cover added. Add the MP3s." and the embedded art of the files that were just removed.

**Change:**
- After removing a row, move focus to the × of the row that took its place, or the previous row's × if it was the last one. If the list is now empty, focus the drop zone.
- When the last chapter is removed, also clear any cover that came from those files' embedded art, or was auto-picked from loose images dropped with them. Keep a cover the user chose explicitly (picker or drop onto the cover slot) and show "Cover added. Add the MP3s." only in that case.

**Tests:**
- After removing row 2 of 5 with the keyboard, focus is on the new row 2's ×.
- After removing all rows of happy-path, no cover is shown.
- An explicitly picked cover survives removing all rows.

Add tests. Change nothing else.
