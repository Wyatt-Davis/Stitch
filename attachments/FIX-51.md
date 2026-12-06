# FIX-51: Find chapters when the edition isn't on Audible (other sources, pause matching, local fallback)

Apply this **on top of FIX-50**. FIX-50's misaligned-candidate record (`{ asin, region, title }`) and its "the book" link stay. Minified names below (`lr`, `tr`, `$n`, `nr`, `Q`, `cr`, `Xn`) are from the FIX-49 build `app-Cih_DsbJ.js` and are only there to help you find the code. Fix all four parts, add the tests, and change nothing else.

## Background (measured 2026-11-24)
- **Wyatt's real case:** *The Remains of the Day*, read by Simon Prebble (Tantor, 2012, 8 h 13 min, 10 MP3s).
  - That edition isn't in the Audible catalog in any region (us, uk, ca, au, de, fr all checked), nor on Apple Books, Libro.fm, Storytel, Hoopla or MusicBrainz. OverDrive lists it (media 998858) but shows no chapter data without a library loan.
  - So today the lookup finds the Nicholas Guy Smith edition (Audible 0593209699, 9 h 24 min, chapters "Prologue: July 1956: Darlington Hall" … "Chapter 7: Day Six - Evening: Weymouth") and ends with "Found the book, but its chapters didn't line up with your files."
- **Chapter names carry across editions.** For this book, the chapter positions as a fraction of total length differ by **0.62% at most** between the Smith (9 h 24 min) and Dominic West (7 h 05 min) editions. Placing another edition's chapters proportionally, then moving each to the strongest nearby pause, lands within 3 s of the true boundary **97–98% of the time**. That was measured on the real *Buried Giant* audio against its Audible chapters, with ±0.62–1% position error.
- **The pause-matching code already exists but never gets any pauses.** `tr()` already scales and snaps through `$n(chapters, totalSeconds, remoteRuntime, pauses)`. But the lookup call (`lr({...})`) never passes `pauses`, so it's always `[]`, `$n` never snaps (0% < 80%), and returns `null`.
- **`$n` snaps to the *nearest* pause.** In the same test, nearest-pause snapping was right 3.5% of the time and longest-pause-in-window 88–94%, because a normal speech pause is always within a second or two.
- **A second source with real chapter data:** the relay now has `GET /alt` (deployed 2026-11-24). It returns other editions with full chapter lists from **Hoopla** (public catalog: Tantor, Blackstone, Recorded Books, Macmillan and others) and **MusicBrainz** (audiobook releases). For example, Hoopla's *The Unconsoled* (Simon Vance, Tantor) has 40 chapters whose starts match the Audible edition to within 2 s, with better titles ("Part 1 - One", "Two", …).

## 1. Lookup order (P2)
Replace the single Audible pass in `lr()` with this order. Stop at the first step that produces chapters.
1. **Audible, same edition:** the existing tier 1 (runtime within `120 + 0.002 × total` s, `Dn`/`En` alignment) across us/uk/ca/au. Unchanged.
2. **Other sources, same edition:** `GET {relay}/alt?title=…&author=…` (see the response shape below).
   - Start this request **at the same time** as the first Audible search so it adds no delay. Await it only when step 1 has no match.
   - Use a separate 9 s timeout. On failure, skip to step 3 without reporting "offline" unless Audible was offline too.
   - For each edition: author must pass `Yn(author, e.authors)`, title must pass the existing title match (`Hn`/`Z`), and runtime (sum of chapter `duration`s, **not** `seconds`, which Hoopla rounds to the minute) must be within the same tier-1 tolerance.
   - Prefer narrator match (`X()`), then Hoopla over MusicBrainz, then the closest runtime.
   - Convert to the Audnexus shape `{ chapters: [{ title, startOffsetMs, lengthMs }], runtimeLengthMs }` and run the **same** tier-1 alignment as Audible. If it fails, treat it like a misaligned Audible candidate.
3. **Other editions, matched to pauses:** run `tr()` with real `pauses` (part 2) over the step-1 tier-2 candidates (`Xn` list, Audible) **and** any title/author-matched `/alt` editions whose runtime is outside tolerance. Take the first success.
   - Mark the match `approximate: true` and `placedAtPauses: true`.
   - Keep `asin`/`region` for Audible, or `source`/`url` for others.
4. **Your files (part 3).**

`/alt` response (cache-friendly GET, same CORS rules as `/?q=`):
```json
{ "editions": [ { "source": "hoopla", "id": "12009368", "url": "https://www.hoopladigital.com/title/12009368",
    "title": "The Unconsoled", "subtitle": "", "authors": ["Kazuo Ishiguro"], "narrators": ["Simon Vance"],
    "publisher": "Tantor Media, Inc.", "language": "ENGLISH", "seconds": 70320,
    "chapters": [ { "title": "Part 1 - One", "start": 0, "duration": 2166.701 }, { "title": "Two", "start": 2166.701, "duration": 1744.64 } ] } ],
  "failed": ["musicbrainz"] }
```
- `source` is `hoopla` or `musicbrainz`.
- `failed` is present only when one source errored.
- 400 means no title. 502 means every source failed.

## 2. Pause detection and better snapping (P2)
- **When:** only when step 3 is reached. Don't slow down normal lookups.
- **Where to look:** for each candidate edition, compute the predicted starts `p = remoteStart × total / remoteRuntime` (credits filtered as today). Decode only a window of `± max(60 s, 1.5% of total)` around each `p`, merging overlapping windows. Map each window to its file(s) and file offset with `fileDurations`.
- **Decode:**
  - In the existing worker, decode each window's MP3 byte range, frame-aligned from the existing frame index/inspection. Include 1 extra frame before the window for the bit reservoir.
  - Use `OfflineAudioContext(1, …, 8000).decodeAudioData` or WebCodecs `AudioDecoder` (whichever the pipeline already uses), downmixed to mono.
  - Compute RMS in 50 ms frames and convert to dBFS.
- **Pause rule (per window):**
  - Floor = 5th percentile of the window's frame dB, clamped to at least −70 dBFS (digital silence would otherwise give −∞). Silent frames are below `min(max(floor, −70) + 10 dB, −35 dBFS)`.
  - A pause is ≥ 0.7 s of consecutive silent frames, recorded as `{ t: endOfSilence − 0.25 s, d: durationSeconds }` in book time.
  - A file join counts as a pause, with `d` = trailing silence of the previous file + leading silence of the next (minimum 1.0 s).
- **`$n` change:**
  - For each predicted start `p`, pick the pause in the window with the highest score `d − |t − p| / window`, not the nearest one.
  - Results must be strictly increasing and ≥ 20 s apart. Keep the rule that ≥ 80% of chapters must snap, otherwise return `null`.
  - Unsnapped chapters keep the scaled position.
  - Pass `pauses` everywhere `tr()`/`En()` is called (lookup and pasted-link paths).
- **Progress and cancelling:** while decoding, the lookup line shows "Matching chapters to pauses in your files…" with the existing spinner. It's cancelled by the existing abort signal. Budget: stop after 45 s of decoding and use what was found. If too few pauses are found, fall through to step 4.
- **Phones:** for the mobile-blocked case, nothing changes.

## 3. Your-files fallback (P3)
- **When no online list fits** (one chapter per file, as today), make the titles readable:
  - Use the ID3 title when titles differ between files.
  - Strip a common prefix/suffix shared by every title, e.g. the album name.
  - Turn `NN of MM`, `Track NN`, `Disc N Track NN` and `Part NN` into "Chapter N", numbered in playlist order.
  - Example: *Buried Giant* files titled "Buried Giant, The (02 of 17)" become "Chapter 2". Distinct titles such as "Prologue" or "Day One – Evening" are kept as they are.
- **Long recordings with few files:** if there are ≤ 3 files, they total > 2 h, and no online list fits, show a link-button "Find chapter breaks".
  - It decodes the whole recording (same 8 kHz path, with a progress percentage, cancellable).
  - It places chapters at pauses ≥ 2.5 s, at least 8 min apart (longest pauses first), named "Chapter 1…N".
  - It never runs automatically.

## 4. Say where the chapters came from (P2)
Replace the found-line copy with these. Every link opens in a new tab (`target="_blank" rel="noopener noreferrer"`) and keeps the existing "(wrong chapter names?)" affordance.
- **Audible, same edition:** "Chapter names found on [Audible]" (unchanged).
- **Hoopla or MusicBrainz, same edition:** "Chapters from [Hoopla]" / "Chapters from [MusicBrainz]", linking to the edition's `url`.
- **Placed at pauses:** "Chapter names from [another edition] on Audible, matched to pauses in your recording." The link goes to `https://{pn[region]}/pd/{asin}`, or to the Hoopla/MusicBrainz `url` with "on Hoopla" / "on MusicBrainz". Add `title="Read by {narrator}"`.
- **Your files:** "No chapter list online for this edition, so chapters use your file names." In the long-file case, add " [Find chapter breaks]".
- **After "Find chapter breaks":** "Chapters placed at pauses in your recording."
- **Misaligned with nothing better:** keep FIX-50's line ("Found [the book], but its chapters didn't line up with your files. Add a link to your edition.") exactly.

Also:
- The pasted-link flow ("Add a link") accepts `hoopladigital.com/title/{id}` links. Fetch them through `/alt?title=…` using the current title/author, then match by `id`.
- Don't add any other store hosts.

## Tests
- **`$n` scoring (unit):** pauses `[{t:100,d:0.8},{t:130,d:4.1},{t:160,d:0.9}]` with a predicted start of 120 and a window of 60 picks 130 (the nearest would have picked 100). A tie in `d` picks the nearer. Two chapters can't snap to the same or < 20 s-apart pauses.
- **Pause detector (unit, fixture `FIX-51-fixtures/pauses-64k-mono.mp3`):** 20 s tone, 2.5 s very low noise (≈ −75 dBFS), 20 s tone, 1.0 s digital silence, 10 s tone. Expected: pauses with `t ≈ 22.25 ± 0.1` (d ≈ 2.5) and `t ≈ 43.25 ± 0.1` (d ≈ 1.0), and no others. Same result for `pauses-32k-22k-lsf.mp3` (MPEG-2 LSF), within 0.15 s. If you can't add binary fixtures, generate equivalent PCM, encode with the project's encoder, and assert the same.
- **Order (recorded fixtures):**
  - Audible tier 1 present: `/alt` is requested but not used, and the line says "Chapter names found on Audible".
  - No Audible match, but Hoopla runtime within tolerance: the line says "Chapters from Hoopla" with an `href` to the edition `url`, and chapter starts equal the Hoopla starts mapped to the files.
  - Remains case: Audible returns only 0593209699 (563 min), `/alt` returns `{editions:[]}`, the files total 29 580 s in 10 files, and the decoded windows contain a 3 s pause at each scaled chapter start ±0.5%. Result: 8 chapters titled "Prologue: July 1956: Darlington Hall" … "Chapter 7: Day Six - Evening: Weymouth", each within 1 s of the planted pause; `approximate`; line "Chapter names from another edition on Audible, matched to pauses in your recording." with the link `https://www.audible.com/pd/0593209699`.
  - Same as above, but no pauses in the windows: falls to step 4 with Chapter 1–10 file names, and the line "No chapter list online for this edition…" (not the misaligned line, because a file-based list was produced).
  - `/alt` returns 502 and Audible is fine: no "offline" message. `/alt` times out after 9 s and the lookup still resolves.
- **Titles (unit):** ["Buried Giant, The (01 of 17)", "Buried Giant, The (02 of 17)"] gives ["Chapter 1", "Chapter 2"]; ["Prologue", "Day One - Evening"] is unchanged; ["Remains - Track 01", "Remains - Track 02"] gives ["Chapter 1", "Chapter 2"].
- **UI:** every new source link has the correct `href`, `target="_blank"` and `rel` containing `noopener` and `noreferrer`. "Find chapter breaks" appears only with ≤ 3 files totalling > 2 h and no match, and never runs without a click.
- **Budget:** the pause step on a 10-file, 8 h set decodes ≤ 25% of the audio (assert the decoded seconds), and aborts cleanly when the files change mid-lookup.

## Acceptance
Each test above passes, and all existing tests (including FIX-50's) pass.
