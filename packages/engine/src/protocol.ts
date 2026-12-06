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

export type ToWorker = { type: 'caps'; codec?: string } | { type: 'cancel' } | BuildRequest;

export type BuildSummary = Omit<BuildResult, 'header'>;

export type FromWorker =
  | { type: 'caps'; caps: Capabilities }
  | { type: 'progress'; progress: BookProgress }
  | { type: 'rejected'; rejected: FileRejection[] }
  | { type: 'done'; header: Uint8Array; summary: BuildSummary; payloadName: string; payload?: Uint8Array }
  | { type: 'error'; error: BinderyErrorInfo };
