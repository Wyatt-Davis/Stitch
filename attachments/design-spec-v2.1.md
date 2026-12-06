# Bindery — Design Spec v2 (consolidated, replaces v1 + addenda)
One screen. Four beats: **Drop → Check → Make → Download.** Anything that doesn't serve one of those is cut.

## 1. Layout
- Single centered column, max-width 640px, side padding 24px (16px under 480px). 8px spacing grid.
- Header 56px: wordmark "Bindery" (15/600, left) and theme toggle (32px icon button, right). No nav.
- One card (radius 16, padding 24, 1px border, light shadow 0 1px 2px rgba(0,0,0,.04), no shadow in dark). Stacks only what the state needs: intro (empty only), drop zone or chapter list, book details, notes, primary action.
- Footer: 12px muted "Files never leave your device." Works down to 320px wide.

## 2. Type
Inter, then -apple-system, system-ui, Segoe UI. Tabular numerals for times, sizes and percentages.
Title 22/28 600 · Body 15/22 400 · Label 13/18 500 · Meta 12/16 400 muted · Button 15/20 600. Sentence case, no exclamation marks.

## 3. Color tokens
| Token | Light | Dark |
|---|---|---|
| bg | #FAFAF9 | #0E0E10 |
| surface | #FFFFFF | #17171A |
| border | #E7E5E4 | #26262B |
| text | #1C1917 | #F4F4F5 |
| muted | #78716C | #A1A1AA |
| accent | #4F46E5 | #818CF8 |
| accent-hover | #4338CA | #A5B4FC |
| on-accent | #FFFFFF | #0E0E10 |
| success | #15803D | #4ADE80 |
| danger | #B91C1C | #F87171 |
| tint | accent 6% | accent 10% |
Follows the system theme by default. The toggle overrides it and is saved in localStorage. Theme changes crossfade over 200ms. All text, including muted, is at least 4.5:1 on its surface.

## 4. States
**Empty.** Intro at the top of the card: "Turn chapter MP3s into one audiobook" (title) and meta "Makes a single .m4b file with chapters, ready for Apple Books and most audiobook apps." Below it the drop zone: 240px tall, 1.5px dashed border, radius 12, 32px stroke icon, "Drop your chapter MP3s or a folder" (body 600), accent text button "or choose files", meta "Add the cover image too, if you have one." The whole window accepts drops. Click, Enter or Space on the zone opens the picker (multiple; .mp3, audio/mpeg, image/jpeg, image/png).

**Drag over.** The zone border turns solid accent on a tint background, the icon lifts 4px, and the copy changes to "Release to add". Anywhere on the page shows a 2px accent inset outline. 120ms ease-out.

**Files added (check).** The intro collapses and the list replaces the zone.
- Row, 48px: drag handle (6 dots, muted; shows on hover or focus, always on touch), index (tabular, muted), chapter name (click to edit inline; Enter saves, Esc reverts), length on the right (meta, tabular, "h:mm:ss" or "m:ss"), remove × (on hover or focus).
- List footer: meta "17 chapters · 11h 48m" on the left, accent text button "+ Add more" on the right.
- The list scrolls inside itself past 8 rows (max-height 384px) with a soft fade at the edge, so the button stays in view for 200-chapter books.
- Reorder: drag with pointer or touch, rows settle over 150ms. Keyboard: focus the handle, Space lifts, Up and Down move, Space drops, Esc cancels. Moves are announced in a live region.
- A file that can't be read shows its row in danger color with "Couldn't read this file" and is left out of the book. It never blocks the other files.

**Book details.** A 96px cover square on the left. Title, Author, then Narrator stacked on the right.
- Fields are 40px tall, radius 8, label above. Only Title is required. If it's empty, pressing the button focuses Title with the inline hint "Add a title".
- Narrator: if the tags give one, it shows as a normal field labeled "Narrator (optional)". If not, a quiet accent link "+ Add narrator" (13/500, 32px tall) takes its place. Clicking it opens an empty, focused field, and leaving that field empty brings the link back.
- Cover square: shows the chosen image fitted inside the square with no cropping (letterboxed on the surface color if it isn't square). With no image it's a dashed square with "Add cover". It accepts a dropped image or a click. Hovering an existing cover shows "Change" and a small ×.

**Notes above the button** (muted meta, stacked, only when they apply):
- Always once files exist: "Keep this tab open and your computer awake until it's done."
- Slow browser (the engine reports no fast path): "This may take a while in this browser. Chrome or Safari is faster."
- Gaps in the tracks: "Track 7 of 17 seems to be missing." This informs and never blocks.
- Skipped files (non-audio, non-image): "Skipped 2 files that aren't MP3s." Skipped images aren't mentioned here because they show in "Other images".

**Primary button.** Full width, 48px tall, radius 12, accent fill. Says "Make audiobook". Disabled at 40% opacity only when there are no readable files.

**Making.** The list and details lock (opacity 0.6, no pointer). The button turns into a progress bar the same size, with the text "Making your audiobook… 42%". The meta line below says "Part 5 of 17 · about 3 min left". For the first 10 seconds it says "Estimating time…", and it starts with an indeterminate shimmer until a real percentage exists. Progress is smoothed over 200ms and never moves backward. Under it sits a muted text button, "Cancel". Closing the tab asks for confirmation first, as a backup to the up-front note.

**Done.** The bar fills, then crossfades over 250ms into a success block. A check mark draws in over 400ms, followed by "Your audiobook is ready" and the meta line "The Buried Giant - Kazuo Ishiguro.m4b · 340 MB · 17 chapters". Below that are the primary "Download" button and a muted "Make another" link. The download never starts on its own. Hint under the button: "Open it in Apple Books on your Mac. To get it on your iPhone, sync it from Finder." followed by an accent "How?" link that expands inline (no new page) to three steps: 1. Double-click the file to add it to Books on your Mac. 2. Connect your iPhone and select it in Finder. 3. Open the Books tab, turn on syncing, and click Sync.

**Error.** An inline banner inside the card with a danger tint (8%), an icon and one plain sentence. The button reads "Try again". A "Details" disclosure holds the technical text. No modals, no toasts.

## 5. Error copy (engine code → words on screen)
- NO_SPACE: "Not enough free space. Free up about {size} and try again." (checked before starting)
- BAD_FILE during making (backup check): banner "{chapter name} couldn't be read. Remove it and try again."
- OUT_OF_MEMORY: "This book is too big for this browser. Try Chrome on a computer."
- CANCELLED: nothing; return to the ready state.
- Per-file results from the engine, checked the moment files are dropped so bad rows appear before anyone presses the button (shown on that file's row, never as a banner; rejected rows are left out of the book, warned rows stay in):
  - EMPTY_FILE (reject): row in danger color, "This file is empty."
  - NOT_AUDIO (reject, e.g. a renamed WAV or text file): "This isn't an MP3 file."
  - BAD_FILE (reject): "Couldn't read this file."
  - TRUNCATED (warn, file ends early): row stays normal, the length shows in danger color with a small alert icon, and under the name: "This file seems cut off. Check that it plays all the way through." The note above the button adds: "1 file seems cut off."
  The list footer counts only included chapters. Rejected rows sit at their sort position, show a × to dismiss, and never block the button.
- UNKNOWN: "Something went wrong while making your audiobook. Try again."
Never shown on screen: AAC, kbps, bitrate, codec, OPFS, WebCodecs, quota, worker, encode, mux.

## 6. Smart defaults (UI side of the Researcher's rules)
- **Order:** disc and track tags when every file has one and none repeat. Otherwise natural sort on folder and filename (2 before 10). The two methods are never mixed. The user can always drag.
- **Title:** album tag, then the shared part of the track titles, then the folder name. "Buried Giant, The" becomes "The Buried Giant".
- **Author:** artist tag, then album artist (unless it's marked as narrator), then composer. "Last, First" is flipped only for a single person (no ";", "&" or "and", no Jr. or III). Role tags like "(narrator)" are removed.
- **Narrator:** a "(narrator)" role tag, then composer if it differs from the author, then "Narrated by X" in the comment. Otherwise show the link.
- **Chapter names:** remove the book title, the author, counters like "(02 of 17)" and leading track numbers, but never a 4-digit number like 1984. Keep any real title that's left. If nothing is left, or every name comes out the same, use "Part 1" to "Part N".
- **Cover (Buildio's decision):** 1) a dropped image named cover, folder or front; 2) otherwise the cover embedded in the MP3s; 3) otherwise the largest roughly square image in the drop (long side ÷ short side ≤ 1.25). Wide or tall images are skipped in step 3. One exception: if the drop has exactly one image, it isn't square, and there's no embedded art, use it (letterboxed in the preview, written uncropped); hovering the cover shows × to remove it. Nothing is ever cropped. Written as JPEG, long side at most 2400px.
- **Cover alternatives (one-click swap):** any other images from the drop, including skipped ones, appear as a row of 40px thumbnails under the cover square, labeled meta "Other images". Clicking one makes it the cover right away; the previous cover moves into the row. An image whose bytes match the chosen cover (for example, a JPG that is a copy of the embedded art) is the same picture: it's not listed. This row only appears when there's at least one different alternative, so the user's dropped picture is always visible and never just disappears.
- **File name:** "{Title} - {Author}.m4b", or "{Title}.m4b" with no author. Characters not allowed in file names are removed, and Unicode is kept.
- **Audio settings:** hidden, owned by Engineering and Research.

## 7. Motion
120ms for hover and press, 200ms for state changes, 250ms for sections entering. Easing cubic-bezier(.2,.8,.2,1). Sections enter with an 8px rise and fade. New rows stagger by 20ms, capped at 300ms total. Buttons scale to .98 when pressed. No bounce, no confetti. With reduced motion turned on, everything becomes an opacity fade of 100ms or less.

## 8. Accessibility
Tab order: theme, drop zone, rows, details, button. The focus ring is 2px accent with a 2px offset. Icon buttons have aria-labels. The progress bar uses role="progressbar" with aria-valuenow. Status changes go to a polite live region. Hit targets are at least 40px.

## 9. Not building
Bitrate or codec controls, splitting chapters, genre, year, series and sort fields, online metadata lookup, a queue of several books, accounts, an onboarding tour, toasts, CUE import, volume normalization.

## 10. Acceptance screen: The Buried Giant folder dropped in whole
Title "The Buried Giant", author "Kazuo Ishiguro", narrator "David Horovitch". Part 1 to Part 17 in track order, each with its length. Footer "17 chapters · 11h 48m". The cover is the embedded 500×500 art (rule step 2). The loose JPG is a byte-identical copy of it, so it's not listed as an alternative. With the cleaned folder (17 MP3s and the cover JPG) there are no notes and no "Other images" row. Stray-image fixture: a wide image never becomes the cover and shows in "Other images". The done screen shows "The Buried Giant - Kazuo Ishiguro.m4b".
