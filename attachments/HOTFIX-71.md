# HOTFIX-71: "Couldn't make the audiobook. Try again." on every book

Urgent. Apply to the current live build. Make building an audiobook work again, then make the failure visible so a regression like this can't hide again. Keep everything generic, and change nothing else.

## Symptom
Every make attempt now ends with "Couldn't make the audiobook. Try again." It happens on every book, including ones that built fine before FIX-67/68/69. That text is the **default branch** of the make-error mapper (`et(code)`): it covers every code except `NO_SPACE`, `BAD_FILE`/`NO_VALID_FILES` and `CANCELLED`, which means `INTERNAL`, `ENCODER_FAILED`, `ENCODER_LOAD_FAILED` and `WRITE_FAILED`. The real code and message are thrown away, so the cause is invisible to users.

## Do this first: find the actual error
1. In this build, run the existing end-to-end make test (the M4B test in the suite) on any MP3 input. Log the `BinderyError` `code`, `message` and `detail`/stack that reach `et()`. Report them in your reply.
2. Check these causes in order, since one shared path breaks every book:
   - **a. Encoder or worker load** (`ENCODER_LOAD_FAILED`, or the worker never starting): the worker or encoder chunk URL after the last rebuild (hashed filename, base path, a 404 for the `worker-*.js` or wasm file), COOP/COEP headers, `type: 'module'`.
   - **b. A message to the worker that can't be cloned** (a `DataCloneError` becomes `INTERNAL`): FIX-65/66/69 added fields to the inspections, plan, match and metadata objects. Anything posted to the worker must be plain data. That means no functions, Promises, AbortControllers, DOM nodes, class instances with methods, or React state setters. Post only `{ files, inspections, plan: { chapters: [{ fileIndex, title }], format, … }, metadata, cover, chapters }` built from plain values.
   - **c. The chapter list given to the muxer** (FIX-66 timing changes, FIX-69 snapping): every start must be a finite number, the list sorted and strictly increasing, the first start 0, every start ≥ 0 and < total duration − 0.5 s, and every title a non-empty string. Any NaN, a duplicate start or a start past the end can make the `chpl` or chapter-track writer throw.
   - **d. Metadata fields:** `title`, `author`, `narrator`, `genre`, `year` and `comment` must be strings, with absent values left as `undefined` rather than `null` or arrays. Join any array with ", ".
3. Fix the cause at its source. If it was introduced by the latest change and can't be fixed cleanly in this pass, revert just that change.

## Guards (keep them after the fix)
1. **Sanitise chapters right before muxing**, in one function used by every path (files, markers, online, pasted link, silences):
   - coerce to numbers, drop non-finite starts, clamp to [0, total − 0.5 s] and sort;
   - drop a start within 0.5 s of the previous one (keep the first title);
   - force the first start to 0;
   - replace an empty title with "Chapter N";
   - if nothing is left, use one chapter per file.
2. **Plain-data snapshot** before `postMessage`: build the worker payload from primitives only. A unit test calls `structuredClone(payload)` and expects no throw.
3. **Visible error detail:** keep the friendly text, and add a small `Details` link-button. It shows (and copies) `code: message`, plus the first line of `detail`. Also `console.error` the full error object. Don't show stack traces in the UI.

## Acceptance (real files only)
1. Make succeeds and the M4B plays for each of these:
   - **The Remains of the Day** (10 parts with markers): 8 chapters, duration 8h 8m ±1 s, chapter starts as in `FIX-65-fixtures/real-remains-expected.json` within ±0.5 s.
   - **Slow Horses** (10 CD MP3s): chapter list as currently shown, with the M4B chapter count equal to the UI count.
   - **A Head Full of Ghosts** (one 127 MB MP3, 22.05 kHz mono 32 kbps): with no link, and after pasting `https://www.audible.com/pd/A-Head-Full-of-Ghosts-Audiobook/B00V3YBQV4` (32 chapters, last start 31,684.5 s, file 31,758.1 s). M4B duration within 1 s of 31,758 s, and `ffprobe -show_chapters` count equals the UI count.
2. `structuredClone` of the worker payload passes for all three books.
3. Sanitiser unit tests:
   - NaN start → dropped.
   - Unsorted → sorted.
   - A start ≥ total → dropped.
   - A duplicate start → one kept.
   - Empty title → "Chapter N".
   - All invalid → one chapter per file.
4. Forcing an `INTERNAL` error in a test shows the friendly line plus `Details` with the code and message.
5. All existing suites pass.
