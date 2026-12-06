# FIX-22: Auto chapter names (zero-effort)

Goal: when chapter names are generic ("Chapter N" fallback or bare track numbers), Stitch finds the real chapter names and timestamps for the book automatically. The user does nothing. The audio never leaves the device; only title and author are looked up.

## Data sources
- **Search (title → ASIN):** `GET ${RELAY_URL}?q=<title author>&region=us` → `{products:[{asin,title,authors[],narrators[],runtimeMin,format}]}`. Put `const RELAY_URL = "https://stitch-relay.REPLACE.workers.dev"` in one config spot; I'll give the real URL later. Mock it in tests.
- **Chapters:** `GET https://api.audnex.us/books/{ASIN}/chapters` (CORS allowed) → `runtimeLengthMs`, `brandIntroDurationMs`, `brandOutroDurationMs`, `chapters:[{title,startOffsetMs,lengthMs}]`. `GET /books/{ASIN}` gives narrators/cover if useful.
- Query = title + author from the details fields (filled from tags/folder). Only look up once both are known. Run it in the background; time out after 4 s; never block Stitch It. Offline, relay down, 429, or no result → do nothing, behave exactly as today. Offline `stitch.html` skips the lookup when the relay is unreachable.

## Matching
1. Keep search results whose `runtimeMin` is within 1 min of our total (header-based) length. If several remain, prefer the narrator that matches the tags; if still ambiguous or none, stop (keep Chapter N).
2. Fetch chapters. Fold any chapter shorter than 5 s into the next one (e.g. "Part I" stubs). Keep Opening/End Credits as normal chapters.
3. Our length vs `runtimeLengthMs`: if short by ≈ intro + outro, shift every marker back by `brandIntroDurationMs` (and drop past-the-end ones). Match only if difference ≤ max(3 s, 0.1%).
4. **Wrong order guard:** if file count equals chapter count, each file boundary must land within 2 s of a chapter start; otherwise no match.

## Placement (no re-encode)
- While decoding, record loudness every 10 ms. After encoding, for each expected marker search ±10 s for the longest pause ≥ 1.5 s and ≥ 20 dB below the book's median level, within 2 s of expected → snap to its middle. A file boundary inside the window wins. Markers stay in order.
- **Final check** (after encoding, decoded length): length rule above and ≥ 85% of markers snapped. Pass → write the found chapters. Fail → write one chapter per file (current behavior). Never mix found names and Chapter N.

## UI (exact copy, one muted line under the chapter list, space reserved so nothing shifts)
- Looking: "Looking up chapter names…"
- Likely match (before Stitch It): names crossfade in (150 ms), row count change animates. Line: "Found chapter names for *{Title}*, read by {Narrator}. We'll check they fit while making it. · Use Chapter 1, Chapter 2… instead" (the link reverts in one click; Undo restores exactly the prior names).
- If counts differ: show "{n} chapters from {m} files" in the line.
- Done, passed: "Chapter names added from the published audiobook."
- Done, failed: "Chapter names didn't line up with your recording, so chapters are numbered Chapter 1, Chapter 2…" The downloaded file must match what the done screen says.
- No match / failure: show nothing.
- **User edits win:** never overwrite a name the user typed, even if the lookup lands later. Don't apply while stitching.
- Never show ASIN, "edition", "Audnexus", percentages, or confidence labels.

## Privacy copy
- Footer: "Your audio never leaves your device. Only the title and author are looked up online."
- Add a bullet to the Privacy modal: "Only the title and author are looked up online, to find chapter names."

## Tests (mock relay + Audnexus with Buried Giant fixture: ASIN B00RDN62Z4, 23 chapters, runtimeLengthMs 42520983, 17 files totalling 42520.48 s)
- Buried Giant matches; Part stubs folded; names applied; final check passes.
- Same files with one file swapped → no match.
- One file missing → no match.
- Audible-intro offset case → shift applied, match.
- Different narrator/runtime → no match.
- Relay down / timeout / 429 / offline → identical to today, Stitch It never blocked.
- User-edited name not overwritten by late lookup; Undo restores; "Use Chapter 1…" reverts.
- Final check failing → falls back to per-file chapters and done screen says so.

Add tests. Change nothing else.
