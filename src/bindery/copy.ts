export type RowProblem = "empty" | "not-audio" | "bad-file" | "truncated";

const REJECT = new Set(["EMPTY_FILE", "NOT_AUDIO", "BAD_FILE"]);

export function isRejectCode(code: string | undefined): boolean {
  return !!code && REJECT.has(code);
}

/** Row state for an engine file code. Unknown codes stay friendly and never surface the raw code. */
export function problemFromCode(code: string | undefined, rejected: boolean): RowProblem | undefined {
  if (!code && !rejected) return undefined;
  if (code === "TRUNCATED" && !rejected) return "truncated";
  if (code === "SKIPPED_FRAMES" && !rejected) return undefined;
  if (code === "EMPTY_FILE") return "empty";
  if (code === "NOT_AUDIO") return "not-audio";
  if (code === "BAD_FILE") return "bad-file";
  return "bad-file";
}

export function bookErrorMessage(code: string, extra?: { size?: string; chapter?: string }): string {
  switch (code) {
    case "NO_SPACE":
      return `Not enough free space. Free up about ${extra?.size ?? "some space"} and try again.`;
    case "BAD_FILE":
    case "NO_VALID_FILES":
      return `${extra?.chapter ?? "A chapter"} couldn't be read. Remove it and try again.`;
    case "CANCELLED":
      return "";
    default:
      return "Couldn't make the audiobook. Try again.";
  }
}

/** `code: message`, plus the first line of detail. Stack frames stay out of the UI. */
export function makeErrorDetail(code: string, message: string, detail?: string): string {
  const first = detail
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !/^at\s/.test(line));
  return first ? `${code}: ${message}\n${first}` : `${code}: ${message}`;
}

/** Shown on the file's own row. Excluded files use this as the row text. */
export function rowProblemText(problem: RowProblem): string {
  switch (problem) {
    case "empty":
      return "This file is empty. Remove it.";
    case "not-audio":
      return "This isn't an MP3. Remove it.";
    case "bad-file":
      return "Couldn't read this file. Remove it.";
    case "truncated":
      return "This file is cut off. Check that it plays through.";
  }
}

export function truncatedNote(count: number): string | undefined {
  if (count <= 0) return undefined;
  if (count === 1) return "1 file is cut off.";
  return `${count} files are cut off.`;
}

export type BrowserKind = "chrome" | "safari" | "other";

/** Chrome and Safari only. Edge, Opera, Firefox and Android browsers are "other". */
export function browserKind(ua: string): BrowserKind {
  const s = ua || "";
  if (/Edg\/|OPR\/|Opera/.test(s)) return "other";
  if (/Chrome\/|CriOS\//.test(s)) return "chrome";
  if (/Safari\//.test(s) && !/Chrome\/|CriOS\/|Android|Edg\/|OPR\/|Opera/.test(s)) return "safari";
  return "other";
}

/** Shown only when the fast path is missing and the book is longer than 30 minutes. Chrome and Safari don't name other browsers. */
export function slowNote(fastPath: boolean | null, kind: BrowserKind, seconds: number): string | undefined {
  if (fastPath !== false) return undefined;
  if (!(seconds > 30 * 60)) return undefined;
  if (kind === "chrome" || kind === "safari") return "This may take a while on this computer.";
  return "This may take a while in this browser. Chrome or Safari is faster.";
}
