# Bindery architecture (v0.2, Bindery Engineer)

Status: architecture approved; the M4B writer, ingest helpers and output defaults are prototyped and tested in `engine/` (see `engine/README.md`). Decisions below supersede v0.1.

Goal: drop in chapter MP3s, get one M4B with correct chapters, title/author/cover, that plays right in Apple Books and other players. 20-hour books in a normal laptop browser. Nothing is ever uploaded.

## Hard constraints that drive the design
1. M4B means AAC audio in an MP4 container. MP3-in-MP4 exists but Apple Books is unreliable with it, so we re-encode. That is the expensive step.
2. A 20 h book does not fit in RAM as PCM (1 h stereo float32 at 44.1 kHz is about 1.27 GB). Everything must stream: decode a little, encode a little, write to disk, repeat. decodeAudioData on whole files is ruled out.
3. Output size is 0.5 to 1.2 GB (64 to 128 kbps). It must be written to disk as we go, not held in an ArrayBuffer.

## Pipeline (all in one dedicated Web Worker; UI thread only renders progress)
1. **Ingest** (main thread, fast): read ID3v2 tags from each file header (`engine/src/id3.ts`: TIT2, TALB, TPE1, TPE2, TCOM, TRCK, TPOS, TYER/TDRC, APIC, plus the Xing/LAME header). Rules live in `engine/src/ingest.ts` (see "Ingest rules" below). User can reorder and rename.
2. **Decode**: streaming MP3 decode in the worker with a small WASM decoder (mpg123 build, e.g. the `mpg123-decoder` package). Same behavior in every browser, reads LAME/Xing headers so encoder delay and padding are trimmed, so chapter times are exact and joins are gapless. Feed it File.slice() chunks of ~1 MB.
3. **Normalize**: all chapters converted to ONE output format (see "Audio defaults"): one sample rate, one channel layout. Streaming resampler for minority-rate files; stereo downmixed to mono when the book is mono.
4. **Encode AAC-LC**: WebCodecs `AudioEncoder` with `mp4a.40.2` when `isConfigSupported` says yes (Chrome/Edge, recent Safari; must verify on our test matrix). Fallback for browsers without it (Firefox today): lazily loaded ffmpeg.wasm with its native `aac` encoder, fed raw PCM. Backpressure via `encodeQueueSize`. Bitrate per "Audio defaults" below.
5. **Mux**: our own small MP4 writer (about 600 lines, no dependency). Off-the-shelf muxers do not write the QuickTime chapter track Apple Books needs.
   - Encoded AAC frames are appended straight to a file in OPFS (Origin Private File System) via `createSyncAccessHandle` in the worker. Memory stays flat.
   - In memory we keep only the sample table: ~3.4 M frames for 20 h, 4 bytes each, about 14 MB. Fine.
   - At the end we build `moov` and produce the final file as `new Blob([ftyp+moov, opfsFile])` with moov first (fast start) without copying the audio. Offsets are computed knowing moov size up front; `co64` and a 64-bit mdat size are used automatically when the file passes 4 GiB.
6. **Save**: `showSaveFilePicker` streaming where available, otherwise a download of the disk-backed Blob. Clean up OPFS after.

## What goes in the file (the part that makes or breaks Apple Books)
- `ftyp` major brand `M4B `, compatible `M4B  M4A  mp42 isom` (audio/generic only; never a video brand such as `M4V `/`qt  `, which can make iOS open a video window).
- Audio `trak` with `esds` (AudioSpecificConfig from the encoder), `stts/stsz/stsc/stco|co64` (~1 s chunks), and an `edts/elst` that skips AAC priming (encoder delay) so time zero is real audio. Also `----:com.apple.iTunes:iTunSMPB` (delay/padding/length) for gapless-aware Apple players.
- **64-bit durations:** `mvhd`, `tkhd`, `mdhd` and `elst` switch to version 1 whenever any duration exceeds 2^31-1 in its timescale (some readers treat 32-bit values as signed: about 13.5 h at 44.1 kHz, 27 h at 22.05 kHz). Tested with synthetic 14 h and 28 h books at 44.1 kHz.
- **Chapters, two ways** for broad player support:
  - QuickTime chapter track: a `text` track (QuickTime `text` sample entry, byte-identical to ffmpeg's chapter track), in-movie but NOT enabled (tkhd flags = 2, as ffmpeg writes), one sample per chapter (u16 length + UTF-8 title + `encd` UTF-8 atom), durations from exact decoded sample counts, ALL samples contiguous in ONE chunk after the audio (BookPlayer misses scattered ones), referenced by the audio track via `tref/chap`. Apple Books, iOS, macOS, BookPlayer, VLC use this.
  - Nero `udta/chpl` (version 1, 100 ns units) with the same list. Many Android players and ffmpeg use this. Its count is one byte, so **`chpl` is omitted entirely above 255 chapters** (the text track still carries all of them).
- iTunes metadata in `moov/udta/meta/ilst`: `©nam` and `©alb` = title, `©ART` and `aART` = author, **`©wrt` = narrator** (not `©nrt`; Audiobookshelf and m4b tools read composer), `©day`, `©gen` = Audiobook, `desc`, `stik` = 2 (audiobook), `©too` = Bindery, `covr` (JPEG, type 13). All text UTF-8.

## Audio defaults (decided)
- **Channels and bitrate:** if every source is mono, or stereo that is dual-mono (L == R within ~-60 dBFS on three 1 s slices at 10/50/90 % of the file), output **64 kbps AAC-LC mono**. Otherwise **128 kbps AAC-LC stereo** (Apple's recommended floor for 44.1 kHz stereo). Never above the best source bitrate, rounded down to a standard step (16/24/32/48/64/96/128 kbps).
- **Sample rate:** never upsample needlessly. The book uses the **most common source sample rate** (ties: the lower rate); files at other rates are resampled to it. One sample rate and one channel layout per book. The Buried Giant (17 x 64 kbps mono 44.1 kHz) therefore encodes at 64 kbps mono 44.1 kHz (~351 MB).
- Implemented in `engine/src/defaults.ts` (`chooseOutputFormat`, `isDualMono`, `estimateOutputBytes`).

## Ingest rules (decided; `engine/src/ingest.ts`)
- **Order:** sort by disc + track ONLY if every file has a track number and no (disc, track) pair repeats; otherwise natural sort of the relative path for all files. Never mix the two. `missingTracks()` feeds the "Track 7 of 17 seems to be missing" note.
- **Names:** strip role tags like "(narrator)". Flip "Last, First" only for a single person (no `;`, `&`, " and ", Jr./Sr./II/III). Move a trailing ", The/A/An" to the front. Author comes from artist (TPE1); album artist only if artist is empty and not marked narrator.
- **Narrator:** a role-tagged field ("Horovitch, David (narrator)"), else composer if it differs from the author, else "Narrated by X" in the comment.
- **Chapter titles:** remove book title, author, "(NN of NN)" counters and leading 1-3 digit track numbers (4-digit numbers such as 1984 are kept). If the result is empty, a hash, or identical across files: "Part N".
- **Cover:** a dropped image named cover/folder/front, then the embedded APIC front cover, then the largest roughly square image (max(w,h)/min(w,h) <= 1.25). A non-square image is used only if it is the only image and there is no embedded art. Output is always JPEG, long side <= 2400 px, never cropped (`prepareCover`, OffscreenCanvas).
- **Chapter times** always come from decoded sample counts, never from tags or Xing headers.
- **Output filename:** `{Title} - {Author}.m4b`, sanitized, Unicode kept.

## Browser support target (to verify on real machines)
Chrome/Edge desktop: full fast path. Safari macOS: fast path if AudioEncoder AAC is supported, else fallback. Firefox: ffmpeg.wasm fallback (slower, about tens of minutes for 20 h; needs its own progress and ETA). Mobile: out of scope for v1 except as best effort.

## Performance budget
Fast path should do a 20 h book in a few minutes on a modern laptop (WebCodecs AAC is OS-backed). We show per-chapter progress, ETA, and keep the tab awake-friendly (no long main-thread tasks). Cancel must be instant and clean up OPFS.

## Failure handling
Corrupt frames are skipped and logged, not fatal. Non-MP3 drops are rejected at ingest with a clear message. Quota errors from OPFS (low disk) are caught before encoding by `navigator.storage.estimate()` against expected output size.

## Verification plan
Golden test set: tiny 3-chapter book, mixed sample rates, mono+stereo mix, VBR files with LAME headers, files with no tags, unicode titles, huge cover art, a 20 h synthetic book. Every output checked with ffprobe (chapters, duration within 1 frame per chapter), mp4dump box tree, and manually in Apple Books (macOS + iOS), VLC, BookPlayer, Audiobookshelf.

## Proposed build order
1. MP4 writer + chapter/metadata atoms, tested by muxing pre-encoded AAC. **Done** (`engine/`): verified with ffprobe, mp4dump, AtomicParsley, full ffmpeg decode, field-by-field parity with ffmpeg's chaptered m4b, the Critic's fixtures, 14 h/28 h/>4 GiB books and The Buried Giant. Apple Books check pending on Wyatt's Mac/iPhone.
2. Streaming decode + WebCodecs encode in a worker, OPFS sink.
3. Ingest/tag reading and ordering.
4. ffmpeg.wasm fallback.
5. 20 h stress run and the player matrix.
