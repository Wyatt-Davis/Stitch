export const WAIT_NOTE = "Wait for this book to finish, or cancel it, before adding files.";
export const NEW_BOOK_ASK = "Start a new book? This one hasn't been downloaded.";

export type IntakePhase = "empty" | "ready" | "making" | "done";

export interface AudioIdentity {
  name: string;
  path: string;
  size: number;
  lastModified: number;
}

/** A folder-relative path. A bare filename is matched by name and size only. */
export function hasRelativePath(path: string, name: string): boolean {
  return !!path && path !== name && path.includes("/");
}

export function sameIncomingAudio(a: AudioIdentity, b: AudioIdentity): boolean {
  if (hasRelativePath(a.path, a.name) || hasRelativePath(b.path, b.name)) {
    return a.path === b.path && a.size === b.size && a.lastModified === b.lastModified;
  }
  return a.name === b.name && a.size === b.size;
}

export function skippedFilesNote(count: number): string {
  return `Skipped ${count} files already in the list.`;
}

/** Drop audio that is already listed. Later copies in the same batch are kept. */
export function skipAlreadyListed<T extends AudioIdentity>(incoming: readonly T[], listed: readonly AudioIdentity[]): { next: T[]; skipped: number } {
  const next: T[] = [];
  let skipped = 0;
  for (const item of incoming) {
    if (listed.some((have) => sameIncomingAudio(have, item))) skipped += 1;
    else next.push(item);
  }
  return { next, skipped };
}

/**
 * What a drop or pick should do. `stop` means the user declined a new book.
 * `replace` means Start over, then load the files.
 */
export function intakeAction(
  phase: IntakePhase,
  book: { downloaded: boolean; saved: boolean },
  confirm: (message: string) => boolean,
): "wait" | "stop" | "replace" | "add" {
  if (phase === "making") return "wait";
  if (phase === "done") {
    if (!book.downloaded && !book.saved && !confirm(NEW_BOOK_ASK)) return "stop";
    return "replace";
  }
  return phase === "empty" ? "replace" : "add";
}
