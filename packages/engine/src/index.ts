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
export * from './chapters.ts';
export * from './encode-webcodecs.ts';
export * from './opfs.ts';
export * from './pipeline.ts';
export type { BuildSummary, FromWorker, ToWorker, BuildRequest } from './protocol.ts';
export * from './plan.ts';
export * from './silence.ts';
