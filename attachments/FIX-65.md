# FIX-65: X icon on the file-names line + read chapter markers embedded in the files

Apply on top of FIX-64 (live build main-C1VIo0M3.js). Nothing here may depend on a particular book: no title, author, narrator or ASIN literals outside test fixtures.

## Part A: X icon on the file-names line
The status line "No chapter list online for this edition, so chapters use your file names." (`F.match.origin === 'files'` branch) renders the check mark (`lookup-mark check`). It must render the X mark (`lookup-mark miss`), the same component the "No chapter names found online." line uses. Text, "Add a link" and "Find chapter breaks" stay unchanged. No other line changes icon.

## Part B: chapters from markers embedded in the MP3s
### Why
Today the ID3 reader in the pipeline keeps only TIT2/TALB/TPE1/TPE2/TCOM/TCON/TRCK/TPOS/TYER/TDRC/COMM/APIC. It drops `TXXX` and `CHAP`, so chapter markers that come inside the files are never used. A book that isn't on Audible or Hoopla in the same edition then falls to the file-name fallback even though its files carry the real chapter list.

### Formats to read (verified against public sources)
1. **OverDrive / Libby MediaMarkers.** OverDrive MP3 parts carry an ID3v2 `TXXX` frame whose description is `OverDrive MediaMarkers`. The value is single-line XML with no declaration: `<Markers><Marker><Name>Chapter 1</Name><Time>0:00.000</Time></Marker>…</Markers>`. Times are relative to that part, as `M:SS.fff`, `MM:SS.fff` or `H:MM:SS.fff`; the fraction may be missing. Every part has its own list. A chapter that runs across a part boundary is usually repeated at `0:00.000` of the next part, either with the same name or with a suffix such as `(continued)` or a `(mm:ss)` offset. Real files can contain a raw ` & ` and HTML named entities (for example `&eacute;`), which makes them invalid XML. Sources: odmpy (`odmpy/processing/odm.py`, plus its test file `tests/data/audiobook/book.mp3`, which carries `TXXX:OverDrive MediaMarkers`), audiobookshelf (`server/utils/parsers/parseOverdriveMediaMarkers.js`), m4b-tool issue #114 and chbrown/overdrive issue #39.
2. **ID3v2 chapters (`CHAP`, plus optional `CTOC`).** Each `CHAP` frame holds an element ID (null-terminated), then start ms, end ms, start offset and end offset (4 bytes each, big-endian), then sub-frames. The title is the `TIT2` sub-frame. odmpy's `--chapters` option and many other tools write these frames per file, with times relative to that file.

### Changes
1. **Tag reader (pipeline, ID3 frame switch).**
   - `TXXX`: read the encoding byte, then split the description from the value with the existing terminator helper. If the description, trimmed and compared case-insensitively, equals `overdrive mediamarkers`, store the decoded value as `tags.mediaMarkers` (first one wins). All four encodings must work. Also handle v2.2 `TXX`.
   - `CHAP`: parse it as described above and push `{ title, startMs }` onto `tags.chapters`. Ignore `CTOC`, and sort by `startMs`. The title comes from the `TIT2` sub-frame and may be empty.
   - These frames are often large (cover art comes first), so make sure the existing 8 MB tag cap and the frame loop don't stop before reaching them on a normal 64 kbps part with a cover image.
2. **Pure builder `embeddedChapters(files)`.** It goes in the app/engine module and has a unit test. Input: the included files in the current order, each `{ tags, duration }`. Use the same per-file `duration` (frame-counted) values the chapter plan uses. Output: `{ source: 'mediamarkers' | 'id3chap', chapters: [{ title, startSeconds }] }` or `null`.
   - Pick the source. If any file has `mediaMarkers`, use MediaMarkers for the whole book. Otherwise, if any file has `chapters`, use CHAP. Otherwise return `null`.
   - Parse MediaMarkers with tolerant regexes, not a strict XML parser. Match `<Marker>…</Marker>` blocks, then `<Name>` and `<Time>` inside them, case-insensitively, across newlines. Skip markers whose time doesn't parse.
   - Clean each name: decode HTML named and numeric entities, including a raw `&` left as is; collapse whitespace; trim; remove one pair of wrapping `"…"` or `*…*`.
   - Continuation key: repeatedly strip a trailing `(continued)`, `(cont.)`, `(cont'd)`, `- continued`, ` continued` or `(m:ss)` / `(mm:ss)` / `(h:mm:ss)`, then case-fold. Never strip a name down to nothing.
   - Walk the files in order with `offset` = the sum of the previous files' durations. Within each file, take markers in time order and drop any with `t < 0` or `t >= duration − 0.5 s`. `start = offset + t`.
     - If the marker's key equals the previous chapter's key, it continues that chapter: skip it.
     - If `start` is less than 1 s after the previous chapter's start, skip it.
     - Otherwise append `{ title: name with the continuation suffix stripped, or "Chapter N" when empty, startSeconds: start }`.
   - A file with no markers simply continues the previous chapter.
   - Force the first chapter's `startSeconds` to 0. Return `null` if fewer than 2 chapters remain.
3. **Use them before any online lookup.** In the lookup effect, before the `_r` gate and before `ya(...)`, compute `embeddedChapters` for the included files. If it isn't `null` and there is no manual link or edit:
   - Set the found state with a match `{ asin: '', title, narrator: '', runtimeLengthMs, chapters, fileCount, region: 'us', origin: 'markers', markerSource }`.
   - Make no network request and no pause detection, and show no "Searching online for chapter names" progress. Title and author are not required, and this works offline.
   - Recompute when the included set, the file order or the durations change.
   - A pasted link (manual) still overrides the markers, and Undo returns to them.
   - When the result is `null`, everything behaves exactly as today.
4. **Status line for `origin === 'markers'`.** Show the check mark (`lookup-mark check`), then "Chapters from your files' chapter markers.", then an `Add a link` link button (same `Z` handler, disabled while making). Add `markers` to the exclusions in `pa()` / `showsOnlineNames`, so "(wrong chapter names?)" is not shown. There is no source link or tooltip.
5. **Output.** The M4B chapters and the chapter list use these names and starts. Edit mode, Undo and renaming work the same as for any other found match.

## Tests
Fixtures are in `FIX-65-fixtures/`. `make_fixtures.py` regenerates them (ffmpeg + mutagen). `reference_parse.py` is the oracle that wrote `expected.json`. Each fixture has 3 parts of about 95/80/70 s at 64 kbps.
1. **Icon.** On the file-names fallback (`plain/` with a title and author that find nothing, or a mocked miss), the line's svg has class `miss`, not `check`. The text, "Add a link" and "Find chapter breaks" (when offered) are unchanged. The `breaksOnly` X line and the Audible/borrowed/count/Hoopla/recording lines keep their current icons.
2. **MediaMarkers end to end (`overdrive/`).** Load the 3 parts. Expect exactly 6 chapters, each start within ±0.15 s:
   - Opening Credits 0
   - Prologue 12.5
   - Chapter 1 65.25
   - Chapter 2: Café Society ≈135.03
   - Chapter 3 - Salt & Light ≈205.07
   - End Credits ≈237.07

   "Chapter 1 (continued)" and "Chapter 2: Café Society (00:40)" do not appear as chapters. The status line shows the check mark, "Chapters from your files' chapter markers." and "Add a link", with no "(wrong chapter names?)". The network log shows zero lookup or relay requests, with and without a title and author set. The made M4B has these 6 chapters (ffprobe).
   - The fixtures cover all three TXXX encodings: part 1 is Latin-1, part 2 is UTF-16 with a BOM, part 3 is UTF-8.
   - They cover all three time formats: `M:SS.fff`, `MM:SS.fff` and `H:MM:SS.fff`.
   - They cover a raw `&` and an `&eacute;` entity.
3. **ID3 CHAP end to end (`overdrive-chap/`).** Expect 4 chapters: Prologue 0, Chapter 1 30, Chapter 2 ≈145.03, Chapter 3 ≈175.07 (±0.15 s). The part-2 "Chapter 1" merges into the earlier Chapter 1. The line and the absence of network requests are the same as in test 2.
4. **No markers (`plain/`).** Behaviour is identical to FIX-64: the online lookup runs, and the file-name fallback appears with the X icon.
5. **Reorder and exclude.** Exclude part 3 of `overdrive/`: the result is 4 chapters, with End Credits and Chapter 3 gone. Re-include it and the 6 chapters come back. Move part 3 first: chapters are rebuilt in the new order, still from the markers, with the first start at 0.
6. **Override.** With markers applied, "Add a link", then a working Audible link, gives the Audible names (manual). Undo gives the marker chapters back.
7. **Unit tests for `embeddedChapters`.**
   - (a) Ten files with durations summing to 29,580 s, with markers "Opening Credits", "Prologue", "Part One" … "Part Seven" spread over the files. Two of them continue across boundaries, one using the same name and one using `(12:34)`. Expect 9 chapters at the exact offsets.
   - (b) A marker at `duration − 0.2 s` is dropped.
   - (c) Two markers 0.4 s apart: the first is kept.
   - (d) Only file 2 has markers: the first chapter starts at 0.
   - (e) A single marker in total returns `null`.
   - (f) A name of only "(continued)" stays non-empty.
   - (g) Malformed XML with a raw `&` and unknown entities still parses its other markers.
   - (h) A `TXXX` frame with another description is ignored.
   - (i) Both MediaMarkers and CHAP present: MediaMarkers wins.
8. **Tag reader unit tests.** Read `TXXX` in v2.3 and v2.4 (including a v2.4 unsynchronised frame) and in all 4 encodings. Read `CHAP` with and without a `TIT2` sub-frame. A tag with a 2 MB APIC before the TXXX still yields `mediaMarkers`.
9. **Regression.** The FIX-50 to FIX-64 suites pass: g13/g17/g24, count-match, busyr rejection, bg/bguk/bggen, badasin, misalign, Undo, M4B cover, and no wrong-names button on files/recording/X lines.
10. **Code check.** There are no title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
All tests above pass, and the full test suite is green.
