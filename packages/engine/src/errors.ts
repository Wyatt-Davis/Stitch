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
