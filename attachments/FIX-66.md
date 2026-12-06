# FIX-66: Exact MP3 part durations (CBR without Xing, large APE tail) + NBSP marker names

Apply on top of FIX-65 (live main-CpVbL-KS.js). Everything here is generic. No title, author or narrator literals may appear in app code; book data lives only in test fixtures.

## Problem (reproduced on a real 10-part OverDrive download)
Live shows the right 8 chapter names, but every length and start is late, and the total reads 8h 10m instead of 8h 08m. Running the shipped inspector (`Se` → `Te` in the pipeline chunk) on part 1 of the real files gives `durationEstimate` 2347.56 s (shown as 39:08). The true value is 2333.47 s (89,328 frames × 1152 / 44100). Across all 10 parts the inspector totals 29,455.6 s against a true 29,286.7 s, which is +168.9 s.

The files: ID3v2.3 head of 45,056 bytes, then plain CBR at 64 kbps / 44.1 kHz stereo with **no Xing/Info/VBRI header**, then an **APEv2 tag of about 41 KB (it holds a cover JPEG)**, then a 128-byte ID3v1 tag.

There are two bugs. Both are in the no-Xing CBR path:
1. **Bytes are divided by the first frame's size.** When `be()` finds a constant bitrate, the duration is `audioBytes / u.frameBytes`, where `u` is the first frame (208 bytes here, with no padding). At 44.1 kHz, 64 kbps frames alternate 208 and 209 bytes (average 208.98), so the frame count comes out 0.47 % high: about 11 s per part. The frame-counting path (`xe`) is skipped for CBR.
2. **An APE tag larger than the tail read isn't stripped.** `Ae()` reads only the last 16,384 bytes (`he`). It finds the APE footer and subtracts its size, then `return Math.max(tailStart, r)` clamps the result back to `tailStart`. About 24.8 KB of tag (≈3.1 s at 64 kbps) is counted as audio. Here `audioEnd` = size − 16384 = 18,737,591, where the correct value is 18,712,784.

With only bug 2 fixed, the total is still 29,424.5 s. With both fixed, as described below, the total is 29,286.54 s and every part is within 0.012 s of the decoded frame count.

## Fix
1. **Tail strip (`Ae`).** Compute `audioEnd` from the tag sizes declared in the ID3v1, Lyrics3v2 and APEv2 footers. Don't clamp to `tailStart`; clamp to `audioStart`, since a footer alone gives the size, so no extra read is needed. Keep the existing order (ID3v1, then Lyrics3, then APE), and handle the APE header flag (+32). If the computed end is not on a frame boundary, `xe` stops at the last whole frame anyway.
2. **Duration source, in this order:**
   - (a) A Xing/Info or VBRI header with a frame count: use it, as today.
   - (b) Otherwise, **count frames** with `xe()` between `audioOffset` and the corrected `audioEnd`, for CBR as well as VBR. Remove the `be()` shortcut from the duration path. It's cheap: about 0.8 s for 236 MB in Node with 1 MB chunks, and it runs in the existing 4-way parallel inspection.
   - (c) Use a bytes ÷ size estimate only if counting fails or is cancelled. In that case use the **average** frame size `samplesPerFrame / 8 × bitrate × 1000 / sampleRate` (208.98 here), never the first frame's byte length.
   - Keep the existing delay and padding handling as it is.
3. **One duration everywhere.** The same per-part duration (in samples) must drive all of these:
   - the FIX-65 marker offsets (cumulative start of each part)
   - the chapter list and its displayed lengths
   - the total runtime shown
   - the plan's file-based chapters
   - the M4B `chpl`/chapter-track times

   The cumulative offset of part *k* must equal the number of samples the encoder actually writes for parts 1…k−1. If the encoder trims encoder delay or padding per part, subtract the same amount in the offsets.
4. **NBSP rule (from the earlier FIX-66 draft, kept).** Continuation markers in real OverDrive files begin with six U+00A0 characters, for example `"\u00a0…\u00a0Day 2 - Morning (00:00)"`. Name cleaning and the continuation key treat all Unicode whitespace as whitespace: U+00A0, U+2000–U+200B, U+202F and U+3000. Use `/[\s\u00a0\u200b]+/g` and `.trim()`, never a space-only regex.

## Tests
1. **Real-files manifest (unit, no audio).** Load `FIX-65-fixtures/real-remains-expected.json`. For each of the 10 parts, feed `embeddedChapters()` with `{ tags: { mediaMarkers: mediaMarkersRaw }, duration: durationSeconds }`, where `durationSeconds` = frames × 1152 / 44100. Expect exactly 8 chapters, names exactly as in `expected.chapters` (no leading or trailing whitespace, no "(00:00)"), each start within ±0.1 s, and a total of 29,286.66 s, displayed as **8h 8m**:

   | # | Name | Start | Length shown |
   |---|---|---|---|
   | 1 | Prologue | 0:00:00.0 | 38:53 |
   | 2 | Day 1 - Evening | 0:38:53.5 | 49:57 |
   | 3 | Day 2 - Morning | 1:28:50.8 | 2:19:14 |
   | 4 | Day 2 - Afternoon | 3:48:04.7 | 29:57 |
   | 5 | Day 3 - Morning | 4:18:01.7 | 27:30 |
   | 6 | Day 3 - Evening | 4:45:32.0 | 2:01:40 |
   | 7 | Day 4 - Afternoon | 6:47:11.8 | 46:59 |
   | 8 | Day 6 - Evening | 7:34:11.1 | 33:56 |

2. **Inspector duration (unit, synthetic bytes are fine because this is byte layout, not book audio).** Build `[ID3v2 head][N CBR frames at 64 kbps / 44.1 kHz, with the padding bit set as an encoder would (208/209 alternating)][APEv2 tag: 32-byte header + items including a 40 KB binary item + 32-byte footer, header flag set][128-byte ID3v1]`, with no Xing header.
   - Expect `audioEnd` = the APE header offset.
   - Expect `durationEstimate` and `expectedDurationSeconds` within 0.03 s of N×1152/44100.
   - Repeat with the APE tag smaller than 16 KB, with no tail tags, with Lyrics3v2 plus ID3v1, and with a Xing header (frame count used).
   - Also cover a VBR file without Xing: the count is still exact.
3. **Live (real files, when the QA harness is available).** Load the 10 real parts. The lookup line shows the check icon and "Chapters from your files' chapter markers.", the chapter lengths match the table above (±1 s), and the total shows 8h 8m. The exported M4B's chapter starts (from `ffprobe -show_chapters`) are within 0.15 s of the table's starts, and the M4B duration is within 0.5 s of 29,286.7 s.
4. **Regression.** Every FIX-65 test and all earlier suites pass. Durations of fixtures with a Xing header don't change.

## Acceptance
All tests above pass.
