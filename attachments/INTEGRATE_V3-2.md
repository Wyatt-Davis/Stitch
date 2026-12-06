# Bindery: swap in the real engine (v3)

Attached: `engine-src-v3.md`, the tested engine (108/108 unit tests, real Chrome and Firefox runs, a full 11.8 h book verified). Do not edit engine code.

## 1. Delete your stand-in pipeline completely
Remove all of it: your worker, decode, encode, OPFS, and progress/cancel code. Nothing of it should remain, and the UI must only talk to the engine.

## 2. Add the engine
Create each file in `engine-src-v3.md` at the path in its heading (drop the leading `engine/`, e.g. `packages/engine/src/build.ts`) as a local package aliased `@bindery/engine` (`"@bindery/engine": "file:./packages/engine"`). Run npm install so `@ffmpeg/core@0.12.10` and `mpg123-decoder@1.0.3` come from npm (exact versions; no WASM is in the md).

## 3. Integration steps (README section at the top of the md has the code)
1. `vite.config`: `worker: { format: 'es' }` and `optimizeDeps: { exclude: ['@ffmpeg/core'] }`.
2. Call `capabilities()` once at load. Use it to decide whether to show the "may take a while" note (and unsupported-browser state).
3. On drop: `inspectFiles()` then `suggestBook()`. Use the results for row badges, order, names, and cover + `otherImages`.
4. Make the book: `createBook(plan, { onProgress, onRejected, signal })`. Download the result blob as the result filename, then call `dispose()`. Aborting `signal` cancels at once. (In the shipped API the call is `bindery.createBook({ files, inspections, plan, metadata, cover, onProgress, onRejected, signal })`, and the result has `file` (a File), `filename`, `dispose()`. Follow the README example exactly.)

## 4. Per-file problems (shown on the row, never a banner, never blocks the button)
Codes come with the filename. The engine's actual code names are `EMPTY_FILE`, `NOT_MP3`, `DECODE_FAILED`, `TRUNCATED`. The crew's spec also calls them `NOT_AUDIO` and `BAD_FILE`. Treat `NOT_AUDIO` ≡ `NOT_MP3` and `BAD_FILE` ≡ `DECODE_FAILED`, and handle both spellings.

| Code | Row |
|---|---|
| `EMPTY_FILE` | red row: "This file is empty." |
| `NOT_AUDIO` / `NOT_MP3` | red row: "This isn't an MP3 file." |
| `BAD_FILE` / `DECODE_FAILED` | red row: "Couldn't read this file." |
| `TRUNCATED` | stays in the book. Length red with an alert icon. Under the name: "This file seems cut off. Check that it plays all the way through." Note above the button: "1 file seems cut off." (plural: "N files seem cut off.") |

Rejected rows (the first three) are excluded from the book, stay in place in the order, and have a × to dismiss. The footer counts only chapters in the book.

If a `BAD_FILE`/`DECODE_FAILED` shows up during `createBook` (via `onRejected` or the result's `rejected` list), show this banner: "{chapter name} couldn't be read. Remove it and try again."

**Any unknown code (file or book-level) must never show raw text.** Use a generic friendly line ("Something went wrong. Please try again." for book-level, "Couldn't read this file." for a file). Never show `error.message`, `detail`, or the code. `CANCELLED` is silent (back to the ready state).
