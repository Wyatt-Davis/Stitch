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
