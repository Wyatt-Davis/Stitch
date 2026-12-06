# Bindery: Round 2 fix list for Grok

Attached: `engine-src-v4.md`, `design-spec-v2.1.md` (the full design spec; it wins on any visual detail), `design-spec-v2-patch-1.diff` (included below), `INTEGRATE_V3.md` (per-file copy; superseded where this file says so). Do items in order. Files named below are in your current export (`src/bindery/app.tsx`, `copy.ts`, `model.ts`, `model.test.ts`, `engine-client.ts`, `files.ts`, `format.ts`).

## A. Architecture: static Vite + TypeScript SPA
1. Convert to a plain static Vite + React + TypeScript single-page app that any file host can serve. Entry: `index.html` + `src/main.tsx` rendering the Bindery app (keep `src/bindery/*` and the styles).
2. Remove: TanStack Start (server/SSR, `routeTree.gen.ts`, router/routes files), Nitro and the Vercel preset (`vercel.json`), PGLite, auth (`src/lib/auth`, better-auth), `src/lib/db.ts`, `migrations/`, `db:migrate`, `server/` middleware, app-data, multiplayer, preview/PWA/auth plugins and their scripts, and every dependency only they used.
3. `npm run build` = `vite build`; it must output `dist/index.html` plus `dist/assets/*` and need no server. `npm run dev` / `preview` are plain `vite` / `vite preview`.
4. `vite.config.ts` keeps `worker: { format: 'es' }` and `optimizeDeps: { exclude: ['@ffmpeg/core'] }` (plus the react and tailwind plugins you use). Use `base: './'` so it works from any path.

## B. Engine
1. Replace `packages/engine` entirely with the files in `engine-src-v4.md`, unchanged. Keep `"@bindery/engine": "file:./packages/engine"`.
2. Remove ALL `NOT_MP3` and `DECODE_FAILED` handling (`copy.ts`, `app.tsx`, `model.ts`, `model.test.ts`). The only per-file codes are `EMPTY_FILE`, `NOT_AUDIO`, `BAD_FILE`, `TRUNCATED`.
3. An unknown code, file-level or book-level, never shows raw text, `error.message`, `detail` or the code. File: "Couldn't read this file." Book: "Something went wrong while making your audiobook. Try again." `CANCELLED` is silent.
4. Chapter titles come only from the engine: use `suggestBook` (which uses `cleanChapterTitle`). Delete any own title/filename cleanup in the app.

## C. Download (P0)
1. Delete `showSaveFilePicker` completely. No picker, no timeout, no feature detection.
2. Download = create `const url = URL.createObjectURL(book.file)`, click a temporary `<a href=url download=book.filename>`, then `setTimeout(() => URL.revokeObjectURL(url), 60_000)`. Call `book.dispose()` only on "Make another" or leaving the page, never right after the click.
3. After the click: the button label becomes "Download again" (it stays clickable), and a persistent muted line under it reads: "Your browser is saving the file, usually to your Downloads folder." It never fades and never claims the file was saved.
4. Only if creating the blob URL or triggering the link throws: show the banner "Couldn't save the file. Try Download again.", keep the label "Download", keep the button active, and show no muted line. Never fail silently.

## D. Progress
1. The shown chapter number never decreases: keep the max seen (like `shownRatio`), reset only when a new run starts.
2. The percentage leaves the button. The button fill is the accent colour at 20% opacity, behind text-coloured "Making your audiobook…" (readable in light and dark).
3. Status line in muted text under the button:
   - before an estimate and during the first 10 s with no estimate: nothing extra beyond the existing preparing text;
   - after 10 s with `etaSeconds === null`: "{pct}% · Working on {title} ({n} of {total})";
   - once `etaSeconds` is non-null: "{pct}% · {estimate}" (the existing estimate text replaces the "Working on" part).
   `title` = `included[chapterIndex].title`, where `included` is the list of files actually sent to `createBook` (not the visible rows, which can include rejected ones); `n` = `chapterIndex + 1` (then max-guarded); `total` = `chapterCount`. A long title is truncated with an ellipsis on one line.

## E. Folder input
1. Under "or choose files" add a second text link "or choose a folder" that opens a hidden `<input type="file" webkitdirectory multiple>`.
2. Pass each file's `webkitRelativePath` (picker) or `entry.fullPath` (drag-drop) to the engine as the file's path so `CD1/` sorts before `CD2/`. Test: CD1 and CD2 folders, each with 01.mp3 to 03.mp3, give 6 chapters in disc order.

## F. Design changes (verbatim from the Designer; the full diff to the spec follows at the end)
- Cover hover: one centered "Change" label over a 40% black scrim on hover and focus. On touch only a 24px circular × at top-right, inset 6px; tapping the cover opens the file picker.
- Chapter rows: drag handle always visible, muted at 50% opacity, full on row hover. × slot 24px, 50% opacity at rest. Durations end at the card content edge. `align-items: baseline`; index and duration use tabular-nums. The title gets a 1px dashed muted underline on hover and focus to signal rename.
- Rejected rows: no drag handle, keep ×, name in danger colour at regular weight; excluded from the book; stay in place; the footer counts only included chapters.
- List: 12 rows or fewer show all, no inner scroll. Above 12, cap at 480px with a 24px bottom fade to the surface colour, hidden when scrolled to the end.
- Image dropped alone: stay on the empty screen and show, in danger colour under the links: "Add the chapter MP3s too. The image will be the cover." Keep the image as the pending cover.
- "Make another" clears chapters, cover, other images, title, author and narrator.
- Done screen: check icon centered above the heading, 40px, success colour. Collapse list and details into one summary row (40px cover, title, "17 chapters · 11h 48m"); done card below it; everything locked until "Make another". Make sure the heading "Your audiobook is ready" and the file line are visible and Download is not faded.
- Intro subtext: "Makes one audiobook file with chapters, ready for Apple Books and most audiobook apps."
- Slow note: name other browsers only when the browser is not Chrome or Safari. In Chrome or Safari, show it only when `capabilities()` says the fast path is missing, with the text "This may take a while on this computer." Otherwise no note.
- "+ Add more": right edge aligned with the row lengths and inputs. No stray bold on chapter names.

## G. Per-file copy (INTEGRATE_V3 section 4, with the new names)
| Code | Row |
|---|---|
| `EMPTY_FILE` | red row: "This file is empty." |
| `NOT_AUDIO` | red row: "This isn't an MP3 file." |
| `BAD_FILE` | red row: "Couldn't read this file." |
| `TRUNCATED` | stays in the book; length red with a small alert icon; under the name: "This file seems cut off. Check that it plays all the way through."; note above the button: "1 file seems cut off." (plural "N files seem cut off.") |

A `BAD_FILE` found while making (via `onRejected`, the result's `rejected`, or a decode failure) shows the banner "{chapter name} couldn't be read. Remove it and try again."

## H. Finish
1. Update `model.test.ts` for the four codes, the progress max guard and the status-line text. Run the tests.
2. Run `npm run build`; confirm `dist/index.html` and `dist/assets/` exist and nothing needs a server.
3. Make sure the preview works: drop files, make a book, click Download.

## Appendix: design-spec-v2-patch-1.diff
```diff
--- grok-upload/design-spec-v2.md	2026-11-22 01:51:09.744990455 -0700
+++ design-spec-v2.md	2026-11-22 03:31:27.125117252 -0700
@@ -60,10 +60,15 @@
 
 ## 5. Error copy (engine code → words on screen)
 - NO_SPACE: "Not enough free space. Free up about {size} and try again." (checked before starting)
-- BAD_FILE: "{chapter name} couldn't be read. Remove it and try again."
-- NOT_MP3: "Only MP3 files can be added."
+- BAD_FILE during making (backup check): banner "{chapter name} couldn't be read. Remove it and try again."
 - OUT_OF_MEMORY: "This book is too big for this browser. Try Chrome on a computer."
 - CANCELLED: nothing; return to the ready state.
+- Per-file results from the engine, checked the moment files are dropped so bad rows appear before anyone presses the button (shown on that file's row, never as a banner; rejected rows are left out of the book, warned rows stay in):
+  - EMPTY_FILE (reject): row in danger color, "This file is empty."
+  - NOT_AUDIO (reject, e.g. a renamed WAV or text file): "This isn't an MP3 file."
+  - BAD_FILE (reject): "Couldn't read this file."
+  - TRUNCATED (warn, file ends early): row stays normal, the length shows in danger color with a small alert icon, and under the name: "This file seems cut off. Check that it plays all the way through." The note above the button adds: "1 file seems cut off."
+  The list footer counts only included chapters. Rejected rows sit at their sort position, show a × to dismiss, and never block the button.
 - UNKNOWN: "Something went wrong while making your audiobook. Try again."
 Never shown on screen: AAC, kbps, bitrate, codec, OPFS, WebCodecs, quota, worker, encode, mux.
```
