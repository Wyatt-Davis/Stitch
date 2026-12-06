# @bindery/engine v4 source (single upload)

Place every file below at the path in its heading, inside a local package folder (e.g. `packages/engine/`), aliased in the app as `@bindery/engine` (e.g. `"@bindery/engine": "file:./packages/engine"` in the app's package.json, or a vite/tsconfig alias to `packages/engine/src/index.ts`). Package `exports`: `.`→src/index.ts, `./vite`→src/vite.ts, `./worker`→src/worker.ts. TypeScript is consumed as source. Use unchanged. Replace the whole package.

## Integrating in the app (Vite)

```ts
// vite.config.ts
export default defineConfig({
  worker: { format: 'es' },                  // the engine worker is an ES module worker
  optimizeDeps: { exclude: ['@ffmpeg/core'] }, // serve the core as-is (it is loaded by URL)
});
```

```ts
import { createVitePipeline } from '@bindery/engine/vite';
import { inspectFiles, suggestBook, ERROR_CODES, type BookProgress, type BinderyError } from '@bindery/engine';

const bindery = createVitePipeline();         // one per page; cheap
const caps = await bindery.capabilities();    // { fastPath, fallback, opfs, detail }
if (!caps.opfs || !(caps.fastPath || caps.fallback)) showUnsupported();

// At drop time (main thread, < 50 ms per file, reads only head + tail):
const audio = files.filter((f) => !/\.(jpe?g|png)$/i.test(f.name));
const images = files.filter((f) => /\.(jpe?g|png)$/i.test(f.name));   // inspect sniffs images as 'jpeg'/'png' too
const inspections = await inspectFiles(audio);                      // [{ code?, rejected, durationEstimate, tags, ... }]
const sug = await suggestBook(audio.map((f) => f.name), inspections,
  await Promise.all(images.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
// sug.plan.chapters = [{ fileIndex, title }] in book order (rejected files left out), sug.metadata,
// sug.cover = { cover, otherImages, ... } (planCover), sug.method, sug.missingTracks, sug.rejected

// Make the book:
const ac = new AbortController();
const book = await bindery.createBook({
  files: audio, inspections,                   // same indices
  plan: sug.plan,                              // edited order/titles from the UI
  metadata: sug.metadata,                      // { title, author, narrator?, year?, genre?, description? }
  cover: chosenCoverBytesOrBlob ?? null,       // downscaled to <= 2400 px JPEG, never cropped
  onProgress: (p: BookProgress) => render(p),
  onRejected: (rejected) => showLeftOut(rejected),   // before encoding starts
  signal: ac.signal,                           // ac.abort() = instant cancel
});
// book.file: File (header + OPFS payload; audio is not copied into memory). book.filename, book.chapters,
// book.rejected, book.warnings, book.encoder ('webcodecs'|'ffmpeg'), book.timings, ...
save(book.file, book.filename);                // <a download> or showSaveFilePicker
await book.dispose();                          // AFTER the save finished: deletes the OPFS temp file
```

Not on Vite? Use `createPipeline({ createWorker: () => new Worker(new URL('@bindery/engine/worker', import.meta.url), { type: 'module' }), ffmpeg: { coreURL, wasmURL } })`
where `coreURL`/`wasmURL` point at `@ffmpeg/core/dist/esm/ffmpeg-core.js` and `ffmpeg-core.wasm` served by the app
(absolute URLs). `createVitePipeline({ coreURL, wasmURL })` overrides them too (e.g. a CDN).
No COOP/COEP headers and no SharedArrayBuffer are needed. The page must be a secure context (https or localhost).

### Progress events

```ts
interface BookProgress {
  phase: 'preparing' | 'encoding' | 'finalizing';
  chapterIndex: number;      // 0-based index into the accepted chapters being decoded
  chapterCount: number;
  decodedSeconds: number;    // output audio seconds done
  totalSeconds: number;      // header estimate, refined to exact as each file finishes
  fraction: number;          // 0..1 over the whole job: preparing 0-2 %, encoding 2-99 %, finalizing 99-100 %
  etaSeconds: number | null; // null until 10 s into encoding (then an EMA of the rate)
  elapsedSeconds: number;
  encoder?: 'webcodecs' | 'ffmpeg';
  detail?: string;           // preparing sub-step: 'analyzing' | 'checking-space' | 'loading-encoder'
}
```
At most one event per 200 ms, plus one whenever the chapter changes.

### Per-file problems (not errors)

`inspectFiles` at drop time, and `createBook` again as a backstop, report:

| code | where | meaning | UI copy (Designer) |
|---|---|---|---|
| `EMPTY_FILE` | rejected | 0 bytes | "This file is empty" |
| `NOT_AUDIO` | rejected | magic sniff says wav/flac/ogg/mp4/pdf/zip/image/text… (`sniffed`) | "This isn't an MP3 file" |
| `BAD_FILE` | rejected | no MPEG frame sync within 64 KB after the ID3 tag, unreadable, or nothing decodes | "Couldn't read this file" |
| `TRUNCATED` | kept + warning | Xing/Info byte count > actual by > 10 %, last frame cut mid-way, or decoded < 90 % of the header length | "This file seems cut off…" |
| `SKIPPED_FRAMES` | kept + warning (createBook only) | corrupt frames skipped mid-file (`detail` has the count) | informational |

`createBook` returns `rejected: [{ fileIndex, name, code, detail? }]` (every dropped
file the inspection rejected, plus any that decoded to nothing) and
`warnings: [{ fileIndex, name, code, detail }]`. Rejected files are reported
through `onRejected` before encoding starts.

**Only createBook can catch** (inspect reads just the head and tail):
corrupt frames in the middle (`SKIPPED_FRAMES`); a file whose frames all fail
to decode although the first frames look valid (`BAD_FILE`); a file cut on an
exact frame boundary whose Xing frame count promises more (`TRUNCATED` from the
decoded length). A file cut exactly on a frame boundary with **no** Xing/Info
header cannot be detected by either (nothing says how long it should be).

### Errors (`createBook` rejects with a `BinderyError`)

| code | when |
|---|---|
| `UNSUPPORTED_BROWSER` | no module worker / FileReaderSync / OPFS sync handles; or `encoder:'webcodecs'` forced where AAC encoding is unsupported |
| `NO_VALID_FILES` | every file was rejected (detail lists them) |
| `NO_SPACE` | `navigator.storage.estimate()` says the job won't fit (duration x bitrate/8 x 1.02 + cover + 1 MB), or a quota error while writing |
| `ENCODER_LOAD_FAILED` | the fallback core could not be fetched/instantiated (offline, wrong URL) |
| `ENCODER_FAILED` | the AAC encoder failed mid-way (detail has the encoder log tail) |
| `WRITE_FAILED` | OPFS write failed for another reason, or the finished temp file could not be opened |
| `CANCELLED` | `signal` aborted: rejects immediately, the worker is terminated, the temp file is deleted |
| `BAD_INPUT` | empty `files`/`plan`, a plan index without a file, an unreadable cover image |
| `INTERNAL` | a bug (detail has the stack) |

`error.fileIndex`/`fileName` are set when one file is at fault. Codes are stable; messages are developer English.

### Policies worth knowing
* **Cancel** rejects with `CANCELLED` at once. Chrome takes ~2.6 s to release a
  terminated worker's OPFS handle, so deletion retries in the background (up
  to 30 s). Files left by crashed tabs are deleted at the start of the next run
  (Web Lock `bindery-run:<id>` = still owned).
* **Blank author** is written as "Unknown Author" (`UNKNOWN_AUTHOR`); title defaults to "Untitled".
* **Different cover per chapter**: the first chapter's embedded front cover (other embedded art is ignored).
* **Space**: `estimateBookBytes(seconds, bitrate, coverBytes)`; `estimateOutputBytesForPlan({ durationSeconds, bitrate, coverBytes })`.

## Chapter title cleanup rule (normative; the UI must not reimplement it differently)
`cleanChapterTitle()` in `src/ingest.ts` is the single source of truth:
1. In the filename stem, `_` becomes a space; whitespace is collapsed and trimmed. Interior `-` and `.` are kept (`my-chapter` stays).
2. Strip a leading track number of 1–3 digits plus any following separators (space, `_`, `-`, `.`): `001 Intro` → `Intro`, `01_good` → `good`, `07 - Ch 7` → `Ch 7`, `02.my-chapter` → `my-chapter`. Never strip a 4-digit number (`1984` stays).
3. Remove the book title, the author and counters like `(02 of 17)`.
4. If the result is empty, or every file comes out the same, use `Part N`.
Error codes are final: `EMPTY_FILE`, `NOT_AUDIO`, `BAD_FILE`, `TRUNCATED` (plus pipeline-level `NO_SPACE`, `ENCODER_FAILED`, `CANCELLED`).

## Dependencies, WASM and how the engine loads them (NOT included)

No binaries or WASM are in this file. Install from npm at the versions in package.json (`npm install` inside the engine package, or add them to the app):
- `@ffmpeg/core` **0.12.10** (exact pin): single-thread ffmpeg.wasm, used only as the AAC fallback encoder. `src/vite.ts` imports `@ffmpeg/core?url` (ffmpeg-core.js) and `@ffmpeg/core/wasm?url` (ffmpeg-core.wasm) as Vite asset URLs and passes them to the worker, which fetches/instantiates them only when the fallback encoder is needed. Hence `optimizeDeps.exclude: ['@ffmpeg/core']`.
- `mpg123-decoder` **1.0.3** (exact pin): MP3 decoder; its WASM is embedded in the JS package, nothing to configure. Imported in src/decode.ts.
- Dev only (not needed at runtime): typescript, vite, tsx, playwright, @types/node.
Tests, fixtures, out/ and PROGRESS.md are omitted. Secure context (https/localhost) required; no COOP/COEP needed.

---

## `engine/package.json`

```json
{
  "name": "@bindery/engine",
  "version": "0.1.0",
  "private": true,
  "description": "Browser pipeline for Bindery: MP3 inspection, streaming decode/resample, AAC encode (WebCodecs or ffmpeg.wasm), and a streaming M4B muxer with chapters and iTunes metadata.",
  "type": "module",
  "main": "src/index.ts",
  "license": "UNLICENSED",
  "scripts": {
    "typecheck": "tsc -p tsconfig.lib.json && tsc -p tsconfig.json",
    "test": "npm run typecheck && tsx --test --test-concurrency=1 test/unit/*.test.ts test/integration/*.test.ts",
    "test:long": "tsx --test test/long/long-books.test.ts",
    "test:huge": "tsx --test test/long/huge-co64.test.ts",
    "test:book": "tsx --test test/long/buried-giant.test.ts",
    "test:all": "npm test && npm run test:book && npm run test:long && npm run test:huge",
    "test:browser": "tsx test/browser/run.ts --browser chrome && tsx test/browser/run.ts --browser firefox",
    "test:engine-all": "tsx test/engineAll.ts && bash test/verify-engine.sh"
  },
  "devDependencies": {
    "@types/node": "^26.6.6",
    "playwright": "^1.65.1",
    "tsx": "^4.23.15",
    "typescript": "^7.0.2",
    "vite": "^8.3.8"
  },
  "dependencies": {
    "@ffmpeg/core": "0.12.10",
    "mpg123-decoder": "1.0.3"
  },
  "exports": {
    ".": "./src/index.ts",
    "./vite": "./src/vite.ts",
    "./worker": "./src/worker.ts"
  }
}
```

## `engine/tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM"],
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "noUnusedLocals": true,
    "skipLibCheck": true
  },
  "include": ["src", "test"]
}
```

## `engine/tsconfig.lib.json`

```json
{
  // Library-only typecheck with NO Node types: proves src/ uses browser-safe APIs only.
  "extends": "./tsconfig.json",
  "compilerOptions": { "types": [] },
  "include": ["src"]
}
```

## `engine/src/aac.ts`

```ts
/**
 * AAC helpers: AudioSpecificConfig (ASC) construction/parsing and ADTS framing.
 *
 * WebCodecs `AudioEncoder` (codec 'mp4a.40.2', default `aac.format: 'aac'`)
 * emits raw AAC frames and gives the ASC in `decoderConfig.description`, so
 * the browser fast path needs none of this. ADTS parsing is for encoders that
 * emit ADTS (ffmpeg.wasm fallback, the Node test harness).
 */

/** MPEG-4 sampling frequency index table (ISO/IEC 14496-3, 1.6.3.4). */
export const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
] as const;

/**
 * Build a 2-byte AudioSpecificConfig.
 * @param objectType 2 = AAC-LC (the only profile Bindery uses).
 * @param channels 1..7 (channelConfiguration).
 */
export function buildAudioSpecificConfig(sampleRate: number, channels: number, objectType = 2): Uint8Array {
  const idx = AAC_SAMPLE_RATES.indexOf(sampleRate as (typeof AAC_SAMPLE_RATES)[number]);
  if (idx < 0) throw new Error(`Unsupported AAC sample rate ${sampleRate}`);
  if (channels < 1 || channels > 7) throw new Error(`Unsupported channel count ${channels}`);
  // 5 bits objectType | 4 bits freqIndex | 4 bits channelConfig | 3 bits (frameLength=1024, no core coder, no ext)
  const v = (objectType << 11) | (idx << 7) | (channels << 3);
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}

export interface AudioSpecificConfigInfo {
  objectType: number;
  sampleRate: number;
  channels: number;
}

/** Parse the basic fields of an AudioSpecificConfig (no explicit-rate / SBR extensions). */
export function parseAudioSpecificConfig(asc: Uint8Array): AudioSpecificConfigInfo {
  if (asc.length < 2) throw new Error('AudioSpecificConfig too short');
  const objectType = asc[0] >> 3;
  const idx = ((asc[0] & 0x07) << 1) | (asc[1] >> 7);
  const channels = (asc[1] >> 3) & 0x0f;
  if (objectType === 31 || idx === 15) throw new Error('Extended AudioSpecificConfig not supported');
  return { objectType, sampleRate: AAC_SAMPLE_RATES[idx], channels };
}

export interface AdtsFrame {
  /** Raw AAC payload (ADTS header and CRC stripped). A view into the input buffer. */
  data: Uint8Array;
  objectType: number;
  sampleRate: number;
  channels: number;
}

/**
 * Iterate the ADTS frames in `buf`. Yields raw access units (header removed).
 * Stops at the first incomplete frame; returns how many bytes were consumed via
 * the `consumed` field of the optional state object (for streaming use).
 */
export function* parseAdts(buf: Uint8Array, state: { consumed: number } = { consumed: 0 }): Generator<AdtsFrame> {
  let o = 0;
  while (o + 7 <= buf.length) {
    if (buf[o] !== 0xff || (buf[o + 1] & 0xf6) !== 0xf0) throw new Error(`ADTS sync lost at byte ${o}`);
    const protectionAbsent = buf[o + 1] & 0x01;
    const profile = buf[o + 2] >> 6; // objectType - 1
    const idx = (buf[o + 2] >> 2) & 0x0f;
    const channels = ((buf[o + 2] & 0x01) << 2) | (buf[o + 3] >> 6);
    const frameLength = ((buf[o + 3] & 0x03) << 11) | (buf[o + 4] << 3) | (buf[o + 5] >> 5);
    const rawBlocks = buf[o + 6] & 0x03;
    if (rawBlocks !== 0) throw new Error('ADTS frames with multiple raw data blocks are not supported');
    if (o + frameLength > buf.length) break;
    const headerLen = protectionAbsent ? 7 : 9;
    yield {
      data: buf.subarray(o + headerLen, o + frameLength),
      objectType: profile + 1,
      sampleRate: AAC_SAMPLE_RATES[idx],
      channels,
    };
    o += frameLength;
    state.consumed = o;
  }
}
```

## `engine/src/build.ts`

```ts
/**
 * buildBook: environment-agnostic orchestration (runs in the worker, and in
 * Node for tests). Inputs are synchronous files + their inspect() results.
 *
 *   inspect verdicts -> rejected (reported before encoding) -> format
 *   (dual-mono probe) -> space check -> ONE continuous encode of
 *   decode/downmix/resample PCM -> M4BWriter -> finalize.
 *
 * Chapter starts are cumulative OUTPUT sample counts per file (exact).
 */
import { chooseOutputFormat, isDualMono, type OutputFormat, type SourceFormat } from './defaults.ts';
import { SyncMp3Decoder, type SyncFile } from './decode.ts';
import { BookPcmSource, type SourceFileInput } from './source.ts';
import type { BookEncoder, EncoderConfig } from './encoder.ts';
import { BinderyError } from './errors.ts';
import { M4BWriter, type BookMetadata, type Chapter, type M4BLayout, type FinalizeOptions } from './mp4writer.ts';
import type { ByteSink } from './sink.ts';
import { ProgressTracker, type BookProgress } from './progress.ts';
import { REJECT_CODES, type FileRejection, type FileWarning, type InspectResult } from './inspect.ts';

/** One chapter per file, in book order. `fileIndex` indexes the `files` array. */
export interface PlanChapter {
  fileIndex: number;
  title: string;
}

export interface BookPlan {
  chapters: PlanChapter[];
  /** Output format. Default: chooseOutputFormat over the accepted files (with a dual-mono probe). */
  format?: OutputFormat;
}

export interface BuildOptions {
  files: readonly SyncFile[];
  /** inspect results, same indices as `files`. */
  inspections: readonly InspectResult[];
  plan: BookPlan;
  /** Book tags; `cover` already prepared (JPEG/PNG bytes). */
  metadata: BookMetadata;
  decoder: SyncMp3Decoder;
  /** Create the encoder once the format is known. */
  createEncoder(cfg: EncoderConfig): Promise<BookEncoder>;
  sink: ByteSink;
  onProgress?(p: BookProgress): void;
  /** Called once, before encoding starts, with files left out by inspection. */
  onRejected?(rejected: FileRejection[]): void;
  /** Throw (e.g. BinderyError NO_SPACE) if `bytes` won't fit. */
  checkSpace?(bytes: number): Promise<void>;
  /** Throws CANCELLED when set (checked between steps; the worker is terminated for instant cancel). */
  isCancelled?(): boolean;
  writer?: Pick<FinalizeOptions, 'textChapterTrack' | 'neroChapters' | 'forceCo64'>;
  /** Progress events at most this often (ms). Default 200. */
  progressIntervalMs?: number;
}

export interface BuildResult {
  header: Uint8Array;
  layout: M4BLayout;
  chapters: Chapter[];
  /** Per chapter: which file it came from. */
  chapterFileIndex: number[];
  rejected: FileRejection[];
  warnings: FileWarning[];
  format: OutputFormat;
  encoder: 'webcodecs' | 'ffmpeg';
  primingSource: string;
  encoderDelay: number;
  totalSamples: number;
  timings: { totalMs: number; prepareMs: number; encodeMs: number; finalizeMs: number; audioSeconds: number; speed: number };
}

/** Written as ©ART/aART when the author is empty. */
export const UNKNOWN_AUTHOR = 'Unknown Author';

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Expected output bytes: duration x bitrate/8 x 1.02 + cover + 1 MB (the space check). */
export function estimateBookBytes(durationSeconds: number, bitrate: number, coverBytes = 0): number {
  return Math.ceil(((durationSeconds * bitrate) / 8) * 1.02 + coverBytes + (1 << 20));
}

/**
 * Probe a stereo file for dual-mono (L == R) on three short slices (10/50/90 %).
 * Cheap: ~3 x 64 KB decoded.
 */
export function probeDualMono(file: SyncFile, inspect: InspectResult, decoder: SyncMp3Decoder): boolean {
  const start = inspect.audioOffset ?? 0;
  const span = (inspect.audioEnd ?? file.size) - start;
  if (span <= 0) return false;
  let checked = 0;
  for (const at of [0.1, 0.5, 0.9]) {
    decoder.resetSync();
    const s = start + Math.floor(span * at);
    const bytes = file.readSync(s, Math.min(file.size, s + (64 << 10)));
    const d = decoder.decode(bytes);
    // Skip the first ~2 frames after a mid-file resync (bit reservoir warm-up).
    const skip = Math.min(d.samples, 2304);
    const l = d.left.subarray(skip, d.samples), r = d.right.subarray(skip, d.samples);
    if (l.length < 1024) continue;
    if (!isDualMono(l, r)) return false;
    checked++;
  }
  return checked > 0;
}

export async function buildBook(o: BuildOptions): Promise<BuildResult> {
  const t0 = now();
  const cancelled = (): void => {
    if (o.isCancelled?.()) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
  };
  if (!o.plan?.chapters?.length) throw new BinderyError({ code: 'BAD_INPUT', message: 'plan.chapters is empty' });
  for (const c of o.plan.chapters)
    if (!(c.fileIndex >= 0 && c.fileIndex < o.files.length) || !o.inspections[c.fileIndex])
      throw new BinderyError({ code: 'BAD_INPUT', message: `plan refers to file ${c.fileIndex}, which has no file or inspection` });

  // 1. Rejections from inspection, reported before any encoding.
  // Every dropped file counts, whether or not the plan lists it (suggestBook leaves rejected files out of the plan).
  const isRejected = (r: InspectResult | undefined): boolean => !!r && (r.rejected || (!!r.code && REJECT_CODES.includes(r.code)));
  const rejected: FileRejection[] = [];
  o.files.forEach((f, i) => {
    const r = o.inspections[i];
    if (isRejected(r)) rejected.push({ fileIndex: i, name: f.name, code: r.code as FileRejection['code'], ...(r.detail ? { detail: r.detail } : {}) });
  });
  const accepted = o.plan.chapters.filter((c) => !isRejected(o.inspections[c.fileIndex]));
  o.onRejected?.(rejected.slice());
  if (!accepted.length) throw new BinderyError({ code: 'NO_VALID_FILES', message: 'None of the files can be used', detail: rejected.map((r) => `${r.name}: ${r.code}`).join('\n') });

  const totalEstimate = accepted.reduce((s, c) => s + o.inspections[c.fileIndex].durationEstimate, 0);
  const tracker = new ProgressTracker(totalEstimate, accepted.length, now);
  o.onProgress?.(tracker.preparing('analyzing'));

  // 2. Output format.
  let format = o.plan.format;
  if (!format) {
    const sources: SourceFormat[] = accepted.map((c) => {
      const r = o.inspections[c.fileIndex];
      const m = r.mpeg!;
      const src: SourceFormat = { sampleRate: m.sampleRate, channels: m.channels };
      const kbps = m.averageBitrateKbps ?? m.bitrateKbps;
      if (kbps) src.bitrateKbps = kbps;
      return src;
    });
    // Dual-mono probing is only needed while the book could still be mono.
    for (let i = 0; i < sources.length; i++) {
      if (sources[i].channels !== 2) continue;
      const c = accepted[i];
      sources[i].dualMono = probeDualMono(o.files[c.fileIndex], o.inspections[c.fileIndex], o.decoder);
      if (!sources[i].dualMono) break;
    }
    format = chooseOutputFormat(sources);
  }
  cancelled();

  // 3. Space.
  const coverBytes = o.metadata.cover?.bytes.length ?? 0;
  o.onProgress?.(tracker.preparing('checking-space'));
  await o.checkSpace?.(estimateBookBytes(totalEstimate, format.bitrate, coverBytes));
  cancelled();

  // 4. Encoder.
  o.onProgress?.(tracker.preparing('loading-encoder'));
  const encoder = await o.createEncoder({ sampleRate: format.sampleRate, channels: format.channels, bitrate: format.bitrate });
  cancelled();
  const prepareMs = now() - t0;

  // 5. Encode everything as one stream.
  const inputs: SourceFileInput[] = accepted.map((c) => ({ fileIndex: c.fileIndex, file: o.files[c.fileIndex], inspect: o.inspections[c.fileIndex] }));
  let known = 0; // seconds of finished files, decoded length
  let pendingEstimate = totalEstimate;
  const source = new BookPcmSource(inputs, { sampleRate: format.sampleRate, channels: format.channels }, o.decoder, {
    onFileEnd: (st) => {
      known += st.outputSamples / format!.sampleRate;
      pendingEstimate -= o.inspections[st.fileIndex].durationEstimate;
      tracker.setTotalSeconds(known + Math.max(0, pendingEstimate));
    },
  });
  const interval = o.progressIntervalMs ?? 200;
  let lastEmit = 0;
  let lastChapter = -1;
  const emit = (force = false): void => {
    if (!o.onProgress) return;
    const t = now();
    const ch = Math.max(0, Math.min(source.current, inputs.length - 1));
    if (!force && t - lastEmit < interval && ch === lastChapter) return;
    lastEmit = t;
    lastChapter = ch;
    o.onProgress(tracker.encoding(ch, source.outputSeconds, encoder.kind));
  };
  emit(true);

  let writer: M4BWriter | null = null;
  const tEnc = now();
  const info = await encoder.run(
    () => {
      if (o.isCancelled?.()) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
      const p = source.next();
      emit();
      return p;
    },
    (frame, inf) => {
      writer ??= new M4BWriter(
        { sampleRate: format!.sampleRate, channels: format!.channels, audioSpecificConfig: inf.asc, encoderDelay: inf.encoderDelay, bitrate: format!.bitrate },
        o.sink,
      );
      writer.addFrame(frame, 1024);
    },
  ).finally(() => encoder.close());
  const encodeMs = now() - tEnc;
  const finalWriter = writer as M4BWriter | null;
  if (!finalWriter) throw new BinderyError({ code: 'NO_VALID_FILES', message: 'No audio could be decoded from any file', detail: source.rejected.map((r) => `${r.name}: ${r.detail}`).join('\n') });

  // 6. Chapters from exact counts (files that decoded to nothing drop out).
  o.onProgress?.(tracker.finalizing(encoder.kind));
  const tFin = now();
  const chapters: Chapter[] = [];
  const chapterFileIndex: number[] = [];
  let at = 0;
  for (const st of source.stats) {
    if (st.outputSamples === 0) continue;
    const pc = accepted.find((c) => c.fileIndex === st.fileIndex)!;
    chapters.push({ title: pc.title, startSample: at });
    chapterFileIndex.push(st.fileIndex);
    at += st.outputSamples;
  }
  // Players show a blank author badly; same fallback the old harness used.
  const metadata = { ...o.metadata, title: o.metadata.title?.trim() || 'Untitled', author: o.metadata.author?.trim() || UNKNOWN_AUTHOR };
  const header = finalWriter.finalize({ chapters, metadata, totalSamples: at, ...o.writer });
  const finalizeMs = now() - tFin;
  const totalMs = now() - t0;
  const audioSeconds = at / format.sampleRate;
  return {
    header,
    layout: finalWriter.layout!,
    chapters,
    chapterFileIndex,
    rejected: [...rejected, ...source.rejected],
    warnings: source.warnings,
    format,
    encoder: encoder.kind,
    primingSource: encoder.primingSource,
    encoderDelay: info.encoderDelay,
    totalSamples: at,
    timings: { totalMs, prepareMs, encodeMs, finalizeMs, audioSeconds, speed: audioSeconds / (totalMs / 1000) },
  };
}
```

## `engine/src/bytes.ts`

```ts
/**
 * Tiny big-endian byte builder used to serialise MP4 boxes.
 *
 * Grows by doubling, so building a moov with a multi-million-entry `stsz`
 * table stays O(n). Nested boxes are written with {@link ByteWriter.box},
 * which reserves the 32-bit size field and patches it when the body is done.
 */
export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  /** Number of bytes written so far (also the current write position). */
  length = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const need = this.length + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): this {
    this.ensure(1);
    this.view.setUint8(this.length, v);
    this.length += 1;
    return this;
  }
  u16(v: number): this {
    this.ensure(2);
    this.view.setUint16(this.length, v);
    this.length += 2;
    return this;
  }
  u24(v: number): this {
    return this.u8((v >>> 16) & 0xff).u16(v & 0xffff);
  }
  u32(v: number): this {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0);
    this.length += 4;
    return this;
  }
  /** 64-bit unsigned from a JS number (exact up to 2^53, far beyond any audiobook). */
  u64(v: number): this {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`u64 out of range: ${v}`);
    return this.u32(Math.floor(v / 0x100000000)).u32(v % 0x100000000);
  }
  i16(v: number): this {
    this.ensure(2);
    this.view.setInt16(this.length, v);
    this.length += 2;
    return this;
  }
  bytes(b: Uint8Array | ArrayLike<number>): this {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
    return this;
  }
  zeros(n: number): this {
    this.ensure(n);
    this.buf.fill(0, this.length, this.length + n);
    this.length += n;
    return this;
  }
  /** Four-character code, e.g. 'moov'. Accepts '©nam' (© is written as 0xA9). */
  fourcc(code: string): this {
    const b = fourccBytes(code);
    return this.bytes(b);
  }

  /** Write a box: [size u32][type][body]. Size is patched after `body` runs. */
  box(type: string, body: (w: this) => void): this {
    const start = this.length;
    this.u32(0).fourcc(type);
    body(this);
    const size = this.length - start;
    if (size > 0xffffffff) throw new RangeError(`box ${type} too large`);
    this.view.setUint32(start, size);
    return this;
  }
  /** Full box: box + 1-byte version + 3-byte flags. */
  fullBox(type: string, version: number, flags: number, body: (w: this) => void): this {
    return this.box(type, (w) => {
      w.u8(version).u24(flags);
      body(w);
    });
  }

  /** A copy of the written bytes (exactly `length` long). */
  toBytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** Encode a fourcc. Characters must be Latin-1 (©=0xA9), exactly 4 of them. */
export function fourccBytes(code: string): Uint8Array {
  if (code.length !== 4) throw new Error(`fourcc must be 4 chars: "${code}"`);
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const c = code.charCodeAt(i);
    if (c > 0xff) throw new Error(`fourcc char out of Latin-1: "${code}"`);
    out[i] = c;
  }
  return out;
}

const utf8 = new TextEncoder();
/** UTF-8 encode a string. */
export function utf8Bytes(s: string): Uint8Array {
  return utf8.encode(s);
}

/**
 * UTF-8 encode, truncated to at most `maxBytes` without splitting a code point.
 */
export function utf8Truncated(s: string, maxBytes: number): Uint8Array {
  const b = utf8.encode(s);
  if (b.length <= maxBytes) return b;
  let end = maxBytes;
  // Step back over continuation bytes (10xxxxxx) so we cut on a boundary.
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.slice(0, end);
}

/** Growable typed array of uint32 values (used for the per-frame size table). */
export class U32List {
  data: Uint32Array;
  length = 0;
  constructor(initialCapacity = 1 << 16) {
    this.data = new Uint32Array(initialCapacity);
  }
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  get(i: number): number {
    return this.data[i];
  }
}

/** Growable list of float64 (used for chunk offsets, which may exceed 2^32). */
export class F64List {
  data: Float64Array;
  length = 0;
  constructor(initialCapacity = 1 << 12) {
    this.data = new Float64Array(initialCapacity);
  }
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  get(i: number): number {
    return this.data[i];
  }
}
```

## `engine/src/decode.ts`

```ts
/**
 * Synchronous MP3 decoding with mpg123-decoder (pinned 1.0.3).
 *
 * Why synchronous: the ffmpeg fallback runs ONE continuous encode inside
 * `core.exec()`, which pulls PCM through an Emscripten device callback. That
 * callback cannot await, so file reads (FileReaderSync in the worker,
 * fs.readSync in Node) and decoding must be synchronous. MPEGDecoder.decode()
 * already is; its reset() is not (it re-instantiates wasm), so `resetSync()`
 * recreates only the decoder handle inside the same wasm instance. That pokes
 * at MPEGDecoder internals; test/unit/decode.test.ts guards it.
 *
 * Gapless (LAME delay/padding) trimming is done by mpg123 itself
 * (enableGapless); its output length matches ffmpeg's on every fixture.
 */
import { MPEGDecoder } from 'mpg123-decoder';

/** A file that can be read synchronously by byte range. */
export interface SyncFile {
  readonly name: string;
  readonly size: number;
  /** Bytes [start, end). May return fewer bytes only at end of file. */
  readSync(start: number, end: number): Uint8Array;
}

/** Wrap a browser File/Blob with FileReaderSync (dedicated workers only). */
export function fileReaderSyncFile(file: { name?: string; size: number; slice(a: number, b: number): unknown }): SyncFile {
  const FRS = (globalThis as unknown as { FileReaderSync?: new () => { readAsArrayBuffer(b: unknown): ArrayBuffer } }).FileReaderSync;
  if (!FRS) throw new Error('FileReaderSync is not available (must run in a dedicated worker)');
  const reader = new FRS();
  return {
    name: file.name ?? '',
    size: file.size,
    readSync: (start, end) => new Uint8Array(reader.readAsArrayBuffer(file.slice(start, end))),
  };
}

export interface DecodedChunk {
  /** Always two planes (mpg123 output); for mono sources both are identical. */
  left: Float32Array;
  right: Float32Array;
  samples: number;
  sampleRate: number;
  /** Decoder errors (corrupt frames skipped) in this chunk. */
  errors: number;
}

interface Internals {
  _common: { wasm: Record<string, (...a: number[]) => number>; allocateTypedArray(n: number, t: typeof Uint32Array): { ptr: number; buf: Uint32Array } };
  _decoder: number;
  _inputBytes: number;
  _outputSamples: number;
  _frameNumber: number;
  _sampleRate: number;
}

export class SyncMp3Decoder {
  private dec: MPEGDecoder;
  private handlePtr: { ptr: number; buf: Uint32Array } | null = null;
  private constructor(dec: MPEGDecoder) {
    this.dec = dec;
  }

  static async create(): Promise<SyncMp3Decoder> {
    const dec = new MPEGDecoder({ enableGapless: true });
    await dec.ready;
    const d = new SyncMp3Decoder(dec);
    // Silence the library's console.error per corrupt frame; we count them instead.
    return d;
  }

  /** Start a new stream (next file) without leaving the current task. */
  resetSync(): void {
    const i = this.dec as unknown as Internals;
    const wasm = i._common.wasm;
    wasm.mpeg_frame_decoder_destroy(i._decoder);
    this.handlePtr ??= i._common.allocateTypedArray(1, Uint32Array);
    const err = wasm.mpeg_frame_decoder_create(this.handlePtr.ptr, 1);
    if (err) throw new Error(`mpg123 decoder create failed (${err})`);
    i._decoder = this.handlePtr.buf[0];
    i._inputBytes = 0;
    i._outputSamples = 0;
    i._frameNumber = 0;
    i._sampleRate = 0;
  }

  decode(bytes: Uint8Array): DecodedChunk {
    const origErr = console.error;
    console.error = () => {};
    try {
      const r = this.dec.decode(bytes);
      const [left, right] = r.channelData;
      return {
        left: left ?? new Float32Array(0),
        right: right ?? left ?? new Float32Array(0),
        samples: r.samplesDecoded,
        sampleRate: r.sampleRate,
        errors: r.errors.length,
      };
    } finally {
      console.error = origErr;
    }
  }

  free(): void {
    this.dec.free();
  }
}

/** Read size scaled to ~20 s of audio (keeps decoded memory flat), 16 KB..1 MB. */
export function chunkBytesFor(bitrateKbps: number | undefined): number {
  const kbps = bitrateKbps && bitrateKbps > 0 ? bitrateKbps : 128;
  return Math.max(16 << 10, Math.min(1 << 20, Math.round((kbps * 1000 * 20) / 8)));
}
```

## `engine/src/defaults.ts`

```ts
/**
 * Output format defaults (see ARCHITECTURE.md "Audio defaults").
 *
 * - Channels/bitrate: 64 kbps AAC-LC mono when every source is mono or
 *   dual-mono (stereo with L == R); otherwise 128 kbps stereo. Never above the
 *   best source bitrate (rounded down to a standard step: 16/24/32/48/64/96/128).
 * - Sample rate: never upsample. The book uses the most common source rate
 *   (ties: the lower rate, so nothing is upsampled needlessly); other files are
 *   resampled to it. One sample rate and one channel layout per book.
 */

export interface SourceFormat {
  sampleRate: number;
  channels: number;
  /** Source bitrate in kbps (average for VBR). Unknown = no cap. */
  bitrateKbps?: number;
  /** True if a stereo source was detected as dual-mono (see isDualMono). */
  dualMono?: boolean;
}

export interface OutputFormat {
  sampleRate: number;
  channels: 1 | 2;
  /** bits per second */
  bitrate: number;
}

export const BITRATE_STEPS_KBPS = [16, 24, 32, 48, 64, 96, 128] as const;
/** Rates AAC-LC (and WebCodecs AudioEncoder) handle everywhere we care about. */
const AAC_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

export function chooseOutputFormat(sources: readonly SourceFormat[]): OutputFormat {
  if (sources.length === 0) throw new Error('no sources');
  const mono = sources.every((s) => s.channels === 1 || s.dualMono === true);

  // Most common rate; ties go to the lower rate (never upsample needlessly).
  const counts = new Map<number, number>();
  for (const s of sources) counts.set(s.sampleRate, (counts.get(s.sampleRate) ?? 0) + 1);
  let sampleRate = 0;
  let best = -1;
  for (const [rate, n] of counts) if (n > best || (n === best && rate < sampleRate)) [sampleRate, best] = [rate, n];
  if (!AAC_RATES.includes(sampleRate)) sampleRate = AAC_RATES.filter((r) => r <= sampleRate).pop() ?? 8000;

  let kbps = mono ? 64 : 128;
  const known = sources.map((s) => s.bitrateKbps).filter((b): b is number => typeof b === 'number' && b > 0);
  if (known.length === sources.length) {
    const top = Math.max(...known);
    const cap = [...BITRATE_STEPS_KBPS].reverse().find((s) => s <= top) ?? BITRATE_STEPS_KBPS[0];
    kbps = Math.min(kbps, cap);
  }
  return { sampleRate, channels: mono ? 1 : 2, bitrate: kbps * 1000 };
}

/**
 * Dual-mono detection on decoded PCM: true if left and right are identical
 * within `tolerance` (default -60 dBFS, ~0.001) on every inspected sample.
 * Call it on a few slices of decoded audio (e.g. 3 x 1 s at 10/50/90 % of
 * the file); it is cheap and needs no extra decoding beyond what we do anyway.
 */
export function isDualMono(left: Float32Array, right: Float32Array, tolerance = 0.001): boolean {
  if (left.length !== right.length || left.length === 0) return false;
  for (let i = 0; i < left.length; i++) if (Math.abs(left[i] - right[i]) > tolerance) return false;
  return true;
}

/**
 * Expected output size in bytes (audio + container overhead + cover).
 * Use with `navigator.storage.estimate()` before starting; ask for ~1.1x.
 */
export function estimateOutputBytes(durationSeconds: number, bitrate: number, coverBytes = 0, sampleRate = 44100): number {
  const audio = (durationSeconds * bitrate) / 8;
  const tables = ((durationSeconds * sampleRate) / 1024) * 4; // stsz entries
  return Math.ceil(audio * 1.005 + tables + coverBytes + 64 * 1024);
}
```

## `engine/src/encode-ffmpeg.ts`

```ts
/**
 * Fallback AAC encoder: ffmpeg's native AAC encoder compiled to wasm
 * (@ffmpeg/core 0.12, single-thread build: no SharedArrayBuffer, no COOP/COEP).
 *
 * The whole book is ONE `ffmpeg -f f32le -i /dev/bindery-pcm ... -f adts
 * /dev/bindery-aac` run. Both paths are Emscripten character devices:
 * ffmpeg's reads call `pull()` synchronously (decode + resample happen inside
 * the read callback) and its 256 KB output writes are parsed as ADTS and
 * handed to `onFrame` (which writes to the OPFS sync handle). Nothing large
 * is ever held in wasm memory, and the encode is truly continuous, so it is
 * gapless and identical to a single-pass file encode (byte-for-byte, tested).
 *
 * Why not segments: separate ffmpeg runs restart rate control and block
 * switching; measured seams had local error bursts up to 87x the single-pass
 * level 5-8 frames after the cut, and no overlap size fixed it reliably.
 *
 * This needs a synchronous file reader (FileReaderSync in the worker).
 * Output: raw AAC frames (ADTS stripped), encoderDelay 1024.
 */
import { parseAdts, buildAudioSpecificConfig } from './aac.ts';
import { BinderyError } from './errors.ts';
import { now, type BookEncoder, type EncodedStreamInfo, type EncoderConfig, type FrameCallback, type PcmPull } from './encoder.ts';

interface FsStream { [k: string]: unknown }
interface DeviceOps {
  open(s: FsStream): void;
  close(s: FsStream): void;
  read(s: FsStream, buf: Int8Array | Uint8Array, off: number, len: number, pos: number): number;
  write(s: FsStream, buf: Int8Array | Uint8Array, off: number, len: number, pos: number): number;
}

/** The subset of the @ffmpeg/core module we use. */
export interface FfmpegCore {
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
    makedev(major: number, minor: number): number;
    registerDevice(dev: number, ops: DeviceOps): void;
    mkdev(path: string, dev: number): void;
    analyzePath?(path: string): { exists: boolean };
  };
  exec(...args: string[]): number;
  ret: number;
  reset(): void;
  setLogger(fn: (e: { type: string; message: string }) => void): void;
}

/** ffmpeg's AAC encoder always primes with exactly one frame. */
export const FFMPEG_AAC_PRIMING = 1024;
const PCM_DEV = '/dev/bindery-pcm';
const AAC_DEV = '/dev/bindery-aac';

export class FfmpegBookEncoder implements BookEncoder {
  readonly kind = 'ffmpeg' as const;
  readonly primingSource = 'ffmpeg-fixed';
  encodeMs = 0;
  private log: string[] = [];
  private static devicesReady = new WeakSet<object>();
  private pull: PcmPull | null = null;
  private onFrame: FrameCallback | null = null;
  private pending: Uint8Array = new Uint8Array(0);
  private pendingOff = 0;
  private adtsBuf = new Uint8Array(0);
  private error: unknown = null;
  private readonly info: EncodedStreamInfo;
  private closed = false;

  constructor(private readonly core: FfmpegCore, private readonly cfg: EncoderConfig) {
    this.info = { asc: buildAudioSpecificConfig(cfg.sampleRate, cfg.channels), encoderDelay: FFMPEG_AAC_PRIMING };
    core.setLogger((e) => {
      this.log.push(e.message);
      if (this.log.length > 50) this.log.shift();
    });
    this.installDevices();
  }

  private installDevices(): void {
    if (FfmpegBookEncoder.devicesReady.has(this.core)) {
      (this.core as unknown as { __binderyEncoder: FfmpegBookEncoder }).__binderyEncoder = this;
      return;
    }
    const FS = this.core.FS;
    const holder = this.core as unknown as { __binderyEncoder: FfmpegBookEncoder };
    holder.__binderyEncoder = this;
    const ops: DeviceOps = {
      open: (s) => { s.seekable = false; },
      close: () => {},
      read: (_s, buf, off, len) => holder.__binderyEncoder.devRead(buf, off, len),
      write: (_s, buf, off, len) => holder.__binderyEncoder.devWrite(buf, off, len),
    };
    const dev = FS.makedev(97, 0);
    FS.registerDevice(dev, ops);
    FS.mkdev(PCM_DEV, dev);
    FS.mkdev(AAC_DEV, dev);
    FfmpegBookEncoder.devicesReady.add(this.core);
  }

  /** Called by ffmpeg (inside exec) for input bytes. Returns 0 at end of book. */
  private devRead(buf: Int8Array | Uint8Array, off: number, len: number): number {
    if (this.error || this.closed) return 0;
    try {
      while (this.pendingOff >= this.pending.length) {
        const planes = this.pull!();
        if (!planes) return 0;
        this.pending = interleave(planes, this.cfg.channels);
        this.pendingOff = 0;
      }
      const n = Math.min(len, this.pending.length - this.pendingOff);
      new Uint8Array(buf.buffer, buf.byteOffset + off, n).set(this.pending.subarray(this.pendingOff, this.pendingOff + n));
      this.pendingOff += n;
      return n;
    } catch (e) {
      // Errors from decoding/reading surface after exec returns.
      this.error = e;
      return 0;
    }
  }

  /** Called by ffmpeg (inside exec) with ADTS output. */
  private devWrite(buf: Int8Array | Uint8Array, off: number, len: number): number {
    if (this.error) return len;
    try {
      // Emscripten hands us HEAP8 (signed); view the same bytes unsigned.
      const chunk = new Uint8Array(buf.buffer, buf.byteOffset + off, len);
      let data: Uint8Array;
      if (this.adtsBuf.length) {
        data = new Uint8Array(this.adtsBuf.length + len);
        data.set(this.adtsBuf);
        data.set(chunk, this.adtsBuf.length);
      } else data = chunk;
      const state = { consumed: 0 };
      for (const f of parseAdts(data, state)) {
        if (f.sampleRate !== this.cfg.sampleRate || f.channels !== this.cfg.channels) throw new Error('unexpected ADTS stream format');
        this.onFrame!(f.data, this.info);
      }
      this.adtsBuf = data.slice(state.consumed);
    } catch (e) {
      this.error = e;
    }
    return len;
  }

  async run(pull: PcmPull, onFrame: FrameCallback): Promise<EncodedStreamInfo> {
    this.pull = pull;
    this.onFrame = onFrame;
    const t0 = now();
    let threw: unknown = null;
    try {
      this.core.exec(
        '-hide_banner', '-loglevel', 'error',
        '-f', 'f32le', '-ar', String(this.cfg.sampleRate), '-ac', String(this.cfg.channels), '-i', PCM_DEV,
        '-c:a', 'aac', '-b:a', String(this.cfg.bitrate), '-f', 'adts', '-y', AAC_DEV,
      );
    } catch (e) {
      threw = e;
    }
    const ret = this.core.ret;
    this.core.reset();
    this.encodeMs += now() - t0;
    if (this.error) throw this.error;
    if (this.closed) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    if (threw || ret !== 0)
      throw new BinderyError({ code: 'ENCODER_FAILED', message: `ffmpeg failed (${ret})`, detail: `${threw ? String((threw as Error)?.message ?? threw) + '\n' : ''}${this.log.join('\n')}` });
    if (this.adtsBuf.length) throw new BinderyError({ code: 'ENCODER_FAILED', message: `${this.adtsBuf.length} trailing bytes of incomplete ADTS` });
    return this.info;
  }

  close(): void {
    this.closed = true;
  }
}

function interleave(planes: readonly Float32Array[], channels: number): Uint8Array {
  if (channels === 1) {
    const p = planes[0];
    return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
  }
  const l = planes[0], r = planes[1] ?? planes[0];
  const out = new Float32Array(l.length * 2);
  for (let i = 0; i < l.length; i++) {
    out[2 * i] = l[i];
    out[2 * i + 1] = r[i];
  }
  return new Uint8Array(out.buffer);
}

/**
 * Load @ffmpeg/core inside a worker. `coreURL` is the ESM ffmpeg-core.js,
 * `wasmURL` the 32 MB ffmpeg-core.wasm (both served by the app; see README).
 */
export async function loadFfmpegCore(coreURL: string, wasmURL: string): Promise<FfmpegCore> {
  try {
    const mod = (await import(/* @vite-ignore */ coreURL)) as { default: (opts: object) => Promise<FfmpegCore> };
    return await mod.default({
      // @ffmpeg/core resolves its wasm through this hash-encoded URL (same trick as @ffmpeg/ffmpeg).
      mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL: '' }))}`,
    });
  } catch (e) {
    throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'Could not load the fallback AAC encoder', detail: String((e as Error)?.message ?? e) });
  }
}
```

## `engine/src/encode-webcodecs.ts`

```ts
/**
 * Fast path: WebCodecs AudioEncoder ('mp4a.40.2', raw AAC with the ASC in
 * decoderConfig.description). Runs in the worker.
 *
 * Priming (encoder delay), which goes into the edit list, differs by
 * platform: Chrome/FFmpeg 1024, Chrome on macOS (AudioToolbox) 2112 with a
 * first timestamp of 0, Windows Media Foundation unknown, Safari 2112 and
 * it also mutes the first 1024 input samples. So:
 *
 *  1. We always prepend LEAD_PAD (1024) samples of silence, so a muted start
 *     never eats real audio.
 *  2. The delay is MEASURED once per format: encode a short test burst with a
 *     throwaway encoder, decode it with AudioDecoder, and cross-correlate to
 *     find where input sample 0 lands. encoderDelay = LEAD_PAD + measured.
 *  3. If measurement is impossible or implausible: a negative first chunk
 *     timestamp gives the delay directly; else a UA default (Apple 2112, others 1024).
 *
 * `primingSource` records which rule was used ('measured' | 'timestamp' |
 * 'default-mac' | 'default'). This path is UNVERIFIED for AAC on real
 * hardware here (no Linux browser encodes AAC); the plumbing and the
 * calibration are tested with Opus in Chromium.
 */
import { buildAudioSpecificConfig } from './aac.ts';
import { BinderyError } from './errors.ts';
import { now, type BookEncoder, type EncodedStreamInfo, type EncoderConfig, type FrameCallback, type PcmPull } from './encoder.ts';

export const LEAD_PAD = 1024;
/** Max chunks waiting in the encoder before we wait for 'dequeue'. */
const MAX_QUEUE = 8;

export interface WebCodecsOptions {
  /** Codec string. Default 'mp4a.40.2'. Tests use 'opus' to exercise the plumbing. */
  codec?: string;
  /** Skip calibration and use this delay (samples, excluding LEAD_PAD). */
  knownDelay?: number;
}

function audioEncoderConfig(cfg: EncoderConfig, codec: string): AudioEncoderConfig {
  const c: AudioEncoderConfig = { codec, sampleRate: cfg.sampleRate, numberOfChannels: cfg.channels, bitrate: cfg.bitrate };
  if (codec.startsWith('mp4a')) (c as AudioEncoderConfig & { aac?: { format: string } }).aac = { format: 'aac' };
  return c;
}

/** True when this browser can encode `cfg` with WebCodecs (the fast path). */
export async function webCodecsSupported(cfg: EncoderConfig, codec = 'mp4a.40.2'): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return false;
  try {
    const r = await AudioEncoder.isConfigSupported(audioEncoderConfig(cfg, codec));
    return !!r.supported;
  } catch {
    return false;
  }
}

function isApple(): boolean {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return /Macintosh|Mac OS X|iPhone|iPad/.test(ua);
}

function makeAudioData(planes: readonly Float32Array[], sampleRate: number, timestampSamples: number): AudioData {
  const n = planes[0].length;
  const data = new Float32Array(n * planes.length);
  planes.forEach((p, c) => data.set(p, c * n));
  return new AudioData({
    format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: planes.length,
    timestamp: Math.round((timestampSamples * 1e6) / sampleRate), data,
  });
}

/** Deterministic test burst: band-limited noise with a sharp onset (good correlation peak). */
function testBurst(n: number, sampleRate: number): Float32Array {
  const out = new Float32Array(n);
  let seed = 12345;
  let lp = 0;
  const a = Math.min(0.9, 4000 / sampleRate);
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const w = (seed / 0xffffffff) * 2 - 1;
    lp += a * (w - lp);
    out[i] = 0.5 * lp * Math.min(1, i / 8);
  }
  return out;
}

export interface CalibrationResult {
  /** Samples of delay added by encoder+decoder (excludes LEAD_PAD). */
  delay: number;
  /** Normalised correlation at the peak (0..1); low means unreliable. */
  confidence: number;
  firstTimestampUs: number;
}

/**
 * Measure the encoder delay: encode [LEAD_PAD zeros, burst], decode, and
 * find the burst's position in the decoded output by cross-correlation.
 */
export async function calibrateDelay(cfg: EncoderConfig, codec = 'mp4a.40.2'): Promise<CalibrationResult> {
  const sr = cfg.sampleRate;
  const burstLen = 8192;
  const burst = testBurst(burstLen, sr);
  const chunks: EncodedAudioChunk[] = [];
  let description: BufferSource | undefined;
  let firstTs = NaN;
  let err: unknown = null;
  const enc = new AudioEncoder({
    output: (c, meta) => {
      if (Number.isNaN(firstTs)) firstTs = c.timestamp;
      if (meta?.decoderConfig?.description && !description) description = meta.decoderConfig.description as BufferSource;
      chunks.push(c);
    },
    error: (e) => (err = e),
  });
  enc.configure(audioEncoderConfig(cfg, codec));
  const total = LEAD_PAD + burstLen + 4096;
  const planes = Array.from({ length: cfg.channels }, () => {
    const p = new Float32Array(total);
    p.set(burst, LEAD_PAD);
    return p;
  });
  const ad = makeAudioData(planes, sr, 0);
  enc.encode(ad);
  ad.close();
  await enc.flush();
  enc.close();
  if (err) throw err;

  const decoded: Float32Array[] = [];
  let derr: unknown = null;
  const dec = new AudioDecoder({
    output: (d) => {
      const f = new Float32Array(d.numberOfFrames);
      d.copyTo(f, { planeIndex: 0, format: 'f32-planar' });
      decoded.push(f);
      d.close();
    },
    error: (e) => (derr = e),
  });
  const dcfg: AudioDecoderConfig = { codec, sampleRate: sr, numberOfChannels: cfg.channels };
  if (description) dcfg.description = description;
  dec.configure(dcfg);
  for (const c of chunks) dec.decode(c);
  await dec.flush();
  dec.close();
  if (derr) throw derr;
  const y = new Float32Array(decoded.reduce((s, d) => s + d.length, 0));
  let o = 0;
  for (const d of decoded) { y.set(d, o); o += d.length; }

  // Cross-correlate the burst against y over lags 0..maxLag (direct; small sizes).
  const maxLag = Math.min(y.length - burstLen, LEAD_PAD + 6000);
  let best = -Infinity, bestLag = -1;
  let eb = 0;
  for (let i = 0; i < burstLen; i++) eb += burst[i] * burst[i];
  let bestNorm = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0, ey = 0;
    for (let i = 0; i < burstLen; i += 2) { s += burst[i] * y[lag + i]; ey += y[lag + i] * y[lag + i]; }
    if (s > best) { best = s; bestLag = lag; bestNorm = ey > 0 ? s / Math.sqrt((eb / 2) * ey) : 0; }
  }
  return { delay: bestLag - LEAD_PAD, confidence: bestNorm, firstTimestampUs: firstTs };
}

export class WebCodecsBookEncoder implements BookEncoder {
  readonly kind = 'webcodecs' as const;
  primingSource = 'default';
  encodeMs = 0;
  private enc: AudioEncoder | null = null;
  private closed = false;
  private readonly codec: string;
  private delay: number | null;

  private constructor(private readonly cfg: EncoderConfig, opts: WebCodecsOptions) {
    this.codec = opts.codec ?? 'mp4a.40.2';
    this.delay = opts.knownDelay ?? null;
    if (opts.knownDelay !== undefined) this.primingSource = 'known';
  }

  /** Create, calibrating the delay unless `knownDelay` is given. */
  static async create(cfg: EncoderConfig, opts: WebCodecsOptions = {}): Promise<WebCodecsBookEncoder> {
    const e = new WebCodecsBookEncoder(cfg, opts);
    if (e.delay === null) {
      try {
        const c = await calibrateDelay(cfg, e.codec);
        if (c.confidence > 0.5 && c.delay >= 0 && c.delay <= 4096) {
          e.delay = c.delay;
          e.primingSource = 'measured';
        } else if (c.firstTimestampUs < 0) {
          e.delay = Math.round((-c.firstTimestampUs * cfg.sampleRate) / 1e6);
          e.primingSource = 'timestamp';
        }
      } catch {
        /* fall through to defaults */
      }
      if (e.delay === null) {
        e.delay = isApple() ? 2112 : 1024;
        e.primingSource = isApple() ? 'default-mac' : 'default';
      }
    }
    return e;
  }

  get measuredDelay(): number | null {
    return this.delay;
  }

  async run(pull: PcmPull, onFrame: FrameCallback): Promise<EncodedStreamInfo> {
    const sr = this.cfg.sampleRate;
    const info: EncodedStreamInfo = { asc: buildAudioSpecificConfig(sr, this.cfg.channels), encoderDelay: LEAD_PAD + (this.delay ?? 0) };
    let ascFromEncoder = false;
    let failure: unknown = null;
    let wake: (() => void) | null = null;
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        try {
          const desc = meta?.decoderConfig?.description;
          if (desc && !ascFromEncoder) {
            const u = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array((desc as ArrayBufferView).buffer, (desc as ArrayBufferView).byteOffset, (desc as ArrayBufferView).byteLength);
            if (u.length) { info.asc = u.slice(); ascFromEncoder = true; }
          }
          if (this.codec === 'mp4a.40.2' && chunk.timestamp < 0 && this.primingSource === 'default') {
            info.encoderDelay = LEAD_PAD + Math.round((-chunk.timestamp * sr) / 1e6);
            this.primingSource = 'timestamp';
          }
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          onFrame(b, info);
        } catch (e) {
          failure ??= e;
        }
      },
      error: (e) => {
        failure ??= new BinderyError({ code: 'ENCODER_FAILED', message: 'AudioEncoder error', detail: String((e as Error)?.message ?? e) });
        wake?.();
      },
    });
    this.enc = enc;
    enc.addEventListener('dequeue', () => wake?.());
    enc.configure(audioEncoderConfig(this.cfg, this.codec));
    const t0 = now();
    let ts = 0;
    const lead = Array.from({ length: this.cfg.channels }, () => new Float32Array(LEAD_PAD));
    const push = (planes: readonly Float32Array[]): void => {
      const ad = makeAudioData(planes, sr, ts);
      ts += planes[0].length;
      enc.encode(ad);
      ad.close();
    };
    push(lead);
    for (;;) {
      if (failure) break;
      if (this.closed) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
      const planes = pull();
      if (!planes) break;
      push(planes);
      while (enc.encodeQueueSize > MAX_QUEUE && !failure) {
        await new Promise<void>((res) => {
          wake = res;
          setTimeout(res, 50); // safety net if 'dequeue' is not supported
        });
        wake = null;
      }
    }
    if (!failure) await enc.flush().catch((e) => (failure ??= e));
    this.encodeMs += now() - t0;
    if (failure) throw failure instanceof BinderyError ? failure : new BinderyError({ code: 'ENCODER_FAILED', message: 'Encoding failed', detail: String((failure as Error)?.message ?? failure) });
    return info;
  }

  close(): void {
    this.closed = true;
    try { if (this.enc && this.enc.state !== 'closed') this.enc.close(); } catch { /* ignore */ }
  }
}
```

## `engine/src/encoder.ts`

```ts
/** Common interface for the two AAC encoders (WebCodecs fast path, ffmpeg.wasm fallback). */

export interface EncoderConfig {
  sampleRate: number;
  channels: 1 | 2;
  /** bits per second */
  bitrate: number;
}

export interface EncodedStreamInfo {
  /** AudioSpecificConfig for the esds box. */
  asc: Uint8Array;
  /** Samples to skip at the start (edit list media_time): encoder priming + any lead-in we added. */
  encoderDelay: number;
}

/** Receives raw AAC access units (1024 samples each), in order. `info` is the same object for every frame. */
export type FrameCallback = (frame: Uint8Array, info: EncodedStreamInfo) => void;

/** Pulls the next planar PCM block (one Float32Array per channel), or null at the end of the book. */
export type PcmPull = () => Float32Array[] | null;

export interface BookEncoder {
  readonly kind: 'webcodecs' | 'ffmpeg';
  /** How encoderDelay was determined (diagnostics): 'ffmpeg-fixed' | 'measured' | 'timestamp' | 'default-mac' | 'default'. */
  readonly primingSource: string;
  /** Encode everything `pull` yields as ONE continuous stream (gapless). Resolves after the last frame. */
  run(pull: PcmPull, onFrame: FrameCallback): Promise<EncodedStreamInfo>;
  /** Milliseconds spent encoding (diagnostics). */
  readonly encodeMs: number;
  close(): void;
}

export function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
```

## `engine/src/env.d.ts`

```ts
// Vite asset-URL imports (used by src/vite.ts only).
declare module '*?url' {
  const url: string;
  export default url;
}
// @ffmpeg/core ships no types; we only use it through the FfmpegCore interface.
declare module '@ffmpeg/core' {
  const createFFmpegCore: (opts?: object) => Promise<unknown>;
  export default createFFmpegCore;
}
```

## `engine/src/errors.ts`

```ts
/**
 * Stable error codes for the browser pipeline. The UI maps `code` to copy
 * (see README "Error codes"); `message` is developer-facing English.
 */
export const ERROR_CODES = [
  /** Browser lacks Worker, WebAssembly or OPFS sync access handles. */
  'UNSUPPORTED_BROWSER',
  /**
   * Every file was rejected (EMPTY_FILE / NOT_AUDIO / BAD_FILE), so there is no book to make.
   * Per-file problems are NOT errors: they come back in `rejected` / `warnings` (see inspect.ts).
   */
  'NO_VALID_FILES',
  /** Not enough storage for the temporary audio (navigator.storage.estimate or a quota error while writing). */
  'NO_SPACE',
  /** The encoder could not be loaded (fallback ffmpeg core fetch failed, e.g. offline). */
  'ENCODER_LOAD_FAILED',
  /** The AAC encoder failed while encoding. */
  'ENCODER_FAILED',
  /** Writing the temporary file failed for a reason other than space. */
  'WRITE_FAILED',
  /** The AbortSignal fired. */
  'CANCELLED',
  /** Invalid input to createBook (no files, bad plan). */
  'BAD_INPUT',
  /** Anything else (a bug). */
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface BinderyErrorInfo {
  code: ErrorCode;
  message: string;
  /** Index into the `files` array passed to createBook, when one file is at fault. */
  fileIndex?: number;
  /** File name for fileIndex, for convenience. */
  fileName?: string;
  /** Free-form diagnostic detail (encoder log tail, bytes needed, ...). */
  detail?: string;
}

export class BinderyError extends Error implements BinderyErrorInfo {
  readonly code: ErrorCode;
  readonly fileIndex?: number;
  readonly fileName?: string;
  readonly detail?: string;
  constructor(info: BinderyErrorInfo) {
    super(info.message);
    this.name = 'BinderyError';
    this.code = info.code;
    if (info.fileIndex !== undefined) this.fileIndex = info.fileIndex;
    if (info.fileName !== undefined) this.fileName = info.fileName;
    if (info.detail !== undefined) this.detail = info.detail;
  }
  toJSON(): BinderyErrorInfo {
    const o: BinderyErrorInfo = { code: this.code, message: this.message };
    if (this.fileIndex !== undefined) o.fileIndex = this.fileIndex;
    if (this.fileName !== undefined) o.fileName = this.fileName;
    if (this.detail !== undefined) o.detail = this.detail;
    return o;
  }
}

/** Normalise anything thrown into a BinderyError (QuotaExceededError -> NO_SPACE, AbortError -> CANCELLED). */
export function toBinderyError(e: unknown): BinderyError {
  if (e instanceof BinderyError) return e;
  const name = (e as { name?: string } | null)?.name;
  const message = (e as { message?: string } | null)?.message ?? String(e);
  if (name === 'QuotaExceededError') return new BinderyError({ code: 'NO_SPACE', message: 'Storage quota exceeded while writing', detail: message });
  if (name === 'AbortError') return new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
  if (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string' && (ERROR_CODES as readonly string[]).includes((e as { code: string }).code)) {
    return new BinderyError(e as BinderyErrorInfo);
  }
  return new BinderyError({ code: 'INTERNAL', message, detail: (e as { stack?: string } | null)?.stack });
}
```

## `engine/src/id3.ts`

```ts
/**
 * Minimal MP3 header reader for ingest: ID3v2.2/2.3/2.4 tags, ID3v1, and the
 * first MPEG audio frame's Xing/Info + LAME header (gapless info).
 *
 * Works on a prefix of the file. Typical use in the browser:
 * ```ts
 * const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
 * const need = id3v2TotalSize(head) + 4096;             // tag + first frames
 * const bytes = new Uint8Array(await file.slice(0, need).arrayBuffer());
 * const tags = parseId3v2(bytes);  const mpeg = parseMpegInfo(bytes, tags?.size ?? 0);
 * ```
 * Durations from Xing headers are estimates only; Bindery derives chapter
 * times from decoded sample counts (see ARCHITECTURE.md).
 */

export interface Id3Picture {
  mime: string;
  /** APIC picture type (3 = front cover). */
  pictureType: number;
  description: string;
  data: Uint8Array;
}

export interface Id3Tags {
  /** e.g. "2.4.0". */
  version: string;
  /** Total tag size in bytes including header (and footer); audio starts here. */
  size: number;
  title?: string; // TIT2
  album?: string; // TALB
  artist?: string; // TPE1
  albumArtist?: string; // TPE2
  composer?: string; // TCOM
  genre?: string; // TCON
  year?: string; // TYER (2.3) or first 4 chars of TDRC (2.4)
  /** Raw TRCK, e.g. "01/17". */
  track?: string;
  /** Raw TPOS (disc), e.g. "1/2". */
  disc?: string;
  comment?: string; // COMM (first)
  pictures: Id3Picture[];
}

/** Size in bytes of the ID3v2 tag at the start of `head` (0 if none). Needs >= 10 bytes. */
export function id3v2TotalSize(head: Uint8Array): number {
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0;
  const footer = head[3] === 4 && (head[5] & 0x10) !== 0 ? 10 : 0;
  return 10 + syncsafe(head, 6) + footer;
}

/** Parse an ID3v2 tag at offset 0. Returns null if there is none or it is unreadable. */
export function parseId3v2(bytes: Uint8Array): Id3Tags | null {
  const size = id3v2TotalSize(bytes);
  if (size === 0) return null;
  const major = bytes[3];
  const flags = bytes[5];
  if (major < 2 || major > 4) return null;
  let body = bytes.subarray(10, Math.min(bytes.length, 10 + syncsafe(bytes, 6)));
  // v2.2/v2.3: unsynchronisation applies to the whole tag.
  if (major < 4 && flags & 0x80) body = unsync(body);
  let pos = 0;
  if (flags & 0x40 && major >= 3) {
    // Extended header: v2.3 size excludes its own 4 bytes, v2.4 is syncsafe and includes them.
    pos = major === 3 ? 4 + u32(body, 0) : syncsafe(body, 0);
  }
  const tags: Id3Tags = { version: `2.${major}.${bytes[4]}`, size, pictures: [] };
  const idLen = major === 2 ? 3 : 4;
  const hdrLen = major === 2 ? 6 : 10;

  while (pos + hdrLen <= body.length) {
    if (body[pos] === 0) break; // padding
    const id = String.fromCharCode(...body.subarray(pos, pos + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let frameSize: number;
    let fflags = 0;
    if (major === 2) frameSize = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
    else if (major === 3) frameSize = u32(body, pos + 4);
    else {
      frameSize = syncsafe(body, pos + 4);
      // Some writers (old iTunes) store plain 32-bit sizes in v2.4. If the
      // syncsafe reading does not land on a plausible next frame, try plain.
      const plain = u32(body, pos + 4);
      if (plain !== frameSize && !plausibleFrameAt(body, pos + 10 + frameSize) && plausibleFrameAt(body, pos + 10 + plain))
        frameSize = plain;
    }
    if (major >= 3) fflags = (body[pos + 8] << 8) | body[pos + 9];
    const start = pos + hdrLen;
    const end = start + frameSize;
    if (frameSize <= 0 || end > body.length) break;
    let data = body.subarray(start, end);
    pos = end;

    if (major === 4) {
      if (fflags & 0x0001) data = data.subarray(4); // data length indicator
      if (fflags & 0x0002) data = unsync(data); // per-frame unsynchronisation
      if (fflags & 0x000c) continue; // compressed/encrypted: skip
    } else if (major === 3 && fflags & 0x00c0) continue; // compressed/encrypted
    handleFrame(tags, normalizeId(id), data, major);
  }
  return tags;
}

/** Map ID3v2.2 three-letter frame IDs onto their v2.3/2.4 equivalents. */
function normalizeId(id: string): string {
  const v22: Record<string, string> = {
    TT2: 'TIT2', TAL: 'TALB', TP1: 'TPE1', TP2: 'TPE2', TCM: 'TCOM', TCO: 'TCON',
    TYE: 'TYER', TRK: 'TRCK', TPA: 'TPOS', COM: 'COMM', PIC: 'PIC',
  };
  return id.length === 3 ? (v22[id] ?? id) : id;
}

function handleFrame(tags: Id3Tags, id: string, data: Uint8Array, major: number): void {
  switch (id) {
    case 'TIT2': tags.title ??= text(data); break;
    case 'TALB': tags.album ??= text(data); break;
    case 'TPE1': tags.artist ??= text(data); break;
    case 'TPE2': tags.albumArtist ??= text(data); break;
    case 'TCOM': tags.composer ??= text(data); break;
    case 'TCON': tags.genre ??= cleanGenre(text(data)); break;
    case 'TRCK': tags.track ??= text(data); break;
    case 'TPOS': tags.disc ??= text(data); break;
    case 'TYER': tags.year ??= text(data); break;
    case 'TDRC': { const t = text(data); if (t) tags.year ??= t.slice(0, 4); break; }
    case 'COMM': {
      // encoding, 3-byte language, description \0 text
      if (data.length < 4) break;
      const enc = data[0];
      const rest = data.subarray(4);
      const [, after] = splitTerminated(rest, enc);
      tags.comment ??= decode(after, enc).trim() || undefined;
      break;
    }
    case 'APIC':
    case 'PIC': {
      const pic = parsePicture(data, major === 2);
      if (pic) tags.pictures.push(pic);
      break;
    }
  }
}

function parsePicture(data: Uint8Array, v22: boolean): Id3Picture | null {
  if (data.length < 4) return null;
  const enc = data[0];
  let p = 1;
  let mime: string;
  if (v22) {
    const fmt = String.fromCharCode(...data.subarray(1, 4)).toUpperCase();
    mime = fmt === 'PNG' ? 'image/png' : 'image/jpeg';
    p = 4;
  } else {
    let e = p;
    while (e < data.length && data[e] !== 0) e++;
    mime = String.fromCharCode(...data.subarray(p, e)).toLowerCase() || 'image/jpeg';
    if (mime === 'jpg' || mime === 'image/jpg') mime = 'image/jpeg';
    if (mime === 'png') mime = 'image/png';
    p = e + 1;
  }
  const pictureType = data[p++];
  const [desc, img] = splitTerminated(data.subarray(p), enc);
  // Trust magic bytes over the declared MIME type.
  if (img[0] === 0x89 && img[1] === 0x50) mime = 'image/png';
  else if (img[0] === 0xff && img[1] === 0xd8) mime = 'image/jpeg';
  return { mime, pictureType, description: decode(desc, enc), data: img };
}

/** Pick the best cover: front cover (type 3) first, else the first picture. */
export function pickCover(tags: Id3Tags | null): Id3Picture | undefined {
  if (!tags || tags.pictures.length === 0) return undefined;
  return tags.pictures.find((p) => p.pictureType === 3) ?? tags.pictures[0];
}

/** Parse a 128-byte ID3v1 tag (the last 128 bytes of a file). */
export function parseId3v1(tail: Uint8Array): Pick<Id3Tags, 'title' | 'artist' | 'album' | 'year' | 'track'> | null {
  if (tail.length < 128) return null;
  const t = tail.subarray(tail.length - 128);
  if (t[0] !== 0x54 || t[1] !== 0x41 || t[2] !== 0x47) return null; // "TAG"
  const field = (a: number, b: number) => {
    const s = t.subarray(a, b);
    let e = s.indexOf(0);
    if (e < 0) e = s.length;
    return decode(s.subarray(0, e), 0).trim() || undefined;
  };
  const out: Pick<Id3Tags, 'title' | 'artist' | 'album' | 'year' | 'track'> = {
    title: field(3, 33), artist: field(33, 63), album: field(63, 93), year: field(93, 97),
  };
  if (t[125] === 0 && t[126] !== 0) out.track = String(t[126]); // ID3v1.1
  return out;
}

// --------------------------------------------------------- MPEG / Xing / LAME

export interface MpegInfo {
  /** Byte offset of the first audio frame. */
  offset: number;
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  sampleRate: number;
  channels: 1 | 2;
  /** Bitrate of the first frame (kbps); for VBR see `averageBitrateKbps`. */
  bitrateKbps: number;
  samplesPerFrame: number;
  /** 'Xing' (VBR), 'Info' (CBR, LAME), 'VBRI' (Fraunhofer) or null. */
  vbrHeader: 'Xing' | 'Info' | 'VBRI' | null;
  /** Audio frame count from the VBR header (excludes the header frame). */
  frames?: number;
  /** Audio byte count from the VBR header. */
  bytes?: number;
  /** Encoder string from the LAME tag, e.g. "LAME3.100" or "Lavc61.19". */
  encoder?: string;
  /** LAME encoder delay (samples), excluding the decoder's fixed 529. */
  encoderDelay?: number;
  /** LAME end padding (samples). */
  encoderPadding?: number;
  /** Exact gapless sample count when frames + delay/padding are known. */
  totalSamples?: number;
  /** Estimated duration in seconds (from VBR header, else unknown). */
  durationSeconds?: number;
  averageBitrateKbps?: number;
}

const BITRATES: Record<string, number[]> = {
  // [version-layer]: kbps by index 1..14
  '1-1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<string, number[]> = { '1': [44100, 48000, 32000], '2': [22050, 24000, 16000], '2.5': [11025, 12000, 8000] };

/** One MPEG audio frame header. */
export interface FrameHeader {
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  channels: 1 | 2;
  frameBytes: number;
  samplesPerFrame: number;
}

/** Parse the 4-byte MPEG audio frame header at `o`, or null if it is not a valid one. */
export function readFrameHeader(b: Uint8Array, o: number): FrameHeader | null {
  if (o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null;
  const vBits = (b[o + 1] >> 3) & 3;
  const lBits = (b[o + 1] >> 1) & 3;
  const brIdx = b[o + 2] >> 4;
  const srIdx = (b[o + 2] >> 2) & 3;
  if (vBits === 1 || lBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 2.5;
  const layer = (4 - lBits) as 1 | 2 | 3;
  const padding = (b[o + 2] >> 1) & 1;
  const channels = (b[o + 3] >> 6) === 3 ? 1 : 2;
  const key = version === 1 ? `1-${layer}` : `2-${layer === 1 ? 1 : 2}`;
  const bitrateKbps = BITRATES[key][brIdx - 1];
  const sampleRate = RATES[String(version)][srIdx];
  const samplesPerFrame = layer === 1 ? 384 : layer === 3 && version !== 1 ? 576 : 1152;
  const frameBytes =
    layer === 1
      ? Math.floor((12 * bitrateKbps * 1000) / sampleRate + padding) * 4
      : Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding;
  return { version, layer, bitrateKbps, sampleRate, channels, frameBytes, samplesPerFrame };
}

/**
 * Find the first MPEG audio frame at/after `start` (normally the ID3v2 size)
 * and read its Xing/Info/VBRI and LAME headers. A candidate frame must be
 * followed by another valid frame with the same version/layer/rate, which
 * rules out false syncs inside leftover tag data.
 */
export function parseMpegInfo(bytes: Uint8Array, start = 0): MpegInfo | null {
  for (let o = start; o + 4 <= bytes.length; o++) {
    if (bytes[o] !== 0xff) continue;
    const h = readFrameHeader(bytes, o);
    if (!h) continue;
    const next = readFrameHeader(bytes, o + h.frameBytes);
    const nextInRange = o + h.frameBytes + 4 <= bytes.length;
    if (nextInRange && (!next || next.version !== h.version || next.layer !== h.layer || next.sampleRate !== h.sampleRate))
      continue;
    return describe(bytes, o, h);
  }
  return null;
}

function describe(b: Uint8Array, o: number, h: FrameHeader): MpegInfo {
  const info: MpegInfo = {
    offset: o, version: h.version, layer: h.layer, sampleRate: h.sampleRate, channels: h.channels,
    bitrateKbps: h.bitrateKbps, samplesPerFrame: h.samplesPerFrame, vbrHeader: null,
  };
  const sideInfo = h.version === 1 ? (h.channels === 1 ? 17 : 32) : h.channels === 1 ? 9 : 17;
  const x = o + 4 + sideInfo;
  const tag = x + 4 <= b.length ? String.fromCharCode(...b.subarray(x, x + 4)) : '';
  if (tag === 'Xing' || tag === 'Info') {
    info.vbrHeader = tag;
    const flags = u32(b, x + 4);
    let p = x + 8;
    if (flags & 1) { info.frames = u32(b, p); p += 4; }
    if (flags & 2) { info.bytes = u32(b, p); p += 4; }
    if (flags & 4) p += 100;
    if (flags & 8) p += 4;
    // LAME/Lavc extension: 9-char encoder string, then delay/padding at +21.
    if (p + 24 <= b.length) {
      const enc = String.fromCharCode(...b.subarray(p, p + 9));
      if (/^[\x20-\x7e]{4}/.test(enc)) {
        info.encoder = enc.replace(/[^\x20-\x7e]/g, '').trim();
        const delay = (b[p + 21] << 4) | (b[p + 22] >> 4);
        const padding = ((b[p + 22] & 0x0f) << 8) | b[p + 23];
        // Old Lavf muxers write an Info tag with both fields zeroed: that means
        // "not recorded", not "exactly zero" (real LAME files always have a delay).
        if (delay !== 0 || padding !== 0) {
          info.encoderDelay = delay;
          info.encoderPadding = padding;
        }
      }
    }
  } else {
    const v = o + 4 + 32;
    if (v + 18 <= b.length && String.fromCharCode(...b.subarray(v, v + 4)) === 'VBRI') {
      info.vbrHeader = 'VBRI';
      info.bytes = u32(b, v + 10);
      info.frames = u32(b, v + 14);
    }
  }
  if (info.frames !== undefined) {
    const raw = info.frames * h.samplesPerFrame;
    if (info.encoderDelay !== undefined && info.encoderPadding !== undefined)
      info.totalSamples = Math.max(0, raw - info.encoderDelay - info.encoderPadding);
    info.durationSeconds = (info.totalSamples ?? raw) / h.sampleRate;
    if (info.bytes) info.averageBitrateKbps = Math.round((info.bytes * 8) / (raw / h.sampleRate) / 1000);
  }
  return info;
}

// ------------------------------------------------------------------ helpers

function syncsafe(b: Uint8Array, o: number): number {
  return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
}
function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
/** Does a v2.4 frame header (or padding / end of tag) plausibly start at `o`? */
function plausibleFrameAt(b: Uint8Array, o: number): boolean {
  if (o === b.length) return true;
  if (o > b.length) return false;
  if (b[o] === 0) return true; // padding
  if (o + 10 > b.length) return false;
  if (!/^[A-Z][A-Z0-9]{3}$/.test(String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]))) return false;
  const remaining = b.length - o - 10;
  return syncsafe(b, o + 4) <= remaining || u32(b, o + 4) <= remaining;
}
/** Remove unsynchronisation: every 0xFF 0x00 becomes 0xFF. */
function unsync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

const decoders: Record<string, TextDecoder> = {};
function decoder(label: string): TextDecoder {
  return (decoders[label] ??= new TextDecoder(label));
}
/** Decode by ID3 text encoding byte: 0 Latin-1, 1 UTF-16 w/ BOM, 2 UTF-16BE, 3 UTF-8. */
function decode(b: Uint8Array, enc: number): string {
  let s: string;
  if (enc === 1) {
    if (b[0] === 0xfe && b[1] === 0xff) s = decoder('utf-16be').decode(b.subarray(2));
    else if (b[0] === 0xff && b[1] === 0xfe) s = decoder('utf-16le').decode(b.subarray(2));
    else s = decoder('utf-16le').decode(b);
  } else if (enc === 2) s = decoder('utf-16be').decode(b);
  else if (enc === 3) s = decoder('utf-8').decode(b);
  else s = decoder('latin1').decode(b);
  return s.replace(/\uFEFF/g, '');
}
/** Text frame: encoding byte + text; multiple values are \0-separated, we take the first. */
function text(data: Uint8Array): string | undefined {
  if (data.length < 1) return undefined;
  const [first] = splitTerminated(data.subarray(1), data[0]);
  const s = decode(first, data[0]).trim();
  return s || undefined;
}
/** Split at the first string terminator for the encoding (1 byte, or 2 aligned bytes for UTF-16). */
function splitTerminated(b: Uint8Array, enc: number): [Uint8Array, Uint8Array] {
  if (enc === 1 || enc === 2) {
    for (let i = 0; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [b.subarray(0, i), b.subarray(i + 2)];
  } else {
    const i = b.indexOf(0);
    if (i >= 0) return [b.subarray(0, i), b.subarray(i + 1)];
  }
  return [b, b.subarray(b.length)];
}
/** "(101)" or "(101)Speech" ID3v1-style genre references -> text where we can. */
function cleanGenre(g: string | undefined): string | undefined {
  if (!g) return g;
  const m = /^\((\d+)\)(.*)$/.exec(g);
  if (!m) return g;
  if (m[2]) return m[2];
  return m[1] === '101' ? 'Speech' : g;
}
```

## `engine/src/index.ts`

```ts
/**
 * Bindery engine: public API.
 *
 * - {@link M4BWriter}: streaming M4B muxer (chapters, tags, cover).
 * - Sinks: {@link MemorySink}, {@link BufferedSink}, {@link OpfsSink}, {@link CountingSink}.
 * - AAC helpers: AudioSpecificConfig and ADTS parsing.
 * - ID3 / Xing / LAME parsing for ingest, and ingest helpers (ordering, name cleanup).
 */
export * from './mp4writer.ts';
export * from './sink.ts';
export * from './aac.ts';
export * from './id3.ts';
export * from './ingest.ts';
export * from './defaults.ts';
export * from './inspect.ts';
export * from './errors.ts';
export * from './resample.ts';
export * from './progress.ts';
export * from './decode.ts';
export * from './source.ts';
export * from './encoder.ts';
export * from './encode-ffmpeg.ts';
export * from './build.ts';
export * from './encode-webcodecs.ts';
export * from './opfs.ts';
export * from './pipeline.ts';
export type { BuildSummary, FromWorker, ToWorker, BuildRequest } from './protocol.ts';
export * from './plan.ts';
```

## `engine/src/ingest.ts`

```ts
/**
 * Ingest helpers: chapter ordering, cleanup of library-style tags, narrator
 * and cover selection. Pure functions, browser-safe (cover downscaling at the
 * bottom uses OffscreenCanvas and only runs in the browser).
 *
 * Worked example (The Buried Giant test book):
 *   album  "Buried Giant, The"            -> title    "The Buried Giant"
 *   artist "Ishiguro, Kazuo"              -> author   "Kazuo Ishiguro"
 *   album artist "Horovitch, David (narrator)" -> narrator "David Horovitch"
 *   TIT2 "Buried Giant, The (02 of 17)"   -> chapter  "Part 2"
 *   hash filenames + TRCK 01/17..17/17    -> ordered by track
 */

// ------------------------------------------------------------------ order

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Natural, case-insensitive compare: "2" < "10", "Ch 9" < "ch 10". Ties fall back to code-unit order. */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export interface TrackNumber {
  number: number;
  total?: number;
}

/** Parse "01/17", "3", "3 of 12" -> {number, total}. Undefined if there is no leading number. */
export function parseTrackNumber(raw: string | undefined): TrackNumber | undefined {
  if (!raw) return undefined;
  const m = /^\s*(\d+)\s*(?:(?:\/|of)\s*(\d+))?/i.exec(raw);
  if (!m) return undefined;
  return { number: parseInt(m[1], 10), total: m[2] ? parseInt(m[2], 10) : undefined };
}

export interface OrderableFile {
  /** File name. */
  name: string;
  /** Relative path within the drop (e.g. webkitRelativePath); falls back to `name`. */
  path?: string;
  /** Raw TRCK, e.g. "01/17". */
  track?: string;
  /** Raw TPOS, e.g. "1/2". */
  disc?: string;
}

export type OrderMethod = 'track' | 'path';

/**
 * Chapter order. Rule: sort by (disc, track) ONLY if every file has a track
 * number and no (disc, track) pair repeats (missing disc = 1). Otherwise sort
 * every file by natural order of its path. The two are never mixed.
 * Returns a new array and the method used (so the UI can explain it).
 */
export function orderFiles<T extends OrderableFile>(files: readonly T[]): { files: T[]; method: OrderMethod } {
  const keyed = files.map((f, i) => ({
    f, i,
    track: parseTrackNumber(f.track)?.number,
    disc: parseTrackNumber(f.disc)?.number ?? 1,
  }));
  const allTracked = keyed.length > 0 && keyed.every((k) => k.track !== undefined);
  const unique = new Set(keyed.map((k) => `${k.disc}:${k.track}`)).size === keyed.length;
  if (allTracked && unique) {
    keyed.sort((a, b) => a.disc - b.disc || a.track! - b.track!);
    return { files: keyed.map((k) => k.f), method: 'track' };
  }
  keyed.sort((a, b) => naturalCompare(a.f.path ?? a.f.name, b.f.path ?? b.f.name) || a.i - b.i);
  return { files: keyed.map((k) => k.f), method: 'path' };
}

/**
 * Hint for the UI when track totals or gaps suggest a missing file.
 * Returns the missing track numbers (empty if none detected).
 */
export function missingTracks(files: readonly OrderableFile[]): number[] {
  const nums = files.map((f) => parseTrackNumber(f.track)).filter((t): t is TrackNumber => !!t);
  if (nums.length === 0) return [];
  const total = Math.max(...nums.map((t) => t.total ?? 0), ...nums.map((t) => t.number));
  const have = new Set(nums.map((t) => t.number));
  const out: number[] = [];
  for (let n = 1; n <= total; n++) if (!have.has(n)) out.push(n);
  return out;
}

// ------------------------------------------------------------------ names

/** Role tags we strip from person fields: "(narrator)", "[Reader]", "(author)" ... */
const ROLE_TAG_RE = /\s*[([]\s*(narrator|narrated by|reader|read by|author|translator|editor|introduction)\s*[)\]]/gi;
const NARRATOR_TAG_RE = /[([]\s*(narrator|narrated by|reader|read by)\s*[)\]]/i;
const SUFFIX_RE = /\b(jr|sr|ii|iii|iv|phd|md|esq)\b\.?/i;

/** Remove role tags like "(narrator)" and collapse whitespace. */
export function stripRoleTags(raw: string): string {
  return collapse(raw.replace(ROLE_TAG_RE, ''));
}

/**
 * "Ishiguro, Kazuo" -> "Kazuo Ishiguro". Flips ONLY a single "Last, First"
 * person: exactly one comma, and no ";", "&", " and " or name suffix
 * (Jr., Sr., II, III, ...). Anything else is returned as-is (role tags
 * stripped), e.g. "Smith & Jones", "King, Stephen, Jr.", "Gaiman, Neil; Pratchett, Terry".
 */
export function normalizePersonName(raw: string): string {
  const s = stripRoleTags(raw);
  if (/[;&]|\sand\s/i.test(s) || SUFFIX_RE.test(s)) return s;
  const parts = s.split(',');
  if (parts.length !== 2) return s;
  const last = parts[0].trim();
  const first = parts[1].trim();
  if (!last || !first) return s;
  return `${first} ${last}`;
}

/** Move a trailing ", The" / ", A" / ", An" to the front: "Buried Giant, The" -> "The Buried Giant". */
export function normalizeTitle(raw: string): string {
  const s = collapse(raw);
  const m = /^(.+?),\s*(the|a|an)$/i.exec(s);
  if (!m) return s;
  const article = m[2][0].toUpperCase() + m[2].slice(1).toLowerCase();
  return `${article} ${m[1]}`;
}

export interface NarratorSources {
  artist?: string;
  albumArtist?: string;
  composer?: string;
  comment?: string;
  /** Normalized author, so composer == author is not mistaken for a narrator. */
  author?: string;
}

/**
 * Narrator, in priority order:
 *  1. any person field marked with a role tag, e.g. "Horovitch, David (narrator)";
 *  2. composer, only if it differs from the author;
 *  3. "Narrated by X" / "Read by X" in the comment.
 * Undefined otherwise (UI shows "+ Add narrator").
 */
export function pickNarrator(src: NarratorSources): string | undefined {
  for (const v of [src.albumArtist, src.artist, src.composer]) {
    if (v && NARRATOR_TAG_RE.test(v)) return normalizePersonName(v);
  }
  if (src.composer) {
    const c = normalizePersonName(src.composer);
    if (c && c.toLowerCase() !== (src.author ?? '').toLowerCase()) return c;
  }
  const m = src.comment && /\b(?:narrated|read)\s+by\s*:?\s*([^.;\n]+)/i.exec(src.comment);
  if (m) return normalizePersonName(m[1]);
  return undefined;
}

/**
 * Author: from artist (TPE1). Album artist is used only when artist is empty
 * and it is not marked as narrator.
 */
export function pickAuthor(src: { artist?: string; albumArtist?: string }): string {
  if (src.artist && !NARRATOR_TAG_RE.test(src.artist)) return normalizePersonName(src.artist);
  if (src.albumArtist && !NARRATOR_TAG_RE.test(src.albumArtist)) return normalizePersonName(src.albumArtist);
  return '';
}

// ------------------------------------------------------------------ chapter titles

export interface ChapterTitleContext {
  /** Book title variants to remove (raw and normalized). */
  bookTitles?: string[];
  /** Author variants to remove (raw and normalized). */
  authors?: string[];
  /** Fallback label; default "Part" (retail MP3 splits are often arbitrary). */
  fallbackLabel?: string;
}

/**
 * Clean one title: remove book title, author, "(02 of 17)"-style counters and
 * a leading 1-3 digit track number, plus leftover separators. One rule for
 * the number: it may be followed by a space, '_', '-', '–', '—', ':', ')' or a
 * non-decimal '.', so "01_good", "01-good", "01. good" and "001 Intro" all lose it. 4-digit numbers
 * (e.g. "1984") are never stripped. Returns '' if nothing useful is left.
 */
export function cleanChapterTitle(raw: string | undefined, ctx: ChapterTitleContext = {}): string {
  if (!raw) return '';
  let s = ` ${collapse(raw)} `;
  const remove = [...(ctx.bookTitles ?? []), ...(ctx.authors ?? [])]
    .map(collapse).filter(Boolean).sort((a, b) => b.length - a.length); // longest first
  for (const t of remove) s = s.replace(new RegExp(escapeRe(t), 'gi'), ' ');
  s = s
    .replace(/[([]\s*\d{1,3}\s*(?:of|\/)\s*\d{1,3}\s*[)\]]/gi, ' ') // (02 of 17), [2/17]
    .replace(/(^|\s)\d{1,3}\s*(?:of|\/)\s*\d{1,3}(?=\s|$)/gi, ' '); // 02 of 17, 02/17
  const trimSeparators = (x: string) => collapse(x.replace(/^[\s\-–—_.:,;|()[\]]+|[\s\-–—_.:,;|([]+$/g, ''));
  s = trimSeparators(s);
  // Leading track number ("02 - Title", "02. Title", "02 Title"), never 4+ digits.
  // The number must be followed by a separator, a space, or a '.' that is not
  // a decimal point, so "0.5s chapter" and "1984" survive.
  s = trimSeparators(s.replace(/^\d{1,3}(?:\s*[-–—_:)]|\.(?!\d)|\s)\s*/, ''));
  if (s === '' || /^\d{1,3}$/.test(s) || looksLikeHash(s)) return '';
  return s;
}

/**
 * Suggest titles for a whole book. Each title is cleaned; if a cleaned title
 * is empty, or ALL cleaned titles are identical (and there is more than one
 * file), the chapter becomes "Part N" (N = position in book). No number
 * prefixes are ever added to real titles.
 *
 * `raws[i]` should be TIT2, else the filename (see titleFromFilename).
 */
export function suggestChapterTitles(raws: ReadonlyArray<string | undefined>, ctx: ChapterTitleContext = {}): string[] {
  const label = ctx.fallbackLabel ?? 'Part';
  const cleaned = raws.map((r) => cleanChapterTitle(r, ctx));
  const allSame = cleaned.length > 1 && cleaned.every((c) => c.toLowerCase() === cleaned[0].toLowerCase());
  return cleaned.map((c, i) => (c === '' || allSame ? `${label} ${i + 1}` : c));
}

/** Filename without extension, for files with no TIT2. Hash-like names return undefined. */
export function titleFromFilename(name: string): string | undefined {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
  if (!base || looksLikeHash(base)) return undefined;
  // Underscores in file names are word separators ("01_the_storm" -> "01 the storm").
  return collapse(base.replace(/_+/g, ' ')) || undefined;
}

/** True for strings like sha256/md5/uuid hashes. */
export function looksLikeHash(s: string): boolean {
  return /^[0-9a-f]{16,}$/i.test(s.replace(/[-_\s]/g, ''));
}

/** Output filename `{Title} - {Author}.m4b`, sanitized for all OSes, Unicode kept. */
export function outputFilename(title: string, author?: string): string {
  const clean = (s: string) => collapse(s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')).replace(/[. ]+$/, '');
  const t = clean(title) || 'Audiobook';
  const a = author ? clean(author) : '';
  const base = (a ? `${t} - ${a}` : t).slice(0, 200);
  return `${base}.m4b`;
}

// ------------------------------------------------------------------ cover

export type ImageMime = 'image/jpeg' | 'image/png';

export interface ImageInfo {
  mime: ImageMime;
  width: number;
  height: number;
}

/** Read JPEG/PNG dimensions from the file header. Null if unrecognised. */
export function readImageInfo(b: Uint8Array): ImageInfo | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.length);
    return { mime: 'image/png', width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p] !== 0xff) { p++; continue; }
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
      const len = (b[p + 2] << 8) | b[p + 3];
      // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', height: (b[p + 5] << 8) | b[p + 6], width: (b[p + 7] << 8) | b[p + 8] };
      }
      p += 2 + len;
    }
  }
  return null;
}

export interface CoverCandidate {
  bytes: Uint8Array;
  /** 'dropped' = an image file the user dropped; 'embedded' = an ID3 APIC. */
  source: 'dropped' | 'embedded';
  /** File name for dropped images. */
  name?: string;
  /** APIC picture type for embedded art (3 = front cover). */
  pictureType?: number;
}

export interface ChosenCover {
  candidate: CoverCandidate;
  info: ImageInfo;
  reason: 'named' | 'embedded-front' | 'largest-square' | 'only-image';
}

/** Max long-side / short-side ratio that still counts as a cover (agreed with Design, Research, QA). */
export const COVER_MAX_ASPECT = 1.25;

/** Roughly square: max(w,h) / min(w,h) <= 1.25 (e.g. 1400x1200 and 600x525 pass; 2:1 banners do not). */
export function isRoughlySquare(w: number, h: number): boolean {
  if (w <= 0 || h <= 0) return false;
  return Math.max(w, h) / Math.min(w, h) <= COVER_MAX_ASPECT;
}

const COVER_NAME_RE = /^(cover|folder|front)([ _.-].*)?\.(jpe?g|png)$/i;

/**
 * Cover rule:
 *  1. a dropped image named cover/folder/front (roughly square);
 *  2. the embedded APIC front cover (type 3), else the first embedded image (roughly square);
 *  3. the largest roughly square image among all candidates;
 *  4. a non-square image ONLY if it is the only image (byte copies count once) and there is no embedded art.
 * Use planCover() when the UI also needs the "Other images" row.
 * Never crops; see prepareCover / coverTargetSize for the JPEG <= 2400 px output.
 */
export function chooseCover(candidates: readonly CoverCandidate[]): ChosenCover | null {
  const withInfo = candidates
    .map((c) => ({ c, info: readImageInfo(c.bytes) }))
    .filter((x): x is { c: CoverCandidate; info: ImageInfo } => x.info !== null);
  if (withInfo.length === 0) return null;
  const square = withInfo.filter((x) => isRoughlySquare(x.info.width, x.info.height));

  const named = square.find((x) => x.c.source === 'dropped' && x.c.name && COVER_NAME_RE.test(baseName(x.c.name)));
  if (named) return { candidate: named.c, info: named.info, reason: 'named' };

  const embedded = square.filter((x) => x.c.source === 'embedded');
  const front = embedded.find((x) => x.c.pictureType === 3) ?? embedded[0];
  if (front) return { candidate: front.c, info: front.info, reason: 'embedded-front' };

  if (square.length) {
    const largest = square.reduce((a, b) => (b.info.width * b.info.height > a.info.width * a.info.height ? b : a));
    return { candidate: largest.c, info: largest.info, reason: 'largest-square' };
  }
  const anyEmbedded = withInfo.some((x) => x.c.source === 'embedded');
  // Byte-identical copies (the same file dropped twice) count as one image.
  const onlyOne = withInfo.every((x) => bytesEqual(x.c.bytes, withInfo[0].c.bytes));
  if (onlyOne && !anyEmbedded) return { candidate: withInfo[0].c, info: withInfo[0].info, reason: 'only-image' };
  return null;
}

/** An image the UI offers as a one-click swap in the "Other images" row. */
export interface OtherImage {
  candidate: CoverCandidate;
  info: ImageInfo;
  /** Lowercase hex SHA-256 of the bytes. */
  sha256: string;
  /** Byte-identical extras folded into this entry (same picture dropped under other names). */
  duplicates: CoverCandidate[];
  /** Why it was not auto-picked; 'not-square' feeds "Didn't use X as the cover because it isn't square". */
  skipped: 'not-square' | 'not-chosen';
}

export interface CoverPlan {
  /** The auto-picked cover (chooseCover rule), or null. */
  cover: ChosenCover | null;
  /** SHA-256 of the chosen cover's bytes, or null. */
  coverSha256: string | null;
  /**
   * Dropped images to offer as alternatives, in drop order, deduplicated by
   * SHA-256. Never contains the chosen cover, a byte copy of it, or a byte copy
   * of any embedded APIC picture. Embedded pictures themselves are not listed:
   * the row shows what the user dropped. Unreadable files are left out.
   */
  otherImages: OtherImage[];
  /** Dropped candidates treated as the cover (or as the embedded art) because their bytes are identical. */
  sameAsCover: CoverCandidate[];
}

/** Lowercase hex SHA-256 via Web Crypto (browsers, workers, Node 20+). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let out = '';
  for (const b of d) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * chooseCover() plus the "Other images" list for the UI.
 *
 * Any candidate whose bytes are identical (SHA-256) to the chosen cover or to
 * embedded APIC art is treated as that cover and left out of otherImages; e.g.
 * a hash-named loose JPG that is a byte copy of the embedded cover (The Buried
 * Giant) gives `otherImages: []`. Byte-identical extras are listed once.
 */
export async function planCover(candidates: readonly CoverCandidate[]): Promise<CoverPlan> {
  const cover = chooseCover(candidates);
  const hashes = await Promise.all(candidates.map((c) => sha256Hex(c.bytes)));
  const hashOf = new Map<CoverCandidate, string>(candidates.map((c, i) => [c, hashes[i]]));
  const coverSha256 = cover ? hashOf.get(cover.candidate) ?? (await sha256Hex(cover.candidate.bytes)) : null;

  const coverLike = new Set<string>();
  if (coverSha256) coverLike.add(coverSha256);
  candidates.forEach((c, i) => { if (c.source === 'embedded') coverLike.add(hashes[i]); });

  const otherImages: OtherImage[] = [];
  const sameAsCover: CoverCandidate[] = [];
  const byHash = new Map<string, OtherImage>();
  candidates.forEach((c, i) => {
    if (c.source !== 'dropped' || (cover && c === cover.candidate)) return;
    const h = hashes[i];
    if (coverLike.has(h)) { sameAsCover.push(c); return; }
    const seen = byHash.get(h);
    if (seen) { seen.duplicates.push(c); return; }
    const info = readImageInfo(c.bytes);
    if (!info) return;
    const entry: OtherImage = {
      candidate: c, info, sha256: h, duplicates: [],
      skipped: isRoughlySquare(info.width, info.height) ? 'not-chosen' : 'not-square',
    };
    byHash.set(h, entry);
    otherImages.push(entry);
  });
  return { cover, coverSha256, otherImages, sameAsCover };
}

export const COVER_MAX_SIDE = 2400;

/** Target size so the long side is at most `maxSide`, aspect preserved, never cropped or upscaled. */
export function coverTargetSize(width: number, height: number, maxSide = COVER_MAX_SIDE): { width: number; height: number; resize: boolean } {
  const long = Math.max(width, height);
  if (long <= maxSide) return { width, height, resize: false };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), resize: true };
}

/**
 * Browser only: produce the cover we embed. Always JPEG (PNG is re-encoded on
 * a white background), long side <= 2400 px, aspect preserved, never cropped
 * or upscaled. A JPEG that is already small enough is returned unchanged.
 */
export async function prepareCover(bytes: Uint8Array, quality = 0.9): Promise<{ bytes: Uint8Array; mime: 'image/jpeg' }> {
  const info = readImageInfo(bytes);
  if (!info) throw new Error('unsupported image');
  const t = coverTargetSize(info.width, info.height);
  if (!t.resize && info.mime === 'image/jpeg') return { bytes, mime: 'image/jpeg' };
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: info.mime }));
  const canvas = new OffscreenCanvas(t.width, t.height);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('2d canvas unavailable');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, t.width, t.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, t.width, t.height);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
}

// ------------------------------------------------------------------ util

function baseName(p: string): string {
  return p.replace(/^.*[\\/]/, '');
}
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
```

## `engine/src/inspect.ts`

```ts
/**
 * Fast per-file check at drop time (before createBook). Reads only the head
 * (ID3v2 tag, capped, plus 64 KB of audio) and the last 16 KB of each file;
 * typically 1-5 ms per file.
 *
 * Codes (stable; the UI copy maps onto them):
 *   EMPTY_FILE  - 0 bytes.                                     (rejected)
 *   NOT_AUDIO   - not MP3: WAV/FLAC/Ogg/MP4/image/PDF/zip/text, sniffed by magic bytes. (rejected)
 *   BAD_FILE    - claims to be MP3 but no valid MPEG frame sync in the first 64 KB after ID3. (rejected)
 *   TRUNCATED   - plays but seems cut off: the Xing/Info byte count is more than 10 % larger
 *                 than the audio actually present, or the file does not end on an MPEG frame
 *                 boundary (last frame incomplete).                 (kept, warning)
 *
 * What only createBook can catch (it decodes everything): corrupt frames in
 * the middle of a file (skipped and counted), a file whose frames all fail to
 * decode (BAD_FILE), and a cut-off file that happens to end exactly on a frame
 * boundary with no Xing byte count (TRUNCATED when the decoded length is under
 * 90 % of the header/size estimate).
 */
import { id3v2TotalSize, parseId3v2, parseId3v1, parseMpegInfo, readFrameHeader, type Id3Tags, type MpegInfo, type FrameHeader } from './id3.ts';

export type FileProblemCode = 'EMPTY_FILE' | 'NOT_AUDIO' | 'BAD_FILE' | 'TRUNCATED';
/** Codes that mean "leave this file out of the book". TRUNCATED files stay in. */
export const REJECT_CODES: readonly FileProblemCode[] = ['EMPTY_FILE', 'NOT_AUDIO', 'BAD_FILE'];

export interface InspectResult {
  /** Set when there is a problem; undefined for a healthy MP3. */
  code?: FileProblemCode;
  /** True for EMPTY_FILE / NOT_AUDIO / BAD_FILE (leave out of the book). */
  rejected: boolean;
  /** Developer-facing explanation, e.g. "header says 160913 audio bytes, file has 64345". */
  detail?: string;
  /** What the bytes look like when NOT_AUDIO: 'wav' | 'flac' | 'ogg' | 'mp4' | 'text' | 'jpeg' | ... */
  sniffed?: string;
  /** Best estimate of the playable duration in seconds (0 when rejected). Exact length comes from decoding. */
  durationEstimate: number;
  /**
   * What the file should hold if complete: the Xing/Info length when its frame
   * count is plausible, else the size-based estimate. createBook compares the
   * decoded length against this (TRUNCATED below 90 %).
   */
  expectedDurationSeconds: number;
  /** ID3v2 tags (ID3v1 fills gaps), or null. Pictures are included (cover candidates). */
  tags: Id3Tags | null;
  /** First-frame / Xing / LAME info, or null when rejected. NOTE: `mpeg.offset` is relative to the audio start; use `audioOffset`. */
  mpeg: MpegInfo | null;
  /** Absolute byte offset of the first MPEG frame (after ID3v2 and junk). Set when not rejected. */
  audioOffset?: number;
  /** Absolute end of the audio (before ID3v1 / APEv2 / Lyrics3 trailers). Set when not rejected. */
  audioEnd?: number;
  size: number;
  /** Milliseconds spent (diagnostics). */
  ms: number;
}

/** Bytes of ID3v2 tag read for tags; larger tags are parsed from this prefix only. */
export const TAG_READ_CAP = 8 << 20;
export const HEAD_AUDIO_BYTES = 64 << 10;
export const TAIL_BYTES = 16 << 10;
/** TRUNCATED when the audio present is below this fraction of the Xing/Info byte count. */
export const TRUNCATION_RATIO = 0.9;

/** Anything with Blob's slice/size (File, Blob). */
export interface BlobLike {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

async function read(file: BlobLike, start: number, end: number): Promise<Uint8Array> {
  if (end <= start) return new Uint8Array(0);
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** Inspect one file (see module docs). Never throws for bad content. */
export async function inspectFile(file: BlobLike): Promise<InspectResult> {
  const t0 = now();
  try {
    return await inspectFileUnsafe(file, t0);
  } catch (e) {
    // e.g. NotReadableError: the file was moved/deleted after the drop, or a folder entry.
    return done({ code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, tags: null, mpeg: null, size: file.size, detail: `could not be read: ${(e as Error)?.message ?? e}` }, t0);
  }
}

async function inspectFileUnsafe(file: BlobLike, t0: number): Promise<InspectResult> {
  const size = file.size;
  if (size === 0) return done({ code: 'EMPTY_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, tags: null, mpeg: null, size, detail: '0 bytes' }, t0);
  const first = await read(file, 0, Math.min(size, 10));
  const tagSize = first.length >= 10 ? id3v2TotalSize(first) : 0;
  const tagBytes = tagSize > 0 ? await read(file, 0, Math.min(tagSize, TAG_READ_CAP, size)) : new Uint8Array(0);
  const audioStart = Math.min(tagSize, size);
  const head = await read(file, audioStart, Math.min(size, audioStart + HEAD_AUDIO_BYTES));
  const tailStart = Math.max(audioStart, size - TAIL_BYTES);
  const tail = await read(file, tailStart, size);
  return done(inspectBytes({ size, tagBytes, audioStart, head, tailStart, tail }), t0);
}

/** Inspect many files (4 at a time). Results are in input order. */
export async function inspectFiles(files: readonly BlobLike[]): Promise<InspectResult[]> {
  const out: InspectResult[] = new Array(files.length);
  let next = 0;
  const worker = async () => { while (next < files.length) { const i = next++; out[i] = await inspectFile(files[i]); } };
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
  return out;
}

export interface InspectInput {
  size: number;
  /** The ID3v2 tag bytes from offset 0 (possibly capped), or empty. */
  tagBytes: Uint8Array;
  /** Absolute offset where audio starts (= ID3v2 tag size). */
  audioStart: number;
  /** Up to 64 KB from audioStart. */
  head: Uint8Array;
  /** Absolute offset of `tail`. */
  tailStart: number;
  /** The last bytes of the file (up to 16 KB). */
  tail: Uint8Array;
}

/** Pure core of inspectFile (testable without Blobs). */
export function inspectBytes(x: InspectInput): Omit<InspectResult, 'ms'> {
  const { size } = x;
  let tags: Id3Tags | null = null;
  if (x.tagBytes.length) { try { tags = parseId3v2(x.tagBytes); } catch { tags = null; } }
  const v1 = parseId3v1(x.tail);
  if (v1) tags = mergeV1(tags, v1);
  const base = { tags, size };
  if (size === 0) return { ...base, code: 'EMPTY_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: '0 bytes' };
  if (x.audioStart >= size) return { ...base, code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: 'ID3 tag runs to the end of the file; no audio' };

  const sniffed = sniffMagic(x.head) ?? (x.audioStart === 0 ? null : null);
  if (sniffed) return { ...base, code: 'NOT_AUDIO', rejected: true, sniffed, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: `looks like ${sniffed}, not MP3` };
  const mpeg = parseMpegInfo(x.head, 0);
  if (!mpeg) {
    if (looksLikeText(x.head)) return { ...base, code: 'NOT_AUDIO', rejected: true, sniffed: 'text', durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: 'looks like text, not MP3' };
    return { ...base, code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: `no MPEG frame sync in the first ${x.head.length} bytes after the ID3 tag` };
  }

  // Audio region: after ID3v2 + junk before the first frame, before ID3v1 / APEv2 trailers.
  const firstFrame = x.audioStart + mpeg.offset;
  const audioEnd = trailerStart(x.tail, x.tailStart, size);
  const audioBytes = Math.max(0, audioEnd - firstFrame);
  const h = readFrameHeader(x.head, mpeg.offset)!;

  // Xing/Info: trust frames only if the implied average frame size is plausible.
  const xingFrameBytes = mpeg.frames && mpeg.bytes ? mpeg.bytes / mpeg.frames : undefined;
  const framesPlausible = xingFrameBytes !== undefined && xingFrameBytes >= 24 && xingFrameBytes <= 2881;
  const avgFrameBytes = framesPlausible ? xingFrameBytes! : h.frameBytes;

  let code: FileProblemCode | undefined;
  let detail: string | undefined;
  if (mpeg.bytes && audioBytes < TRUNCATION_RATIO * mpeg.bytes) {
    code = 'TRUNCATED';
    detail = `header says ${mpeg.bytes} audio bytes, file has ${audioBytes} (${Math.round((100 * audioBytes) / mpeg.bytes)} %)`;
  } else if (endsMidFrame(x.tail, x.tailStart, audioEnd, h)) {
    code = 'TRUNCATED';
    detail = 'the last MPEG frame is incomplete (file cut off mid-frame)';
  }

  // Duration estimate.
  let durationEstimate: number;
  const complete = code === undefined;
  if (complete && framesPlausible && mpeg.durationSeconds) durationEstimate = mpeg.durationSeconds;
  else {
    const frames = audioBytes / avgFrameBytes;
    const trim = (mpeg.encoderDelay ?? 0) + (complete ? mpeg.encoderPadding ?? 0 : 0) + 529;
    durationEstimate = Math.max(0, (frames * h.samplesPerFrame - trim) / h.sampleRate);
  }
  const sizeBased = Math.max(0, ((audioBytes / avgFrameBytes) * h.samplesPerFrame) / h.sampleRate);
  const expectedDurationSeconds = framesPlausible && mpeg.durationSeconds ? mpeg.durationSeconds : sizeBased;
  const r: Omit<InspectResult, 'ms'> = { ...base, rejected: false, durationEstimate, expectedDurationSeconds, mpeg, audioOffset: firstFrame, audioEnd };
  if (code) { r.code = code; r.detail = detail; }
  return r;
}

function done(r: Omit<InspectResult, 'ms'>, t0: number): InspectResult {
  return { ...r, ms: now() - t0 };
}
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function mergeV1(tags: Id3Tags | null, v1: NonNullable<ReturnType<typeof parseId3v1>>): Id3Tags {
  const t: Id3Tags = tags ?? ({ pictures: [] } as unknown as Id3Tags);
  for (const k of ['title', 'artist', 'album', 'year', 'track'] as const) if (!t[k] && v1[k]) (t as unknown as Record<string, unknown>)[k] = v1[k];
  return t;
}

/** Magic-byte sniff for common non-MP3 files. Null = no known non-MP3 signature. */
export function sniffMagic(b: Uint8Array): string | null {
  const s = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  if (b.length < 4) return null;
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return 'wav';
  if (s(0, 4) === 'RIFF') return 'riff';
  if (s(0, 4) === 'FORM' && (s(8, 4) === 'AIFF' || s(8, 4) === 'AIFC')) return 'aiff';
  if (s(0, 4) === 'fLaC') return 'flac';
  if (s(0, 4) === 'OggS') return 'ogg';
  if (s(4, 4) === 'ftyp') return 'mp4';
  if (s(0, 4) === '\x1aE\xdf\xa3') return 'webm';
  if (s(0, 6) === '#!AMR\n') return 'amr';
  if (s(0, 4) === 'MThd') return 'midi';
  if (s(0, 4) === '%PDF') return 'pdf';
  if (s(0, 4) === 'PK\x03\x04') return 'zip';
  if (s(0, 4) === '\x89PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  // ADTS AAC (0xFFF1 / 0xFFF9) shares the 0xFFE sync with MPEG audio but has layer bits 00.
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  return null;
}

/** Valid UTF-8 (ASCII included) in the first 512 bytes, almost all printable. */
function looksLikeText(b: Uint8Array): boolean {
  const n = Math.min(512, b.length);
  if (n === 0) return false;
  let str: string | null = null;
  // Allow a multi-byte character cut by the 512-byte window.
  for (let cut = 0; cut <= 3 && str === null; cut++) {
    try { str = new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, n - cut)); } catch { str = null; }
  }
  if (str === null || str.length === 0) return false;
  let printable = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0)!;
    if (c === 9 || c === 10 || c === 13 || (c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c < 0xa0))) printable++;
  }
  return printable / [...str].length > 0.95;
}

/** Absolute offset where trailing tags (ID3v1 "TAG", APEv2 "APETAGEX", Lyrics3) begin, else size. */
function trailerStart(tail: Uint8Array, tailStart: number, size: number): number {
  let end = size;
  const rel = (abs: number) => abs - tailStart;
  const at = (abs: number, str: string) => {
    const o = rel(abs);
    if (o < 0 || o + str.length > tail.length) return false;
    for (let i = 0; i < str.length; i++) if (tail[o + i] !== str.charCodeAt(i)) return false;
    return true;
  };
  if (at(end - 128, 'TAG')) end -= 128;
  if (at(end - 9, 'LYRICS200')) {
    const o = rel(end - 15);
    const len = o >= 0 ? parseInt(String.fromCharCode(...tail.subarray(o, o + 6)), 10) : NaN;
    if (Number.isFinite(len)) end -= len + 15;
  }
  if (at(end - 32, 'APETAGEX')) {
    const o = rel(end - 32);
    const dv = new DataView(tail.buffer, tail.byteOffset + o, 32);
    const tagSize = dv.getUint32(12, true);
    const hasHeader = (dv.getUint32(20, true) & 0x80000000) !== 0;
    end -= tagSize + (hasHeader ? 32 : 0);
  }
  return Math.max(tailStart, end);
}

/**
 * Follow frame chains inside the tail. If some chain of >= 2 frames lands
 * exactly on `audioEnd`, the file ends cleanly. If none does but a chain of
 * >= 3 frames runs past the end (last frame incomplete), it was cut mid-frame.
 * Otherwise (junk at the end, free-format, tail too short) we don't flag.
 */
function endsMidFrame(tail: Uint8Array, tailStart: number, audioEnd: number, ref: FrameHeader): boolean {
  const end = audioEnd - tailStart;
  if (end < 8) return false;
  const visited = new Uint8Array(end + 1);
  let overshoot = false;
  for (let o = 0; o + 4 <= end; o++) {
    if (visited[o] || tail[o] !== 0xff) continue;
    let p = o, count = 0;
    for (;;) {
      if (p >= end) break;
      const h = p + 4 <= end ? readFrameHeader(tail, p) : null;
      if (!h || h.version !== ref.version || h.layer !== ref.layer || h.sampleRate !== ref.sampleRate || h.frameBytes <= 4) break;
      visited[p] = 1;
      p += h.frameBytes;
      count++;
    }
    if (count >= 2 && p === end) return false;
    if (count >= 3 && p > end) overshoot = true;
  }
  return overshoot;
}

/** A per-file warning returned with the finished book. */
export interface FileWarning {
  fileIndex: number;
  name: string;
  /** 'TRUNCATED' (show in the UI) or 'SKIPPED_FRAMES' (informational: corrupt frames skipped mid-file). */
  code: 'TRUNCATED' | 'SKIPPED_FRAMES';
  detail: string;
}

/** A file left out of the book. */
export interface FileRejection {
  fileIndex: number;
  name: string;
  code: 'EMPTY_FILE' | 'NOT_AUDIO' | 'BAD_FILE';
  detail?: string;
}

/**
 * Decode-time backstop (used by createBook after decoding a file): TRUNCATED
 * when the decoded length is under 90 % of what the header/size promised, or
 * when the decoder reported errors in the last frames (unexpected end).
 */
export function checkDecoded(
  r: Pick<InspectResult, 'expectedDurationSeconds' | 'code' | 'detail'>,
  decodedSeconds: number,
  opts: { decoderErrors?: number; errorNearEnd?: boolean } = {},
): { code: 'TRUNCATED' | 'SKIPPED_FRAMES'; detail: string }[] {
  const out: { code: 'TRUNCATED' | 'SKIPPED_FRAMES'; detail: string }[] = [];
  const exp = r.expectedDurationSeconds;
  if (r.code === 'TRUNCATED') out.push({ code: 'TRUNCATED', detail: r.detail ?? 'file seems cut off' });
  else if (exp > 0 && decodedSeconds < TRUNCATION_RATIO * exp)
    out.push({ code: 'TRUNCATED', detail: `decoded ${decodedSeconds.toFixed(2)} s of an expected ${exp.toFixed(2)} s (${Math.round((100 * decodedSeconds) / exp)} %)` });
  else if (opts.errorNearEnd) out.push({ code: 'TRUNCATED', detail: 'the decoder hit an unexpected end of data' });
  if (opts.decoderErrors) out.push({ code: 'SKIPPED_FRAMES', detail: `${opts.decoderErrors} corrupt frame(s) skipped` });
  return out;
}
```

## `engine/src/mp4writer.ts`

```ts
/**
 * M4BWriter: a streaming, dependency-free MP4/M4B muxer for one AAC-LC track,
 * with QuickTime + Nero chapters and iTunes audiobook metadata.
 *
 * ## How it is used
 * ```ts
 * const writer = new M4BWriter({ sampleRate: 44100, channels: 1,
 *   audioSpecificConfig: asc, encoderDelay: 1024 }, sink);
 * for (const frame of encodedFrames) writer.addFrame(frame);      // streams to sink
 * const header = writer.finalize({ chapters, metadata, totalSamples });
 * // Final file = header ++ (all bytes written to the sink, unchanged).
 * const blob = new Blob([header, opfsFile], { type: 'audio/mp4' });
 * ```
 *
 * ## File layout ("fast start": index before audio)
 * ```
 * ftyp                       'M4B ' (compatible M4B , M4A , mp42, isom)
 * moov
 *   mvhd                     timescale = sampleRate
 *   trak (id 1, audio)       tkhd(enabled) edts/elst(skip priming) tref/chap->2
 *     mdia/minf/stbl         stsd(mp4a+esds) stts stsc stsz stco|co64
 *   trak (id 2, chapters)    QuickTime 'text' track, tkhd NOT enabled
 *     mdia/minf              gmhd(gmin,text) stbl: one sample per chapter
 *   udta
 *     meta(hdlr mdir/appl)/ilst   ©nam ©ART aART ©alb ©wrt ©day ©gen desc stik covr ©too ----:iTunSMPB
 *     chpl                   Nero chapter list (v1, 100 ns units; omitted if > 255 chapters)
 * mdat (8- or 16-byte header) [audio frames ...][chapter text samples]
 * ```
 * Everything after the mdat header is exactly what was written to the sink.
 * The chapter text track's samples live in their own chunk after the audio,
 * appended to the sink by finalize(). Box layout of the chapter track mirrors
 * what ffmpeg's mov muxer writes for `-f ipod`/`.m4b` with chapters (verified
 * field-by-field in test/integration/reference.test.ts).
 *
 * Memory: 4 bytes per frame for the size table (~14 MB for a 20 h book at
 * 44.1 kHz) plus 8 bytes per ~1 s chunk. No audio is retained.
 */

import { ByteWriter, F64List, U32List, utf8Bytes, utf8Truncated } from './bytes.ts';
import type { ByteSink } from './sink.ts';

export interface M4BWriterOptions {
  /** Audio sample rate in Hz (also used as the movie and media timescale). */
  sampleRate: number;
  /** Channel count (1 or 2 for Bindery). */
  channels: number;
  /** AudioSpecificConfig from the encoder (WebCodecs `decoderConfig.description`). */
  audioSpecificConfig: Uint8Array;
  /**
   * AAC priming samples at the start of the stream (typically 1024 for
   * ffmpeg/WebCodecs-on-Chrome, 2112 for Apple's encoder). Written as the edit
   * list media_time so playback starts on real audio. Default 0.
   */
  encoderDelay?: number;
  /** Target bitrate (bits/s). Only used for esds if no frames are written. */
  bitrate?: number;
  /** Seconds of audio per chunk (stsc grouping). Default 1. */
  chunkSeconds?: number;
}

export interface Chapter {
  title: string;
  /**
   * Start, in samples at `sampleRate`, on the presentation timeline (i.e.
   * after priming is skipped; 0 = first real audio sample). Must be strictly
   * increasing and the first chapter must start at 0.
   */
  startSample: number;
}

export interface CoverArt {
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
}

export interface BookMetadata {
  title: string;
  author: string;
  narrator?: string;
  year?: string | number;
  /** Default 'Audiobook'. */
  genre?: string;
  description?: string;
  cover?: CoverArt;
}

export interface FinalizeOptions {
  chapters: Chapter[];
  metadata: BookMetadata;
  /**
   * Real PCM sample count fed to the encoder (excludes priming and padding).
   * Default: sum of frame durations minus encoderDelay. Determines the
   * playback duration and the last chapter's length.
   */
  totalSamples?: number;
  /** Write the QuickTime chapter text track (Apple). Default true. */
  textChapterTrack?: boolean;
  /** Write the Nero `chpl` chapter list. Default true. Always omitted above 255 chapters. */
  neroChapters?: boolean;
  /** Write the `----:com.apple.iTunes:iTunSMPB` gapless tag. Default true. */
  iTunSMPB?: boolean;
  /** Always use 64-bit chunk offsets (co64). For testing; normally automatic. */
  forceCo64?: boolean;
  /** Creation/modification time stored in mvhd/tkhd/mdhd. Default: epoch 0 (as ffmpeg). */
  creationTime?: Date;
}

/** Facts about the finished file (available as `writer.layout` after finalize). */
export interface M4BLayout {
  headerBytes: number;
  payloadBytes: number;
  fileBytes: number;
  frames: number;
  durationSamples: number;
  co64: boolean;
  largeMdat: boolean;
  /** Whether 64-bit (version 1) header boxes were used. */
  v1Boxes: boolean;
  chapters: number;
  neroChapters: number;
}

const MAX_U32 = 0xffffffff;
/**
 * Durations above this switch mvhd/tkhd/mdhd/elst to version 1 (64-bit).
 * Some readers treat 32-bit durations as signed, so we switch at 2^31-1
 * (about 13.5 h at 44.1 kHz), not at 2^32.
 */
export const V1_DURATION_LIMIT = 0x7fffffff;
/** Nero chpl stores the count in one byte; above this we omit chpl entirely. */
export const MAX_NERO_CHAPTERS = 255;
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
/** 'und' packed as ISO-639-2/T (three 5-bit letters, each minus 0x60). */
const LANG_UND = 0x55c4;
/** Seconds between 1904-01-01 (QuickTime epoch) and 1970-01-01. */
const MAC_EPOCH_OFFSET = 2082844800;

/**
 * `gmhd` box for the chapter text track, byte-for-byte as ffmpeg writes it
 * (movenc.c mov_write_gmhd_tag): gmin (graphicsMode 0x40 dither copy,
 * opcolor 0x8000 x3) + QuickTime 'text' media info atom with identity matrix.
 */
const GMHD_BOX = hex(
  '0000004c676d686400000018676d696e000000000040800080008000000000000000002c7465787400010000' +
    '0000000000000000000000000001000000000000000000000000000040000000',
);

/**
 * Body of the QuickTime 'text' sample description after the 6 reserved bytes
 * and data_reference_index: display flags, justification, colors, default
 * text box, font info and an `ftab` font table. Identical to ffmpeg's
 * `chapter_properties` (movenc.c), which Apple players accept.
 */
const TEXT_SAMPLE_ENTRY_BODY = hex(
  '0000000100000000000000000000000000000000000000010000000000000000000d667461620001000100',
);

/** 'encd' atom appended to each chapter sample: text encoding = UTF-8 (0x100). */
const ENCD_ATOM = hex('0000000c656e636400000100');

function hex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

export class M4BWriter {
  private readonly sampleRate: number;
  private readonly channels: number;
  private readonly asc: Uint8Array;
  private readonly encoderDelay: number;
  private readonly targetBitrate: number;
  private readonly framesPerChunk: number;

  private readonly sizes = new U32List();
  /** stts runs: parallel arrays of [count, duration]. */
  private readonly sttsCounts: number[] = [];
  private readonly sttsDeltas: number[] = [];
  /** Byte offset (relative to payload start) of each audio chunk. */
  private readonly chunkOffsets = new F64List();
  /** Total bytes written to the sink (audio, then chapter text samples). */
  private payloadBytes = 0;
  /** Audio-only bytes written to the sink. */
  private audioBytes = 0;
  private mediaSamples = 0;
  private maxFrameBytes = 0;
  private finalized = false;
  /** Set after finalize(). */
  layout: M4BLayout | null = null;

  constructor(options: M4BWriterOptions, private readonly sink: ByteSink) {
    const { sampleRate, channels, audioSpecificConfig } = options;
    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 65535)
      throw new RangeError(`sampleRate must be an integer 1..65535, got ${sampleRate}`);
    if (!Number.isInteger(channels) || channels < 1 || channels > 8)
      throw new RangeError(`channels must be 1..8, got ${channels}`);
    if (!(audioSpecificConfig instanceof Uint8Array) || audioSpecificConfig.length < 2)
      throw new TypeError('audioSpecificConfig must be a Uint8Array of at least 2 bytes');
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.asc = audioSpecificConfig.slice();
    this.encoderDelay = options.encoderDelay ?? 0;
    if (!Number.isInteger(this.encoderDelay) || this.encoderDelay < 0)
      throw new RangeError('encoderDelay must be a non-negative integer');
    this.targetBitrate = options.bitrate ?? 0;
    const chunkSeconds = options.chunkSeconds ?? 1;
    this.framesPerChunk = Math.max(1, Math.round((sampleRate * chunkSeconds) / 1024));
  }

  /** Frames added so far. */
  get frameCount(): number {
    return this.sizes.length;
  }
  /** Audio payload bytes written to the sink so far. */
  get bytesWritten(): number {
    return this.audioBytes;
  }
  /** Sum of frame durations so far (includes priming). */
  get samplesWritten(): number {
    return this.mediaSamples;
  }

  /**
   * Append one raw AAC access unit (no ADTS header). The bytes are written to
   * the sink immediately; only the size is remembered.
   */
  addFrame(data: Uint8Array, durationInSamples = 1024): void {
    if (this.finalized) throw new Error('addFrame() after finalize()');
    if (data.length === 0) throw new RangeError('empty AAC frame');
    if (!Number.isInteger(durationInSamples) || durationInSamples <= 0)
      throw new RangeError('durationInSamples must be a positive integer');
    if (this.sizes.length % this.framesPerChunk === 0) this.chunkOffsets.push(this.payloadBytes);
    this.sink.write(data);
    this.sizes.push(data.length);
    this.payloadBytes += data.length;
    this.audioBytes += data.length;
    this.mediaSamples += durationInSamples;
    if (data.length > this.maxFrameBytes) this.maxFrameBytes = data.length;
    const n = this.sttsDeltas.length;
    if (n > 0 && this.sttsDeltas[n - 1] === durationInSamples) this.sttsCounts[n - 1]++;
    else {
      this.sttsDeltas.push(durationInSamples);
      this.sttsCounts.push(1);
    }
  }

  /**
   * Finish the file. Appends the chapter text samples to the sink, flushes it,
   * and returns the header (ftyp + moov + mdat box header). The complete M4B
   * is `header` followed by the sink's bytes.
   */
  finalize(opts: FinalizeOptions): Uint8Array {
    if (this.finalized) throw new Error('finalize() called twice');
    if (this.sizes.length === 0) throw new Error('no audio frames were added');
    this.finalized = true;

    const maxPresentation = this.mediaSamples - this.encoderDelay;
    if (maxPresentation <= 0) throw new Error('encoderDelay is longer than the audio');
    const duration = opts.totalSamples ?? maxPresentation;
    if (!Number.isInteger(duration) || duration <= 0 || duration > maxPresentation)
      throw new RangeError(`totalSamples must be 1..${maxPresentation}, got ${opts.totalSamples}`);

    const chapters = validateChapters(opts.chapters, duration);
    const useText = (opts.textChapterTrack ?? true) && chapters.length > 0;
    // chpl's count is one byte. Rather than write a truncated list that
    // disagrees with the text track, omit chpl above 255 chapters.
    const useNero = (opts.neroChapters ?? true) && chapters.length > 0 && chapters.length <= MAX_NERO_CHAPTERS;

    // --- chapter text samples go into the payload, after the audio, as one chunk
    const audioBytes = this.audioBytes;
    const textSampleSizes: number[] = [];
    if (useText) {
      for (const ch of chapters) {
        const title = utf8Truncated(ch.title, 0xffff);
        const s = new ByteWriter(title.length + 14);
        s.u16(title.length).bytes(title).bytes(ENCD_ATOM);
        const bytes = s.toBytes();
        this.sink.write(bytes);
        textSampleSizes.push(bytes.length);
        this.payloadBytes += bytes.length;
      }
    }
    this.sink.flush?.();
    const payload = this.payloadBytes;

    const largeMdat = 8 + payload > MAX_U32;
    const mdatHeader = new ByteWriter(16);
    if (largeMdat) mdatHeader.u32(1).fourcc('mdat').u64(16 + payload);
    else mdatHeader.u32(8 + payload).fourcc('mdat');
    const ftyp = buildFtyp();

    const ctx: MoovContext = {
      duration,
      chapters,
      useText,
      useNero,
      textSampleSizes,
      textOffsetInPayload: audioBytes,
      metadata: opts.metadata,
      iTunSMPB: opts.iTunSMPB ?? true,
      macTime: opts.creationTime ? Math.floor(opts.creationTime.getTime() / 1000) + MAC_EPOCH_OFFSET : 0,
      base: 0,
      // Decide co64 up front when the payload alone passes 4 GiB (so the
      // sizing pass never computes 32-bit offsets that cannot fit); the
      // check after sizing catches the case where moov pushes it over.
      co64: (opts.forceCo64 ?? false) || ftyp.length + mdatHeader.length + payload > MAX_U32,
      // One decision for every header box: the longest value is the audio
      // media duration (includes priming), all in the same timescale.
      v1: this.mediaSamples > V1_DURATION_LIMIT,
      textTimescale: this.sampleRate,
    };
    // A single chapter longer than 2^31-1 samples would not fit a safe 32-bit
    // stts delta; fall back to a millisecond timescale for the chapter track.
    for (let i = 0; i < chapters.length; i++) {
      const end = i + 1 < chapters.length ? chapters[i + 1].startSample : duration;
      if (end - chapters[i].startSample > V1_DURATION_LIMIT) ctx.textTimescale = 1000;
    }
    // moov size does not depend on offset values, only on stco vs co64.
    let moovSize = this.buildMoov(ctx).length;
    let headerBytes = ftyp.length + moovSize + mdatHeader.length;
    if (!ctx.co64 && headerBytes + payload > MAX_U32) {
      ctx.co64 = true;
      moovSize = this.buildMoov(ctx).length;
      headerBytes = ftyp.length + moovSize + mdatHeader.length;
    }
    ctx.base = headerBytes;
    const moov = this.buildMoov(ctx);
    if (moov.length !== moovSize) throw new Error('internal: moov size changed between passes');

    const header = new Uint8Array(headerBytes);
    header.set(ftyp, 0);
    header.set(moov, ftyp.length);
    header.set(mdatHeader.toBytes(), ftyp.length + moov.length);

    this.layout = {
      headerBytes,
      payloadBytes: payload,
      fileBytes: headerBytes + payload,
      frames: this.sizes.length,
      durationSamples: duration,
      co64: ctx.co64,
      largeMdat,
      v1Boxes: ctx.v1,
      chapters: chapters.length,
      neroChapters: useNero ? chapters.length : 0,
    };
    return header;
  }

  // ---------------------------------------------------------------- moov

  private buildMoov(ctx: MoovContext): Uint8Array {
    const w = new ByteWriter(64 * 1024 + this.sizes.length * 4);
    const nextTrackId = ctx.useText ? 3 : 2;
    w.box('moov', (w) => {
      writeMvhd(w, ctx.v1, this.sampleRate, ctx.duration, nextTrackId, ctx.macTime);
      this.writeAudioTrak(w, ctx);
      if (ctx.useText) this.writeChapterTrak(w, ctx);
      this.writeUdta(w, ctx);
    });
    return w.toBytes();
  }

  private writeAudioTrak(w: ByteWriter, ctx: MoovContext): void {
    const sr = this.sampleRate;
    w.box('trak', (w) => {
      writeTkhd(w, ctx.v1, { trackId: 1, duration: ctx.duration, enabled: true, audio: true, macTime: ctx.macTime });
      writeElst(w, ctx.v1, ctx.duration, this.encoderDelay);
      if (ctx.useText) w.box('tref', (w) => w.box('chap', (w) => w.u32(2)));
      w.box('mdia', (w) => {
        writeMdhd(w, ctx.v1, sr, this.mediaSamples, LANG_UND, ctx.macTime);
        writeHdlr(w, 'soun', 'SoundHandler');
        w.box('minf', (w) => {
          w.fullBox('smhd', 0, 0, (w) => w.u16(0).u16(0));
          writeDinf(w);
          w.box('stbl', (w) => {
            w.fullBox('stsd', 0, 0, (w) => {
              w.u32(1);
              this.writeMp4a(w);
            });
            w.fullBox('stts', 0, 0, (w) => {
              w.u32(this.sttsDeltas.length);
              for (let i = 0; i < this.sttsDeltas.length; i++) w.u32(this.sttsCounts[i]).u32(this.sttsDeltas[i]);
            });
            // stsc: all chunks hold framesPerChunk frames except possibly the last.
            const nFrames = this.sizes.length;
            const nChunks = this.chunkOffsets.length;
            const lastCount = nFrames - (nChunks - 1) * this.framesPerChunk;
            w.fullBox('stsc', 0, 0, (w) => {
              if (nChunks === 1 || lastCount === this.framesPerChunk) {
                w.u32(1).u32(1).u32(nChunks === 1 ? lastCount : this.framesPerChunk).u32(1);
              } else {
                w.u32(2).u32(1).u32(this.framesPerChunk).u32(1);
                w.u32(nChunks).u32(lastCount).u32(1);
              }
            });
            this.writeStsz(w);
            writeChunkOffsets(w, ctx.co64, nChunks, (i) => ctx.base + this.chunkOffsets.get(i));
          });
        });
      });
    });
  }

  private writeStsz(w: ByteWriter): void {
    const n = this.sizes.length;
    const d = this.sizes.data;
    let constant = true;
    for (let i = 1; i < n; i++) {
      if (d[i] !== d[0]) {
        constant = false;
        break;
      }
    }
    w.fullBox('stsz', 0, 0, (w) => {
      if (constant) {
        w.u32(d[0]).u32(n);
      } else {
        w.u32(0).u32(n);
        // Bulk big-endian copy of the size table.
        const bytes = new Uint8Array(n * 4);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < n; i++) view.setUint32(i * 4, d[i]);
        w.bytes(bytes);
      }
    });
  }

  private writeMp4a(w: ByteWriter): void {
    const sr = this.sampleRate;
    const seconds = this.mediaSamples / sr;
    const avg = seconds > 0 ? Math.round((this.audioBytes * 8) / seconds) : this.targetBitrate;
    // Peak bitrate over ~1 s chunks.
    let max = avg;
    const nChunks = this.chunkOffsets.length;
    for (let i = 0; i < nChunks; i++) {
      const start = this.chunkOffsets.get(i);
      const end = i + 1 < nChunks ? this.chunkOffsets.get(i + 1) : this.audioBytes;
      const frames = i + 1 < nChunks ? this.framesPerChunk : this.sizes.length - i * this.framesPerChunk;
      const bps = Math.round(((end - start) * 8 * sr) / (frames * 1024));
      if (bps > max) max = bps;
    }
    w.box('mp4a', (w) => {
      w.zeros(6).u16(1); // reserved, data_reference_index
      w.u16(0).u16(0).u32(0); // version, revision, vendor
      w.u16(this.channels).u16(16); // channelcount, samplesize
      w.u16(0).u16(0); // compression_id, packet_size
      w.u32(sr * 0x10000); // samplerate 16.16
      w.fullBox('esds', 0, 0, (w) => {
        const dsi = descriptor(0x05, this.asc);
        const dcd = new ByteWriter();
        dcd.u8(0x40); // objectTypeIndication: MPEG-4 Audio
        dcd.u8((0x05 << 2) | 1); // streamType audio, upStream 0, reserved 1
        dcd.u24(this.maxFrameBytes); // bufferSizeDB
        dcd.u32(max).u32(avg);
        dcd.bytes(dsi);
        const es = new ByteWriter();
        es.u16(1).u8(0); // ES_ID (track id, as ffmpeg), flags
        es.bytes(descriptor(0x04, dcd.toBytes()));
        es.bytes(descriptor(0x06, new Uint8Array([0x02]))); // SLConfig: predefined MP4
        w.bytes(descriptor(0x03, es.toBytes()));
      });
    });
  }

  private writeChapterTrak(w: ByteWriter, ctx: MoovContext): void {
    const sr = this.sampleRate;
    const chapters = ctx.chapters;
    w.box('trak', (w) => {
      writeTkhd(w, ctx.v1, { trackId: 2, duration: ctx.duration, enabled: false, audio: false, macTime: ctx.macTime });
      writeElst(w, ctx.v1, ctx.duration, 0);
      w.box('mdia', (w) => {
        // Language 0 = Macintosh "English", as ffmpeg writes for chapter tracks.
        const ts = ctx.textTimescale;
        const toTs = (samples: number) => (ts === sr ? samples : Math.round((samples * ts) / sr));
        writeMdhd(w, ctx.v1, ts, toTs(ctx.duration), 0, ctx.macTime);
        writeHdlr(w, 'text', 'SubtitleHandler');
        w.box('minf', (w) => {
          w.bytes(GMHD_BOX);
          writeDinf(w);
          w.box('stbl', (w) => {
            w.fullBox('stsd', 0, 0, (w) => {
              w.u32(1);
              w.box('text', (w) => {
                w.zeros(6).u16(1);
                w.bytes(TEXT_SAMPLE_ENTRY_BODY);
              });
            });
            // stts: one entry per chapter duration (run-length merged).
            const deltas: number[] = [];
            const counts: number[] = [];
            for (let i = 0; i < chapters.length; i++) {
              const end = i + 1 < chapters.length ? chapters[i + 1].startSample : ctx.duration;
              const d = toTs(end) - toTs(chapters[i].startSample);
              if (deltas.length && deltas[deltas.length - 1] === d) counts[counts.length - 1]++;
              else {
                deltas.push(d);
                counts.push(1);
              }
            }
            w.fullBox('stts', 0, 0, (w) => {
              w.u32(deltas.length);
              for (let i = 0; i < deltas.length; i++) w.u32(counts[i]).u32(deltas[i]);
            });
            w.fullBox('stsc', 0, 0, (w) => w.u32(1).u32(1).u32(chapters.length).u32(1));
            w.fullBox('stsz', 0, 0, (w) => {
              w.u32(0).u32(ctx.textSampleSizes.length);
              for (const s of ctx.textSampleSizes) w.u32(s);
            });
            writeChunkOffsets(w, ctx.co64, 1, () => ctx.base + ctx.textOffsetInPayload);
          });
        });
      });
    });
  }

  private writeUdta(w: ByteWriter, ctx: MoovContext): void {
    const m = ctx.metadata;
    const sr = this.sampleRate;
    w.box('udta', (w) => {
      w.fullBox('meta', 0, 0, (w) => {
        w.fullBox('hdlr', 0, 0, (w) => {
          w.u32(0).fourcc('mdir').fourcc('appl').u32(0).u32(0).u8(0);
        });
        w.box('ilst', (w) => {
          const text = (key: string, value: string | undefined) => {
            if (value === undefined || value === '') return;
            dataItem(w, key, 1, utf8Bytes(value));
          };
          text('©nam', m.title);
          text('©ART', m.author);
          text('aART', m.author);
          text('©alb', m.title);
          text('©wrt', m.narrator);
          text('©day', m.year === undefined ? undefined : String(m.year));
          text('©gen', m.genre ?? 'Audiobook');
          text('desc', m.description);
          dataItem(w, 'stik', 21, new Uint8Array([2])); // media kind 2 = Audiobook
          text('©too', 'Bindery');
          if (m.cover) {
            const type = m.cover.mime === 'image/png' ? 14 : 13;
            dataItem(w, 'covr', type, m.cover.bytes);
          }
          if (ctx.iTunSMPB) {
            const padding = this.mediaSamples - this.encoderDelay - ctx.duration;
            const h = (v: number, n: number) => v.toString(16).toUpperCase().padStart(n, '0');
            const value =
              ` 00000000 ${h(this.encoderDelay, 8)} ${h(padding, 8)} ${h(ctx.duration, 16)}` +
              ' 00000000'.repeat(8);
            w.box('----', (w) => {
              w.fullBox('mean', 0, 0, (w) => w.bytes(utf8Bytes('com.apple.iTunes')));
              w.fullBox('name', 0, 0, (w) => w.bytes(utf8Bytes('iTunSMPB')));
              w.box('data', (w) => w.u32(1).u32(0).bytes(utf8Bytes(value)));
            });
          }
        });
      });
      if (ctx.useNero) {
        // Nero chapters (only written when there are <= 255 chapters).
        const list = ctx.chapters;
        w.fullBox('chpl', 1, 0, (w) => {
          w.u32(0); // reserved
          w.u8(list.length);
          for (const ch of list) {
            w.u64(Math.round((ch.startSample * 10_000_000) / sr));
            const t = utf8Truncated(ch.title, 255);
            w.u8(t.length).bytes(t);
          }
        });
      }
    });
  }
}

// ------------------------------------------------------------------ helpers

interface MoovContext {
  duration: number;
  chapters: Chapter[];
  useText: boolean;
  useNero: boolean;
  textSampleSizes: number[];
  textOffsetInPayload: number;
  metadata: BookMetadata;
  iTunSMPB: boolean;
  macTime: number;
  /** Absolute file offset of the first payload byte. */
  base: number;
  co64: boolean;
  /** Use version-1 (64-bit) mvhd/tkhd/mdhd/elst. */
  v1: boolean;
  /** Timescale of the chapter text track (normally the sample rate). */
  textTimescale: number;
}

function validateChapters(chapters: Chapter[], duration: number): Chapter[] {
  const out: Chapter[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    if (!Number.isInteger(c.startSample) || c.startSample < 0)
      throw new RangeError(`chapter ${i} startSample must be a non-negative integer`);
    if (i === 0 && c.startSample !== 0) throw new RangeError('first chapter must start at sample 0');
    if (i > 0 && c.startSample <= chapters[i - 1].startSample)
      throw new RangeError(`chapter ${i} does not start after chapter ${i - 1}`);
    if (c.startSample >= duration) throw new RangeError(`chapter ${i} starts at or after the end of the audio`);
    out.push({ title: String(c.title ?? ''), startSample: c.startSample });
  }
  return out;
}

/**
 * ftyp: major 'M4B ' (audiobook), minor 0x200, compatible brands are the
 * audio/generic ones Apple uses for .m4b/.m4a. No video brands ('M4V ',
 * 'qt  ', 'avc1'): a video brand can make iOS open a video player window.
 */
function buildFtyp(): Uint8Array {
  const w = new ByteWriter(32);
  w.box('ftyp', (w) => {
    w.fourcc('M4B ').u32(0x200);
    for (const b of ['M4B ', 'M4A ', 'mp42', 'isom']) w.fourcc(b);
  });
  return w.toBytes();
}

/** Write a time value as 32 or 64 bit depending on the box version. */
function time(w: ByteWriter, v1: boolean, v: number): void {
  if (v1) w.u64(v);
  else w.u32(v);
}

function writeMvhd(w: ByteWriter, v1: boolean, timescale: number, duration: number, nextTrackId: number, macTime: number): void {
  w.fullBox('mvhd', v1 ? 1 : 0, 0, (w) => {
    time(w, v1, macTime);
    time(w, v1, macTime);
    w.u32(timescale);
    time(w, v1, duration);
    w.u32(0x00010000).u16(0x0100).zeros(10); // rate 1.0, volume 1.0, reserved
    for (const m of MATRIX) w.u32(m);
    w.zeros(24); // pre_defined
    w.u32(nextTrackId);
  });
}

function writeTkhd(
  w: ByteWriter,
  v1: boolean,
  o: { trackId: number; duration: number; enabled: boolean; audio: boolean; macTime: number },
): void {
  // flags: 0x1 enabled, 0x2 in movie. The chapter track is in-movie but NOT
  // enabled (flags = 2), exactly as ffmpeg writes it, so players never play
  // or display it as a subtitle stream.
  const flags = o.enabled ? 0x3 : 0x2;
  w.fullBox('tkhd', v1 ? 1 : 0, flags, (w) => {
    time(w, v1, o.macTime);
    time(w, v1, o.macTime);
    w.u32(o.trackId).u32(0);
    time(w, v1, o.duration);
    w.zeros(8); // reserved
    w.u16(0); // layer
    w.u16(o.audio ? 1 : 0); // alternate_group
    w.u16(o.audio ? 0x0100 : 0); // volume
    w.u16(0);
    for (const m of MATRIX) w.u32(m);
    w.u32(0).u32(0); // width, height
  });
}

function writeElst(w: ByteWriter, v1: boolean, segmentDuration: number, mediaTime: number): void {
  w.box('edts', (w) =>
    w.fullBox('elst', v1 ? 1 : 0, 0, (w) => {
      w.u32(1);
      time(w, v1, segmentDuration);
      time(w, v1, mediaTime);
      w.u32(0x00010000); // media_rate 1.0
    }),
  );
}

function writeMdhd(w: ByteWriter, v1: boolean, timescale: number, duration: number, language: number, macTime: number): void {
  w.fullBox('mdhd', v1 ? 1 : 0, 0, (w) => {
    time(w, v1, macTime);
    time(w, v1, macTime);
    w.u32(timescale);
    time(w, v1, duration);
    w.u16(language).u16(0);
  });
}

function writeHdlr(w: ByteWriter, type: string, name: string): void {
  w.fullBox('hdlr', 0, 0, (w) => {
    w.u32(0).fourcc(type).zeros(12);
    w.bytes(utf8Bytes(name)).u8(0);
  });
}

function writeDinf(w: ByteWriter): void {
  w.box('dinf', (w) =>
    w.fullBox('dref', 0, 0, (w) => {
      w.u32(1);
      w.fullBox('url ', 0, 1, () => {}); // flag 1: media data is in this file
    }),
  );
}

function writeChunkOffsets(w: ByteWriter, co64: boolean, n: number, at: (i: number) => number): void {
  if (co64) {
    w.fullBox('co64', 0, 0, (w) => {
      w.u32(n);
      for (let i = 0; i < n; i++) w.u64(at(i));
    });
  } else {
    w.fullBox('stco', 0, 0, (w) => {
      w.u32(n);
      for (let i = 0; i < n; i++) {
        const v = at(i);
        if (v > MAX_U32) throw new Error('internal: stco offset overflow');
        w.u32(v);
      }
    });
  }
}

/** iTunes ilst item: [key][data: type(u32, version 0 + 24-bit type), locale 0, value]. */
function dataItem(w: ByteWriter, key: string, type: number, value: Uint8Array): void {
  w.box(key, (w) => w.box('data', (w) => w.u32(type).u32(0).bytes(value)));
}

/** MPEG-4 descriptor with the 4-byte length form ffmpeg and Apple use. */
function descriptor(tag: number, body: Uint8Array): Uint8Array {
  const len = body.length;
  const out = new Uint8Array(5 + len);
  out[0] = tag;
  out[1] = 0x80 | ((len >> 21) & 0x7f);
  out[2] = 0x80 | ((len >> 14) & 0x7f);
  out[3] = 0x80 | ((len >> 7) & 0x7f);
  out[4] = len & 0x7f;
  out.set(body, 5);
  return out;
}
```

## `engine/src/opfs.ts`

```ts
/**
 * OPFS temp files for the encoded payload (bindery-tmp/<runId>.payload).
 *
 * Ownership: the page holds a Web Lock `bindery-run:<runId>` from before the
 * worker starts until `dispose()` (or cancel). Any `.payload` whose lock is
 * not held belongs to a crashed/closed tab and is deleted at the start of the
 * next run (orphan cleanup). Without Web Locks, files older than 24 h go.
 */
export const TMP_DIR = 'bindery-tmp';
export const LOCK_PREFIX = 'bindery-run:';
const ORPHAN_AGE_MS = 24 * 3600 * 1000;

type Dir = FileSystemDirectoryHandle & { entries?(): AsyncIterable<[string, FileSystemHandle]> };

export async function tmpDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(TMP_DIR, { create: true });
}

export function payloadName(runId: string): string {
  return `${runId}.payload`;
}

export function newRunId(): string {
  const c = globalThis.crypto as Crypto & { randomUUID?(): string };
  return c.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

async function heldLockNames(): Promise<Set<string> | null> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.query) return null;
  const s = await locks.query();
  return new Set([...(s.held ?? []), ...(s.pending ?? [])].map((l) => l.name ?? ''));
}

/** Delete payloads that no live page owns. Returns the names removed. */
export async function cleanupOrphans(exceptRunId?: string): Promise<string[]> {
  const dir = (await tmpDir()) as Dir;
  const held = await heldLockNames();
  const removed: string[] = [];
  if (!dir.entries) return removed;
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file') continue;
    const id = name.replace(/\.payload$/, '');
    if (id === exceptRunId) continue;
    let orphan: boolean;
    if (held) orphan = !held.has(LOCK_PREFIX + id);
    else {
      const f = await (handle as FileSystemFileHandle).getFile().catch(() => null);
      orphan = !f || Date.now() - f.lastModified > ORPHAN_AGE_MS;
    }
    if (!orphan) continue;
    try {
      await dir.removeEntry(name);
      removed.push(name);
    } catch {
      /* still open somewhere: leave it */
    }
  }
  return removed;
}

/**
 * Remove one payload, retrying while a just-terminated worker releases its
 * sync access handle. Chrome 156 takes several seconds after terminate()
 * (measured: removal fails for > 2 s), so retry with backoff for up to ~30 s.
 */
export async function removePayload(runId: string, maxMs = 30_000): Promise<boolean> {
  const dir = await tmpDir();
  const t0 = Date.now();
  for (let delay = 50; ; delay = Math.min(1000, delay * 2)) {
    try {
      await dir.removeEntry(payloadName(runId));
      return true;
    } catch (e) {
      if ((e as DOMException)?.name === 'NotFoundError') return true;
      if (Date.now() - t0 > maxMs) return false;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/** Hold `bindery-run:<runId>` until the returned release() is called. Resolves once held. */
export async function holdRunLock(runId: string): Promise<() => void> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.request) return () => {};
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await new Promise<void>((acquired) => {
    void locks.request(LOCK_PREFIX + runId, () => {
      acquired();
      return released;
    });
  });
  return release;
}

/** Free space check against navigator.storage.estimate(). Returns null when unknown. */
export async function availableBytes(): Promise<number | null> {
  try {
    const e = await navigator.storage.estimate();
    if (typeof e.quota !== 'number' || typeof e.usage !== 'number') return null;
    return e.quota - e.usage;
  } catch {
    return null;
  }
}
```

## `engine/src/pipeline.ts`

```ts
/**
 * Page-side API. The app wires UI to these; everything heavy runs in the worker.
 *
 *   const bindery = createPipeline({ createWorker, ffmpeg: { coreURL, wasmURL } });
 *   await bindery.capabilities();             // { fastPath, fallback, opfs }
 *   const book = await bindery.createBook({ files, plan, metadata, cover, onProgress, signal });
 *   // book.file is a File (header + OPFS payload); save it, then:
 *   await book.dispose();                      // deletes the OPFS temp file
 *
 * src/vite.ts gives a ready-made `createPipeline` for Vite apps.
 */
import { BinderyError } from './errors.ts';
import { outputFilename } from './ingest.ts';
import { holdRunLock, newRunId, removePayload, tmpDir } from './opfs.ts';
import { estimateBookBytes, type BookPlan } from './build.ts';
import type { BookMetadata, Chapter } from './mp4writer.ts';
import type { BookProgress } from './progress.ts';
import type { FileRejection, FileWarning, InspectResult } from './inspect.ts';
import type { BuildSummary, Capabilities, EncoderChoice, FromWorker, ToWorker } from './protocol.ts';

export type { Capabilities, EncoderChoice } from './protocol.ts';

export interface PipelineOptions {
  /** Returns a new module Worker running src/worker.ts. */
  createWorker(): Worker;
  /** URLs of @ffmpeg/core's ESM ffmpeg-core.js and ffmpeg-core.wasm (fallback encoder; fetched only when needed). */
  ffmpeg?: { coreURL: string; wasmURL: string };
}

export interface CreateBookOptions {
  /** The dropped files (any order; `plan` says which go where). */
  files: File[];
  /** Book order + chapter titles (+ optional output format). */
  plan: BookPlan;
  /** Title, author, narrator, year, genre, description. */
  metadata: Omit<BookMetadata, 'cover'>;
  /** Cover image (JPEG/PNG) or null. Downscaled to <= 2400 px, never cropped. */
  cover?: Blob | Uint8Array | null;
  /** inspectFiles() results from drop time (same indices as files). Re-done in the worker if omitted. */
  inspections?: InspectResult[];
  onProgress?(p: BookProgress): void;
  /** Files left out (EMPTY_FILE / NOT_AUDIO / BAD_FILE), reported before encoding starts. */
  onRejected?(rejected: FileRejection[]): void;
  signal?: AbortSignal;
  /** Default 'auto' (WebCodecs when supported, else ffmpeg). */
  encoder?: EncoderChoice;
  /** Output file name. Default outputFilename(title, author). */
  filename?: string;
  /** Test hook: WebCodecs codec (default 'mp4a.40.2'). */
  codec?: string;
}

export interface BookOutput {
  /** The finished M4B (header + OPFS payload; no audio copied into memory). Valid until dispose(). */
  file: File;
  /** Same bytes as `file`. */
  blob: Blob;
  filename: string;
  chapters: Chapter[];
  /** Per chapter: index into `files`. */
  chapterFileIndex: number[];
  rejected: FileRejection[];
  warnings: FileWarning[];
  encoder: 'webcodecs' | 'ffmpeg';
  primingSource: string;
  encoderDelay: number;
  format: BuildSummary['format'];
  layout: BuildSummary['layout'];
  timings: BuildSummary['timings'];
  /** Deletes the OPFS temp file. Call after the download/save finished. */
  dispose(): Promise<void>;
}

export interface Pipeline {
  capabilities(): Promise<Capabilities>;
  createBook(o: CreateBookOptions): Promise<BookOutput>;
}

/** Space the job needs: duration x bitrate/8 x 1.02 + cover + 1 MB. */
export function estimateOutputBytesForPlan(o: { durationSeconds: number; bitrate: number; coverBytes?: number }): number {
  return estimateBookBytes(o.durationSeconds, o.bitrate, o.coverBytes ?? 0);
}

export function createPipeline(opts: PipelineOptions): Pipeline {
  let caps: Promise<Capabilities> | null = null;

  const capabilities = (): Promise<Capabilities> =>
    (caps ??= new Promise<Capabilities>((resolve, reject) => {
      let w: Worker;
      try {
        w = opts.createWorker();
      } catch (e) {
        reject(new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Could not start a module worker', detail: String(e) }));
        return;
      }
      w.onmessage = (ev: MessageEvent<FromWorker>) => {
        if (ev.data.type === 'caps') { resolve(ev.data.caps); w.terminate(); }
        else if (ev.data.type === 'error') { reject(new BinderyError(ev.data.error)); w.terminate(); }
      };
      w.onerror = (ev) => { reject(new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Worker failed to start', detail: ev.message })); w.terminate(); };
      w.postMessage({ type: 'caps' } satisfies ToWorker);
    }).catch((e) => { caps = null; throw e; }));

  const createBook = async (o: CreateBookOptions): Promise<BookOutput> => {
    if (!o.files?.length) throw new BinderyError({ code: 'BAD_INPUT', message: 'No files' });
    if (o.signal?.aborted) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    const runId = newRunId();
    const release = await holdRunLock(runId);
    let worker: Worker;
    try {
      worker = opts.createWorker();
    } catch (e) {
      release();
      throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Could not start a module worker', detail: String(e) });
    }

    let settled = false;
    const cleanup = (): void => {
      worker.terminate();
      void removePayload(runId).finally(release);
    };

    return new Promise<BookOutput>((resolve, reject) => {
      const fail = (err: BinderyError): void => {
        if (settled) return;
        settled = true;
        o.signal?.removeEventListener('abort', onAbort);
        cleanup();
        reject(err);
      };
      const onAbort = (): void => fail(new BinderyError({ code: 'CANCELLED', message: 'Cancelled' }));
      o.signal?.addEventListener('abort', onAbort, { once: true });

      worker.onerror = (ev) => fail(new BinderyError({ code: 'INTERNAL', message: 'Worker crashed', detail: ev.message }));
      worker.onmessage = async (ev: MessageEvent<FromWorker>) => {
        const m = ev.data;
        if (settled) return;
        if (m.type === 'progress') o.onProgress?.(m.progress);
        else if (m.type === 'rejected') o.onRejected?.(m.rejected);
        else if (m.type === 'error') fail(new BinderyError(m.error));
        else if (m.type === 'done') {
          worker.terminate();
          try {
            const payload = await (await (await tmpDir()).getFileHandle(m.payloadName)).getFile();
            const filename = o.filename ?? outputFilename(o.metadata.title, o.metadata.author);
            const parts: BlobPart[] = [m.header as BlobPart, payload];
            const file = new File(parts, filename, { type: 'audio/mp4' });
            settled = true;
            o.signal?.removeEventListener('abort', onAbort);
            let disposed = false;
            const s = m.summary;
            resolve({
              file, blob: file, filename,
              chapters: s.chapters, chapterFileIndex: s.chapterFileIndex, rejected: s.rejected, warnings: s.warnings,
              encoder: s.encoder, primingSource: s.primingSource, encoderDelay: s.encoderDelay, format: s.format, layout: s.layout, timings: s.timings,
              dispose: async () => {
                if (disposed) return;
                disposed = true;
                await removePayload(runId);
                release();
              },
            });
          } catch (e) {
            fail(new BinderyError({ code: 'WRITE_FAILED', message: 'Could not open the finished temp file', detail: String(e) }));
          }
        }
      };
      const req: ToWorker = {
        type: 'build', runId, files: o.files, plan: o.plan, metadata: o.metadata, encoder: o.encoder ?? 'auto',
        ...(o.inspections ? { inspections: o.inspections } : {}),
        ...(o.cover ? { cover: o.cover } : {}),
        ...(opts.ffmpeg ? { ffmpeg: opts.ffmpeg } : {}),
        ...(o.codec ? { codec: o.codec } : {}),
      };
      worker.postMessage(req);
    });
  };

  return { capabilities, createBook };
}
```

## `engine/src/plan.ts`

```ts
/**
 * suggestBook: turn a drop (file names + inspectFiles results + dropped
 * images) into the default plan, metadata and cover choice, using the
 * engine's ingest rules. The UI shows this for editing, then passes
 * `plan`, `metadata` and the chosen cover to createBook.
 */
import { orderFiles, normalizeTitle, pickAuthor, pickNarrator, suggestChapterTitles, titleFromFilename, planCover, missingTracks, type OrderMethod, type CoverPlan, type CoverCandidate } from './ingest.ts';
import type { BookMetadata } from './mp4writer.ts';
import type { BookPlan } from './build.ts';
import type { InspectResult } from './inspect.ts';

export interface SuggestedBook {
  /** Chapters for accepted (non-rejected) files, in book order. */
  plan: BookPlan;
  metadata: Omit<BookMetadata, 'cover'>;
  /** Cover rule result (chosen cover + other dropped images for the picker). */
  cover: CoverPlan;
  /** How files were ordered ('track' tags, or natural 'path' order). */
  method: OrderMethod;
  /** Track numbers missing from a track-ordered set (gap warning). */
  missingTracks: number[];
  /** Indices of files left out by inspection (EMPTY_FILE / NOT_AUDIO / BAD_FILE). */
  rejected: number[];
}

export async function suggestBook(
  names: readonly string[],
  inspections: readonly InspectResult[],
  images: readonly { name: string; bytes: Uint8Array }[] = [],
): Promise<SuggestedBook> {
  const rejected = inspections.map((r, i) => (r.rejected ? i : -1)).filter((i) => i >= 0);
  const items = names.map((name, i) => ({ name, path: name, i, track: inspections[i].tags?.track, disc: inspections[i].tags?.disc })).filter((x) => !inspections[x.i].rejected);
  const { files: ordered, method } = orderFiles(items);
  const first = ordered.length ? inspections[ordered[0].i].tags : null;
  const title = first?.album ? normalizeTitle(first.album) : 'Untitled';
  const author = pickAuthor({ artist: first?.artist, albumArtist: first?.albumArtist });
  const narrator = pickNarrator({ artist: first?.artist, albumArtist: first?.albumArtist, composer: first?.composer, comment: first?.comment, author });
  const titles = suggestChapterTitles(ordered.map((x) => inspections[x.i].tags?.title ?? titleFromFilename(x.name)), {
    bookTitles: [first?.album, title].filter((t): t is string => !!t),
    authors: [first?.artist, author].filter((t): t is string => !!t),
  });
  // Embedded art: the first chapter that has any (covers/different-per-chapter policy).
  const embedded: CoverCandidate[] = ordered.flatMap((x) => (inspections[x.i].tags?.pictures ?? []).map((p) => ({ source: 'embedded' as const, pictureType: p.pictureType, bytes: p.data }))).slice(0, 1);
  const cover = await planCover([...images.map((im) => ({ source: 'dropped' as const, name: im.name, bytes: im.bytes })), ...embedded]);
  const metadata: Omit<BookMetadata, 'cover'> = { title, author, genre: first?.genre ?? 'Audiobook' };
  if (narrator) metadata.narrator = narrator;
  if (first?.year) metadata.year = first.year;
  return {
    plan: { chapters: ordered.map((x, k) => ({ fileIndex: x.i, title: titles[k] })) },
    metadata, cover, method, missingTracks: method === 'track' ? missingTracks(ordered) : [], rejected,
  };
}
```

## `engine/src/progress.ts`

```ts
/** Progress reporting for createBook (see README "Progress events"). */

export type BookPhase = 'preparing' | 'encoding' | 'finalizing';

export interface BookProgress {
  phase: BookPhase;
  /** Index of the chapter (file) being decoded, 0-based. */
  chapterIndex: number;
  chapterCount: number;
  /** Seconds of source audio decoded so far (all chapters). */
  decodedSeconds: number;
  /** Total seconds of source audio (from headers; refined as files finish). */
  totalSeconds: number;
  /** 0..1 over the whole job. */
  fraction: number;
  /** Seconds remaining, or null until the rate is stable (~10 s into encoding). */
  etaSeconds: number | null;
  /** Seconds since createBook started. */
  elapsedSeconds: number;
  /** Which encoder is in use, once known. */
  encoder?: 'webcodecs' | 'ffmpeg';
  /** Optional sub-step, e.g. 'loading-encoder', 'checking-space'. */
  detail?: string;
}

/** Shares of the bar per phase: preparing 0-2 %, encoding 2-99 %, finalizing 99-100 %. */
const PREP = 0.02;
const FINAL = 0.01;
/** ETA stays null until this many seconds of encoding and this much progress. */
export const ETA_WARMUP_SECONDS = 10;

export class ProgressTracker {
  private readonly t0: number;
  private encodeStart: number | null = null;
  private rate: number | null = null; // decoded seconds per wall second (smoothed)
  private lastSample: { t: number; d: number } | null = null;

  constructor(
    private totalSeconds: number,
    private readonly chapterCount: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.t0 = now();
  }

  /** Update the total (e.g. when a file's decoded length differs from its header). */
  setTotalSeconds(s: number): void {
    if (s > 0) this.totalSeconds = s;
  }

  preparing(detail?: string, encoder?: BookProgress['encoder']): BookProgress {
    return this.make('preparing', 0, 0, 0, null, detail, encoder);
  }

  encoding(chapterIndex: number, decodedSeconds: number, encoder?: BookProgress['encoder']): BookProgress {
    const t = this.now();
    if (this.encodeStart === null) this.encodeStart = t;
    const frac = this.totalSeconds > 0 ? Math.min(1, decodedSeconds / this.totalSeconds) : 0;
    const elapsedEnc = (t - this.encodeStart) / 1000;
    if (this.lastSample && t - this.lastSample.t >= 500) {
      const inst = (decodedSeconds - this.lastSample.d) / ((t - this.lastSample.t) / 1000);
      if (inst > 0) this.rate = this.rate === null ? inst : this.rate * 0.85 + inst * 0.15;
      this.lastSample = { t, d: decodedSeconds };
    } else if (!this.lastSample) this.lastSample = { t, d: decodedSeconds };
    let eta: number | null = null;
    if (elapsedEnc >= ETA_WARMUP_SECONDS && decodedSeconds > 0) {
      const avg = decodedSeconds / elapsedEnc;
      const r = this.rate ? (this.rate + avg) / 2 : avg;
      eta = Math.max(0, (this.totalSeconds - decodedSeconds) / r);
    }
    return this.make('encoding', chapterIndex, decodedSeconds, PREP + (1 - PREP - FINAL) * Math.min(frac, 0.999), eta, undefined, encoder);
  }

  finalizing(encoder?: BookProgress['encoder']): BookProgress {
    return this.make('finalizing', this.chapterCount - 1, this.totalSeconds, 1 - FINAL, 0, undefined, encoder);
  }

  private make(phase: BookPhase, chapterIndex: number, decodedSeconds: number, fraction: number, etaSeconds: number | null, detail?: string, encoder?: BookProgress['encoder']): BookProgress {
    const p: BookProgress = {
      phase, chapterIndex, chapterCount: this.chapterCount, decodedSeconds, totalSeconds: this.totalSeconds,
      fraction, etaSeconds, elapsedSeconds: (this.now() - this.t0) / 1000,
    };
    if (encoder) p.encoder = encoder;
    if (detail) p.detail = detail;
    return p;
  }
}
```

## `engine/src/protocol.ts`

```ts
/** Messages between pipeline.ts (page) and worker.ts. Internal; may change. */
import type { BookPlan, BuildResult } from './build.ts';
import type { BookMetadata } from './mp4writer.ts';
import type { BookProgress } from './progress.ts';
import type { FileRejection, InspectResult } from './inspect.ts';
import type { BinderyErrorInfo } from './errors.ts';

export interface Capabilities {
  /** WebCodecs AAC-LC encoding (mp4a.40.2) works here: the fast path. */
  fastPath: boolean;
  /** The ffmpeg.wasm fallback can run (WebAssembly + FileReaderSync in a worker). */
  fallback: boolean;
  /** OPFS sync access handles in a worker (needed for both paths). */
  opfs: boolean;
  /** Extra facts for diagnostics. */
  detail: { webCodecs: boolean; opus: boolean; aacDecode: boolean; locks: boolean; userAgent: string };
}

export type EncoderChoice = 'auto' | 'webcodecs' | 'ffmpeg';

export interface BuildRequest {
  type: 'build';
  runId: string;
  files: File[];
  inspections?: InspectResult[];
  plan: BookPlan;
  metadata: Omit<BookMetadata, 'cover'>;
  cover?: Blob | Uint8Array | null;
  encoder: EncoderChoice;
  ffmpeg?: { coreURL: string; wasmURL: string };
  /** Test hook: codec for the WebCodecs path (default mp4a.40.2). */
  codec?: string;
}

export type ToWorker = { type: 'caps'; codec?: string } | BuildRequest;

export type BuildSummary = Omit<BuildResult, 'header'>;

export type FromWorker =
  | { type: 'caps'; caps: Capabilities }
  | { type: 'progress'; progress: BookProgress }
  | { type: 'rejected'; rejected: FileRejection[] }
  | { type: 'done'; header: Uint8Array; summary: BuildSummary; payloadName: string }
  | { type: 'error'; error: BinderyErrorInfo };
```

## `engine/src/resample.ts`

```ts
/**
 * Streaming windowed-sinc resampler (Kaiser window, ~-90 dB stopband).
 *
 * Bandlimited interpolation evaluated at exact rational positions
 * t_k = k * inRate / outRate (integer math, so no drift over 20+ hours). The
 * kernel is tabulated at 512 phases per input sample with linear interpolation
 * between phases. Cutoff = 0.47 x the lower of the two rates (transition band
 * ends at that rate's Nyquist), 24 zero crossings each side.
 *
 * Output length is exactly round(inputLength * outRate / inRate) after flush().
 */

const PHASES = 512;
const ZERO_CROSSINGS = 24;
const KAISER_BETA = 8.6;
const ROLLOFF = 0.94;

function besselI0(x: number): number {
  let sum = 1, term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 64; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

export class Resampler {
  readonly inRate: number;
  readonly outRate: number;
  readonly channels: number;
  /** Half kernel length in input samples. */
  private readonly half: number;
  private readonly table: Float32Array;
  /** Input history per channel; buf[0] is absolute input index `base`. */
  private bufs: Float32Array[];
  private len = 0;
  private base: number;
  /** Absolute input samples received. */
  private received = 0;
  /** Output samples produced so far. */
  private produced = 0;
  private flushed = false;

  constructor(inRate: number, outRate: number, channels: number) {
    if (!(inRate > 0 && outRate > 0 && Number.isInteger(inRate) && Number.isInteger(outRate))) throw new RangeError('rates must be positive integers');
    this.inRate = inRate;
    this.outRate = outRate;
    this.channels = channels;
    // cutoff in cycles per input sample
    const fc = 0.5 * Math.min(1, outRate / inRate) * ROLLOFF;
    this.half = Math.ceil(ZERO_CROSSINGS / (2 * fc));
    const n = this.half * PHASES + 2;
    this.table = new Float32Array(n);
    const i0b = besselI0(KAISER_BETA);
    for (let i = 0; i < n; i++) {
      const t = i / PHASES;
      const x = 2 * fc * t;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = t / this.half;
      const w = r >= 1 ? 0 : besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / i0b;
      this.table[i] = 2 * fc * sinc * w;
    }
    // History starts with `half` zeros before input sample 0.
    this.bufs = Array.from({ length: channels }, () => new Float32Array(Math.max(4096, this.half * 4)));
    this.len = this.half;
    this.base = -this.half;
  }

  /** Total output samples that flush() will have produced for `inputSamples` input samples. */
  static outputLength(inputSamples: number, inRate: number, outRate: number): number {
    return Math.round((inputSamples * outRate) / inRate);
  }

  /** Feed planar input (one Float32Array per channel, equal lengths). Returns the output available so far. */
  process(input: readonly Float32Array[]): Float32Array[] {
    if (this.flushed) throw new Error('Resampler already flushed');
    const n = input[0]?.length ?? 0;
    this.append(input, n);
    this.received += n;
    return this.produce(false);
  }

  /** Signal end of input; returns the remaining output (zero-padded tail). */
  flush(): Float32Array[] {
    if (this.flushed) return this.bufs.map(() => new Float32Array(0));
    this.flushed = true;
    const pad = Array.from({ length: this.channels }, () => new Float32Array(this.half + 2));
    this.append(pad, this.half + 2);
    return this.produce(true);
  }

  private append(input: readonly Float32Array[], n: number): void {
    if (this.len + n > this.bufs[0].length) {
      const size = Math.max(this.bufs[0].length * 2, this.len + n);
      this.bufs = this.bufs.map((b) => { const nb = new Float32Array(size); nb.set(b.subarray(0, this.len)); return nb; });
    }
    for (let c = 0; c < this.channels; c++) this.bufs[c].set(input[c].subarray(0, n), this.len);
    this.len += n;
  }

  private produce(final: boolean): Float32Array[] {
    const { inRate, outRate, half, table } = this;
    const target = final ? Resampler.outputLength(this.received, inRate, outRate) : Infinity;
    // Last absolute input index available (exclusive) for a full kernel.
    const avail = this.base + this.len;
    // Largest k with t_k + half < avail  ->  k*inRate/outRate < avail - half
    let kEnd = Math.floor(((avail - half - 1) * outRate) / inRate) + 1;
    if (final) kEnd = target;
    kEnd = Math.min(kEnd, target);
    const count = Math.max(0, kEnd - this.produced);
    const out = Array.from({ length: this.channels }, () => new Float32Array(count));
    for (let j = 0; j < count; j++) {
      const k = this.produced + j;
      // t = k * inRate / outRate as integer part + fraction (exact)
      const num = k * inRate;
      const ti = Math.floor(num / outRate);
      const frac = (num - ti * outRate) / outRate;
      const first = ti - half + 1; // absolute index of first tap
      for (let c = 0; c < this.channels; c++) {
        const b = this.bufs[c];
        let acc = 0;
        let idx = first - this.base;
        for (let tap = first; tap <= ti + half; tap++, idx++) {
          if (idx < 0 || idx >= this.len) continue;
          const d = Math.abs(tap - ti - frac) * PHASES;
          const di = d | 0;
          if (di >= table.length - 1) continue;
          const h = table[di] + (table[di + 1] - table[di]) * (d - di);
          acc += b[idx] * h;
        }
        out[c][j] = acc;
      }
    }
    this.produced += count;
    // Drop history no longer needed by the next output.
    const nextT = Math.floor((this.produced * inRate) / outRate);
    const keepFrom = nextT - half - 1;
    const drop = keepFrom - this.base;
    if (drop > 65536) {
      for (let c = 0; c < this.channels; c++) this.bufs[c].copyWithin(0, drop, this.len);
      this.len -= drop;
      this.base += drop;
    }
    return out;
  }
}
```

## `engine/src/sink.ts`

```ts
/**
 * Byte sinks: where the M4BWriter streams encoded audio payload.
 *
 * The writer never holds audio in memory. It hands each encoded frame to a
 * sink, and at the end appends the (tiny) chapter text samples. The final
 * file is `[header returned by finalize()] + [everything written to the sink]`.
 */
import { BinderyError } from './errors.ts';

export interface ByteSink {
  /** Append bytes. Must copy or consume `bytes` before returning (the caller may reuse the buffer). */
  write(bytes: Uint8Array): void;
  /** Optional: flush buffered data (called once by M4BWriter.finalize). */
  flush?(): void;
}

/** Collects everything in memory. For tests and small books only. */
export class MemorySink implements ByteSink {
  private parts: Uint8Array[] = [];
  byteLength = 0;
  write(bytes: Uint8Array): void {
    this.parts.push(bytes.slice());
    this.byteLength += bytes.length;
  }
  /** Concatenate all written bytes. */
  toBytes(): Uint8Array {
    const out = new Uint8Array(this.byteLength);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** Discards bytes but counts them. Useful to dry-run sizes or test huge layouts. */
export class CountingSink implements ByteSink {
  byteLength = 0;
  write(bytes: Uint8Array): void {
    this.byteLength += bytes.length;
  }
}

/**
 * Minimal structural type of `FileSystemSyncAccessHandle` (OPFS, Web Worker only).
 * Declared here so the library does not depend on the `webworker` lib typings.
 */
export interface SyncAccessHandleLike {
  write(buffer: Uint8Array, options?: { at?: number }): number;
  flush(): void;
  truncate?(size: number): void;
}

/**
 * Writes to an OPFS file through a sync access handle (inside a dedicated worker):
 *
 * ```ts
 * const dir = await navigator.storage.getDirectory();
 * const file = await dir.getFileHandle('bindery-payload.bin', { create: true });
 * const handle = await file.createSyncAccessHandle();
 * const sink = new BufferedSink(new OpfsSink(handle));
 * ```
 * After finalize(): `new Blob([header, await file.getFile()])` is the M4B
 * (close the handle first). No audio is copied into memory.
 */
export class OpfsSink implements ByteSink {
  position = 0;
  constructor(private readonly handle: SyncAccessHandleLike) {
    handle.truncate?.(0);
  }
  write(bytes: Uint8Array): void {
    let off = 0;
    while (off < bytes.length) {
      const n = this.handle.write(bytes.subarray(off), { at: this.position });
      if (n <= 0) throw new BinderyError({ code: 'WRITE_FAILED', message: 'OPFS write wrote 0 bytes (disk full?)' });
      off += n;
      this.position += n;
    }
  }
  flush(): void {
    this.handle.flush();
  }
}

/**
 * Coalesces many small writes (AAC frames are ~200-800 bytes) into large ones.
 * Strongly recommended in front of file-backed sinks.
 */
export class BufferedSink implements ByteSink {
  private buf: Uint8Array;
  private used = 0;
  constructor(private readonly inner: ByteSink, bufferSize = 1 << 20) {
    this.buf = new Uint8Array(bufferSize);
  }
  write(bytes: Uint8Array): void {
    if (bytes.length >= this.buf.length) {
      this.drain();
      this.inner.write(bytes);
      return;
    }
    if (this.used + bytes.length > this.buf.length) this.drain();
    this.buf.set(bytes, this.used);
    this.used += bytes.length;
  }
  private drain(): void {
    if (this.used === 0) return;
    // subarray is safe: inner sinks must consume/copy before returning.
    this.inner.write(this.buf.subarray(0, this.used));
    this.used = 0;
  }
  flush(): void {
    this.drain();
    this.inner.flush?.();
  }
}
```

## `engine/src/source.ts`

```ts
/**
 * BookPcmSource: the whole book as one synchronous stream of PCM at the
 * output format. Shared by both encoders (WebCodecs awaits between pulls; the
 * ffmpeg fallback pulls from inside its device read callback).
 *
 * Per file: decode from the first MPEG frame (inspect's `audioOffset`, which
 * skips ID3v2; mpg123's feed mode yields 0 samples behind a 20 MB tag),
 * downmix/upmix to the book layout, resample to the book rate, and count the
 * OUTPUT samples, which become the exact chapter starts.
 *
 * Downmix rule (see defaults.ts): a mono book only happens when every source
 * is mono or dual-mono, so stereo sources become (L+R)/2; a stereo book
 * duplicates mono sources into both channels.
 */
import { chunkBytesFor, type SyncFile, type SyncMp3Decoder } from './decode.ts';
import { Resampler } from './resample.ts';
import { checkDecoded, type FileRejection, type FileWarning, type InspectResult } from './inspect.ts';

/** Max MPEG audio frame size (Layer III, 320 kbps at 8 kHz, padded): completes a cut last frame. */
const ZERO_TAIL = new Uint8Array(2881);

export interface SourceFileInput {
  /** Index in the caller's original file list (reported back in rejected/warnings). */
  fileIndex: number;
  file: SyncFile;
  inspect: Pick<InspectResult, 'mpeg' | 'expectedDurationSeconds' | 'code' | 'detail' | 'durationEstimate' | 'audioOffset' | 'audioEnd'>;
}

export interface FileDecodeStats {
  fileIndex: number;
  name: string;
  /** Output samples (book rate) this file contributed. 0 = rejected as BAD_FILE. */
  outputSamples: number;
  sourceSampleRate: number;
  decodedSourceSamples: number;
  decoderErrors: number;
}

export class BookPcmSource {
  readonly stats: FileDecodeStats[] = [];
  readonly rejected: FileRejection[] = [];
  readonly warnings: FileWarning[] = [];
  /** Output samples emitted so far. */
  outputSamples = 0;
  /** Index into `inputs` of the file being decoded (inputs.length when done). */
  current = -1;

  private pos = 0;
  private end = 0;
  private chunk = 0;
  private resampler: Resampler | null = null;
  private srcRate = 0;
  private srcMono = false;
  private st: FileDecodeStats | null = null;
  private lastErrorNearEnd = false;
  private padded = false;

  constructor(
    private readonly inputs: readonly SourceFileInput[],
    private readonly out: { sampleRate: number; channels: 1 | 2 },
    private readonly decoder: SyncMp3Decoder,
    private readonly hooks: { onFileStart?(inputIdx: number): void; onFileEnd?(s: FileDecodeStats): void } = {},
  ) {}

  /** Next block of planes at the output format (non-empty), or null at the end of the book. */
  next(): Float32Array[] | null {
    for (;;) {
      if (!this.st) {
        if (this.current + 1 >= this.inputs.length) {
          this.current = this.inputs.length;
          return null;
        }
        this.startFile(++this.current);
      }
      const planes = this.pull();
      if (planes && planes.length && planes[0].length) {
        this.st!.outputSamples += planes[0].length;
        this.outputSamples += planes[0].length;
        return planes;
      }
      if (!planes) this.endFile();
    }
  }

  /** Seconds of output emitted, for progress. */
  get outputSeconds(): number {
    return this.outputSamples / this.out.sampleRate;
  }

  private startFile(i: number): void {
    const { file, inspect, fileIndex } = this.inputs[i];
    this.decoder.resetSync();
    // Decode only the audio region: skipping ID3v2 matters (mpg123 feed mode yields
    // nothing behind a 20 MB tag) and dropping trailers avoids spurious errors.
    this.pos = Math.min(inspect.audioOffset ?? 0, file.size);
    this.end = Math.max(this.pos, Math.min(inspect.audioEnd ?? file.size, file.size));
    this.chunk = chunkBytesFor(inspect.mpeg?.averageBitrateKbps ?? inspect.mpeg?.bitrateKbps);
    this.srcRate = 0;
    this.srcMono = inspect.mpeg?.channels === 1;
    this.resampler = null;
    this.lastErrorNearEnd = false;
    this.padded = false;
    this.st = { fileIndex, name: file.name, outputSamples: 0, sourceSampleRate: 0, decodedSourceSamples: 0, decoderErrors: 0 };
    this.hooks.onFileStart?.(i);
  }

  /** One read+decode step. Returns planes (possibly empty) or null when the file is exhausted. */
  private pull(): Float32Array[] | null {
    const st = this.st!;
    if (this.pos >= this.end) {
      if (!this.padded) {
        // A file cut mid-frame: feed zeros so mpg123 decodes the partial last
        // frame like ffmpeg does (keeps chapter starts identical to ffmpeg's
        // durations). Complete files decode nothing extra (tested).
        this.padded = true;
        const d = this.decoder.decode(ZERO_TAIL);
        if (d.samples && this.srcRate) {
          st.decodedSourceSamples += d.samples;
          const planes = this.layout(d.left.subarray(0, d.samples), d.right.subarray(0, d.samples));
          return this.resampler ? this.resampler.process(planes) : planes;
        }
      }
      if (this.resampler) {
        const tail = this.resampler.flush();
        this.resampler = null;
        if (tail[0].length) return tail;
      }
      return null;
    }
    const next = Math.min(this.end, this.pos + this.chunk);
    let bytes: Uint8Array;
    try {
      bytes = this.inputs[this.current].file.readSync(this.pos, next);
    } catch {
      // Unreadable mid-way (file moved/changed): stop this file here.
      st.decoderErrors++;
      this.lastErrorNearEnd = true;
      this.pos = this.end;
      return [];
    }
    if (bytes.length === 0) {
      this.pos = this.end;
      return [];
    }
    this.pos += bytes.length;
    const d = this.decoder.decode(bytes);
    st.decoderErrors += d.errors;
    if (d.errors && this.pos >= this.end) this.lastErrorNearEnd = true;
    if (!d.samples) return [];
    if (!this.srcRate) {
      this.srcRate = d.sampleRate;
      st.sourceSampleRate = d.sampleRate;
      if (d.sampleRate !== this.out.sampleRate) this.resampler = new Resampler(d.sampleRate, this.out.sampleRate, this.out.channels);
    }
    st.decodedSourceSamples += d.samples;
    const planes = this.layout(d.left.subarray(0, d.samples), d.right.subarray(0, d.samples));
    return this.resampler ? this.resampler.process(planes) : planes;
  }

  private layout(l: Float32Array, r: Float32Array): Float32Array[] {
    if (this.out.channels === 2) return this.srcMono ? [l, l.slice()] : [l, r];
    if (this.srcMono) return [l];
    const m = new Float32Array(l.length);
    for (let i = 0; i < l.length; i++) m[i] = 0.5 * (l[i] + r[i]);
    return [m];
  }

  private endFile(): void {
    const st = this.st!;
    const inp = this.inputs[this.current];
    this.st = null;
    this.stats.push(st);
    if (st.outputSamples === 0) {
      this.rejected.push({
        fileIndex: st.fileIndex, name: st.name, code: 'BAD_FILE',
        detail: st.decoderErrors ? `no audio could be decoded (${st.decoderErrors} decoder errors)` : 'no audio could be decoded',
      });
    } else {
      const secs = st.decodedSourceSamples / (st.sourceSampleRate || this.out.sampleRate);
      for (const w of checkDecoded(inp.inspect, secs, { decoderErrors: st.decoderErrors, errorNearEnd: this.lastErrorNearEnd }))
        this.warnings.push({ fileIndex: st.fileIndex, name: st.name, ...w });
    }
    this.hooks.onFileEnd?.(st);
  }
}
```

## `engine/src/vite.ts`

```ts
/**
 * Vite glue: a pipeline with the worker and the ffmpeg core URLs wired up.
 *
 *   import { createVitePipeline } from '@bindery/engine/vite';
 *   const bindery = createVitePipeline();
 *
 * Needs `worker: { format: 'es' }` in vite.config (see README).
 */
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import { createPipeline, type Pipeline } from './pipeline.ts';

export function createVitePipeline(overrides: { coreURL?: string; wasmURL?: string } = {}): Pipeline {
  return createPipeline({
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'bindery' }),
    ffmpeg: { coreURL: overrides.coreURL ?? new URL(coreURL, location.href).href, wasmURL: overrides.wasmURL ?? new URL(wasmURL, location.href).href },
  });
}
```

## `engine/src/worker.ts`

```ts
/**
 * Dedicated module worker: create it with
 *   new Worker(new URL('@bindery/engine/worker', import.meta.url), { type: 'module' })
 * (src/vite.ts does this). All heavy work happens here: inspection,
 * decoding (mpg123), resampling, AAC encoding, writing to OPFS.
 */
import { buildBook } from './build.ts';
import { fileReaderSyncFile, SyncMp3Decoder } from './decode.ts';
import { FfmpegBookEncoder, loadFfmpegCore } from './encode-ffmpeg.ts';
import { WebCodecsBookEncoder, webCodecsSupported } from './encode-webcodecs.ts';
import { BinderyError, toBinderyError } from './errors.ts';
import { inspectFiles } from './inspect.ts';
import { prepareCover } from './ingest.ts';
import { availableBytes, cleanupOrphans, payloadName, tmpDir } from './opfs.ts';
import { BufferedSink, OpfsSink, type SyncAccessHandleLike } from './sink.ts';
import type { BookEncoder } from './encoder.ts';
import type { BuildRequest, Capabilities, FromWorker, ToWorker } from './protocol.ts';
import type { CoverArt } from './mp4writer.ts';

const post = (m: FromWorker, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(m, transfer);

async function capabilities(codec = 'mp4a.40.2'): Promise<Capabilities> {
  const g = globalThis as unknown as Record<string, unknown>;
  const webCodecs = typeof g.AudioEncoder === 'function';
  const fastPath = webCodecs && (await webCodecsSupported({ sampleRate: 44100, channels: 1, bitrate: 64000 }, codec));
  const opus = webCodecs && (await webCodecsSupported({ sampleRate: 48000, channels: 1, bitrate: 64000 }, 'opus'));
  let aacDecode = false;
  try {
    aacDecode = typeof g.AudioDecoder === 'function' && !!(await AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 1 })).supported;
  } catch { /* no */ }
  let opfs = false;
  try {
    const d = await tmpDir();
    const fh = await d.getFileHandle('.probe', { create: true });
    const h = await (fh as FileSystemFileHandle & { createSyncAccessHandle(): Promise<{ close(): void }> }).createSyncAccessHandle();
    h.close();
    await d.removeEntry('.probe');
    opfs = true;
  } catch { /* no */ }
  const fallback = typeof WebAssembly === 'object' && typeof g.FileReaderSync === 'function';
  return { fastPath, fallback, opfs, detail: { webCodecs, opus, aacDecode, locks: !!(navigator as Navigator & { locks?: unknown }).locks, userAgent: navigator.userAgent } };
}

async function coverArt(c: BuildRequest['cover']): Promise<CoverArt | undefined> {
  if (!c) return undefined;
  const bytes = c instanceof Uint8Array ? c : new Uint8Array(await c.arrayBuffer());
  try {
    return await prepareCover(bytes);
  } catch (e) {
    throw new BinderyError({ code: 'BAD_INPUT', message: 'The cover image could not be read', detail: String((e as Error)?.message ?? e) });
  }
}

async function build(req: BuildRequest): Promise<void> {
  await cleanupOrphans(req.runId).catch(() => []);
  if (typeof (globalThis as unknown as { FileReaderSync?: unknown }).FileReaderSync !== 'function')
    throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'FileReaderSync is unavailable' });

  const inspections = req.inspections ?? (await inspectFiles(req.files));
  const files = req.files.map(fileReaderSyncFile);
  const cover = await coverArt(req.cover);
  const metadata = { ...req.metadata, ...(cover ? { cover } : {}) };

  let handle: (SyncAccessHandleLike & { close(): void }) | null = null;
  try {
    const dir = await tmpDir();
    const fh = await dir.getFileHandle(payloadName(req.runId), { create: true });
    try {
      handle = await (fh as FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncAccessHandleLike & { close(): void }> }).createSyncAccessHandle();
    } catch (e) {
      throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'OPFS sync access handles are unavailable', detail: String((e as Error)?.message ?? e) });
    }
    const sink = new BufferedSink(new OpfsSink(handle), 1 << 20);
    const decoder = await SyncMp3Decoder.create();

    const result = await buildBook({
      files, inspections, plan: req.plan, metadata, decoder, sink,
      onProgress: (progress) => post({ type: 'progress', progress }),
      onRejected: (rejected) => post({ type: 'rejected', rejected }),
      checkSpace: async (bytes) => {
        const free = await availableBytes();
        if (free !== null && free < bytes)
          throw new BinderyError({ code: 'NO_SPACE', message: 'Not enough storage space', detail: `need ${bytes} bytes, ${free} available` });
      },
      createEncoder: async (cfg): Promise<BookEncoder> => {
        const wantFast = req.encoder !== 'ffmpeg';
        if (wantFast && (await webCodecsSupported(cfg, req.codec))) return WebCodecsBookEncoder.create(cfg, req.codec ? { codec: req.codec } : {});
        if (req.encoder === 'webcodecs') throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'WebCodecs AAC encoding is not supported here' });
        if (!req.ffmpeg) throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'No ffmpeg core URLs were given for the fallback encoder' });
        const core = await loadFfmpegCore(req.ffmpeg.coreURL, req.ffmpeg.wasmURL);
        return new FfmpegBookEncoder(core, cfg);
      },
    });
    sink.flush();
    handle.close();
    handle = null;
    decoder.free();
    const { header, ...summary } = result;
    post({ type: 'done', header, summary, payloadName: payloadName(req.runId) }, [header.buffer]);
  } finally {
    try { handle?.close(); } catch { /* ignore */ }
  }
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === 'caps') post({ type: 'caps', caps: await capabilities(m.codec) });
    else if (m.type === 'build') await build(m);
  } catch (e) {
    post({ type: 'error', error: toBinderyError(e).toJSON() });
  }
};
```
