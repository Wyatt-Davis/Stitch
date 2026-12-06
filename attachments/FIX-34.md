# FIX-34: Chapter list polish

1. Once files are added, add a "Chapters" section header above the list, styled like the other section headers.
2. Rename "+ Add more" to "+ Add more files".
3. Remove the underline from "+ Add more files" and "Edit" (and from Delete All) in every state: hover and focus too. Keep a visible focus ring for keyboard users.
4. Add more vertical space between the "+ Add more files" / Edit row and the "Drag to reorder." hint (about 12px).
5. In edit mode, the order on the right is: [Delete All] [✓ Done], with Delete All on the left of the check.
6. Bring back the drag handle: a six-dot grip icon (SVG) on the left of every chapter row, in both normal and edit mode, with cursor: grab.
7. Below the list, the order is: first the Audible line ("✓ Chapter names found on Audible (wrong chapter names?)", or the ✗ failure line), then the stats line ("19 chapters · 11h 48m · 340 MB") directly beneath it. Don't show the Audible line anywhere else.
8. The wrong-link input placeholder reads exactly "Paste a new Audible link".
9. Rename the "Other covers" label to "Covers".

Keep all existing tests passing and update any that check these strings. Change nothing else.
