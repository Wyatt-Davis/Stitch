# FIX-32: Toolbar, Edit mode, and the wrong-link input

## 1. Layout of the chapter list
- Row above the list: put "+ Add more" on the left, directly above the "Drag to reorder" hint. Put "Edit" on the right.
- Move the stats line ("19 chapters · 11h 48m · 340 MB") to a row directly below the last chapter. Show it only there, nowhere else.

## 2. Edit mode (replaces Start over)
- Remove "Start over" and add an "Edit" text button in its place.
- Clicking Edit enters edit mode:
  - Every chapter row shows a small trash/X icon button (SVG, not emoji, with aria-label "Remove chapter N"). Clicking it removes that chapter (its file) right away, recomputes the stats and the Audible chapter matching, and shows "Removed. Undo" for 5 seconds.
  - The Edit button turns into "Delete All" (danger color). Clicking it does what Start over did: it clears everything, goes home, and shows "Cleared. Undo" for 5 seconds.
  - A small check icon button ("Done", aria-label "Done editing") appears next to Delete All. It exits edit mode, and so does pressing Esc. Delete All then reverts to Edit.
- Drag-to-reorder still works in edit mode.
- If the last chapter is removed, behave like Delete All.

## 3. Wrong-link input
- The link "(use a different link)" now reads "(wrong chapter names?)". Make it smaller than it is now (about 0.8em) and keep it dim.
- Clicking it replaces the found line inline with the URL input. The input is the same width as the line it replaces, with no layout jump.
- Replace the "Use" and "Cancel" buttons with two small SVG icon buttons: a check to submit (aria-label "Use this link") and an X to cancel (aria-label "Cancel"). Enter submits and Esc cancels.
- On a bad link or ASIN, the error text is exactly "Invalid link".
- The failure-state "Add a link" opens the same input.

Add or update tests and keep all existing tests passing. Change nothing else.
