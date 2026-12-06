# FIX-10: Dialog and menu keyboard accessibility

**Bug:**
- In the How it works, Privacy and Recent books dialogs (`role="dialog"`, `aria-modal="true"`), Tab moves focus out of the dialog to the menu button and the drop zone behind it. Pressing Enter on the zone then opens the file picker while the dialog is still open, and the page behind keeps scrolling.
- If the menu is open and the user tabs past the last menu item, the menu stays open.
- axe-core flags two problems: the drop zone's accessible name "Choose MP3s, cover art, or folders" doesn't contain its visible text "Drop MP3s, cover art, or folders", and the page has no `<h1>`.

**Change:**
- Trap focus inside an open dialog: Tab from the last control goes to the first, and Shift+Tab from the first goes to the last. Make the rest of the page `inert` (or `aria-hidden` plus not focusable) while a dialog is open. Lock the background scroll and restore it when the dialog closes.
- Close the menu when focus leaves it (a focusout to an element outside the menu). Keep Escape and outside click as they are.
- Change the drop zone's `aria-label` to "Drop MP3s, cover art, or folders, or press Enter to choose files", or drop the label and let the visible text name it.
- Render the "Stitch" wordmark as an `<h1>`, keeping the current look exactly.

**Tests:**
- With each dialog open, 10 Tab presses keep focus inside it.
- The zone can't be activated while a dialog is open.
- Tabbing out of the menu closes it.
- axe-core reports no violations on the empty, ready, done and dialog states.

Add tests. Change nothing else.
