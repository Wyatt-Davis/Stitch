# FIX-40: Polish (Cancel speed, Audible cover race, intake and small-screen details)

Each item below was reproduced on the live site on 2026-11-23. Fix all of them, add the tests, and change nothing else.

## 1. Cancel is slow and gives no feedback (P2)
- **Repro:** a 3 h single-file book, Stitch It, wait 6 s, click Cancel.
- **Actual:** the progress keeps climbing (16% → 26%) for 4 s, freezes, and the ready screen returns only after **7.1 s**. The whole time the UI still says "Making the audiobook…" with a live Cancel button.
- **Expected:**
  - Within 100 ms of the click, the progress line reads "Cancelling…", the Cancel button is disabled and the bar stops.
  - The worker is terminated rather than asked to finish its current chunk, and the ready screen returns within 1 s.
  - Focus moves to Stitch It.
  - A second Stitch It right after cancelling must work (it does today, so keep it).
- **Test:** cancel at about 20%. "Cancelling…" shows within 200 ms, the ready state shows within 1.5 s, and no OPFS `bindery-tmp/*` file remains after 2 s.

## 2. Temp file left after reload mid-run (P3)
- **Repro:** reload while making.
- **Actual:** after the reload, `bindery-tmp/<id>.payload` (4.2 MB) from the interrupted run is still in OPFS.
- **Expected:** `cleanupOrphans()` on load deletes every `bindery-tmp` payload that no Recent books record references.
- **Test:** start a run, reload, wait 2 s. Expect `bindery-tmp` to be empty.

## 3. Audible cover arrives after the ✓, so a fast Stitch It makes a book with no cover (P2)
- **Repro:** The Remains of the Day (10 MP3s, no embedded art) matches tier 1, and the ✓ line appears.
  - Clicking Stitch It within about 3 s gives an M4B with **no cover**.
  - Waiting 8 s shows the Audible cover (2400 px) in the slot.
- **Expected:**
  - Fetch the Audible cover in parallel with the chapters, before setting the ✓ line.
  - If Stitch It is clicked while a cover fetch is still pending, wait up to 3 s for it, with the progress line reading "Getting cover…". Then continue with or without the cover.
  - A user-chosen cover always wins.
- **Test:** delay the cover response by 2 s and click Stitch It immediately. The output must have a `covr` atom.

## 4. MP3 with no file extension is dropped silently (P3)
- **Repro:** a folder with `10 Tenth no extension`, a valid MP3 with no extension.
- **Actual:** no row and no message.
- **Expected:**
  - Sniff files that have no extension: an `ID3` header or an MPEG frame sync (`FFE`/`FFF`) means accept it as an MP3.
  - Otherwise show the normal reject row: "This isn't an MP3. Remove it."
  - Hidden and system files stay ignored silently.

## 5. Small touch targets at 390 px (P3)
- **Measured at 390 px:**
  - "+ Add more files": 101×18
  - "Edit": 23×18
  - row grips: 28×28
  - Menu: 36×36
  - "+ Add narrator": 91×32
- **Expected:** every tappable control has a hit area of at least 44×44 px, using padding or a transparent `::before`, with no visual change to the current layout. The visible text size and spacing stay the same.

## 6. Privacy wording (P3)
Privacy says "Only the title and author are looked up online, to find chapter names." That's not complete: Stitch also requests the Audible chapter list and cover image for the matched book. Change it to: "Only the title and author are sent online, to find chapter names and a cover. Your audio never leaves this device."

## 7. Audnexus `isAccurate: false` (P3)
Today these chapters are used as exact (tier 1). When `isAccurate === false`, still allow the match, but run the tier-1 boundary/pause validation from FIX-36 strictly, and add the dim "(timing may be approximate)" note after the link.

## 8. A row with a warning line overflows into the next row (P2)
- **Repro:** add a folder that contains a truncated MP3. Its row gets the sub-line "This file is cut off. Check that it plays through."
- **At 1280 px:** the sub-line is clipped after "Check that it plays". The grip and number drop out of line with the title.
- **At 390 and 320 px:** the sub-line runs under the next row, and rows 4 and 5 overlap.
- **Cause:** rows use a fixed height and fixed row spacing for drag positioning.
- **Expected:**
  - Rows with a sub-line grow to fit up to two lines of warning text, then show an ellipsis with the full text in `title`.
  - The grip, number and duration stay vertically centred.
  - Drag offsets are measured from each row's real height, not a fixed step.
  - No row overlaps another at 320, 390 or 1280 px.
- **Test:** a DOM test at 320 px checks that every pair of adjacent rows has `rect.bottom <= next.rect.top`, and that the warning text is not clipped (`scrollHeight <= clientHeight + 1`) for strings of 60 characters or fewer.

## Acceptance
Items 1–4, 7 and 8 each get an automated test, and items 5 and 6 get a snapshot or DOM test (min hit area ≥ 44 at 390 px; exact Privacy copy). All existing tests pass.
