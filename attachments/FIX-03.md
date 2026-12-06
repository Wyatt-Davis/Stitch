# FIX-03: Drag-to-reorder must use the real row spacing and auto-scroll

**Bug:** dragging a chapter by its handle lands on the wrong slot.
- Rows are 64 px apart (55 px row plus a 9 px gap), but the drop math and the shift animation assume 48 px.
- Dragging row 1 down exactly 3 rows drops it at position 5 instead of 4. A 1000 px drag lands at position 22 instead of about 16.
- During the drag, the other rows slide by 48 px, which doesn't match the gaps.
- In a long list (the 456 px scroll box, more than 12 chapters), the list never auto-scrolls, so you can't drag a chapter to a slot you can't see.

**Change:**
- On pointerdown, measure the row pitch from the DOM: the distance between the top of row i and the top of row i+1, falling back to the row's height plus the gap. Use it in place of 48 in both the target-index calculation and the translateY shift of the other rows.
- Include the list's scroll position in the drag offset: offset = pointer delta + (scrollTop now − scrollTop at start).
- When the pointer is within 40 px of the top or bottom edge of the scroll box during a drag, auto-scroll it (about 8–16 px per frame, faster near the edge).
- Keyboard reorder is already correct. Leave it alone.

**Tests:**
- Dragging by k × pitch moves the row exactly k slots, for k = 1, 3 and 10, at 1280 and 390 widths.
- Holding the pointer at the bottom edge of a 60-row list scrolls it and lets the row drop at index 40 or later.

Add tests. Change nothing else.
