# Bindery: build brief (read first)

Build **Bindery**, a minimal, extremely polished single-page web app that combines a book's chapter MP3s into one chaptered **M4B audiobook**, entirely in the browser. Files never leave the device. No backend, no accounts, no analytics.

## Attached files
1. `design-spec-v2.md`: the exact UI: layout, type, color tokens (light and dark), every state, copy, motion, accessibility, smart defaults, and the acceptance screen. Follow it precisely. It is the source of truth for anything visual or user-facing.
2. `ARCHITECTURE.md`: the processing pipeline and decisions.
3. `engine-src.md`: **verified** TypeScript engine (M4B muxer with QuickTime + Nero chapters, iTunes audiobook tags, cover; ID3 parser; ingest rules for order, names, chapter titles, narrator and cover; output-format defaults; OPFS sinks). Recreate these files verbatim under `engine/src/` and use them. Do NOT rewrite the muxer or rules; they pass 68 tests and match ffmpeg's output byte for byte.

## What you need to build around the engine
- Vite + TypeScript static app (no framework required; keep it small and clean, repo-ready, with a README).
- A dedicated **Web Worker** pipeline: MP3 decode in ~1 MB slices (a small WASM MP3 decoder, counting decoded samples for exact chapter starts) → **WebCodecs AudioEncoder** (AAC-LC) → `M4BWriter.addFrame` into an `OpfsSink` (OPFS sync access handle) → `finalize` → download as `new Blob([header, opfsFile])`. Memory must stay flat for a 20-hour book.
- Fallback for browsers without WebCodecs AAC (Firefox): lazily loaded single-thread ffmpeg.wasm producing ADTS, parsed with the engine's `aac.ts`. No COOP/COEP headers required.
- Output format comes from `defaults.ts`: mono or dual-mono → 64 kbps mono; real stereo → 128 kbps; never above source; one sample rate per book (most common source rate), never upsampled.
- Progress from the worker (decoded seconds / total, current part, ETA after ~10 s), instant Cancel that deletes temp OPFS files, free-space check via `navigator.storage.estimate()` before starting, warn-before-unload while making, clean up stale temp files on load.
- Error codes from the engine map to the copy table in the design spec. Never show technical words on screen.
- Tags read instantly on drop (first few KB of each file) to prefill title, author, narrator, chapter names, order and cover.

## Acceptance test
Dropping The Buried Giant (17 MP3s with hashed filenames, tagged track 01/17–17/17, 64 kbps mono, plus its cover JPG) must show exactly the acceptance screen in design-spec section 10 and produce "The Buried Giant - Kazuo Ishiguro.m4b": 17 chapters Part 1–Part 17 in track order, total 11:48:40 (±1 s), 64 kbps mono AAC, the 500×500 cover, author Kazuo Ishiguro, narrator David Horovitch, plays in Apple Books and VLC with chapters.

## Quality bar
Desktop-first (Chrome, Safari, Edge, Firefox); iPhone should load and handle small books. Works down to 320 px. Pixel-perfect to the spec, smooth motion, polished light and dark modes, zero console errors. Ship a working, tested build.
