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

export function cancelName(runId: string): string {
  return `${runId}.cancel`;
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

/** Names of payload files a Recent books row still points at. An in-memory copy has no name. */
async function referencedPayloadNames(): Promise<Set<string>> {
  const keep = new Set<string>();
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!idb?.databases) return keep;
  let exists = false;
  try {
    exists = (await idb.databases()).some((db) => db.name === 'stitch-recent');
  } catch {
    return keep;
  }
  if (!exists) return keep;
  try {
    const records = await new Promise<unknown[]>((resolve, reject) => {
      const open = idb.open('stitch-recent');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('books')) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction('books', 'readonly');
        const req = tx.objectStore('books').getAll();
        req.onsuccess = () => {
          db.close();
          resolve((req.result as unknown[]) ?? []);
        };
        req.onerror = () => {
          db.close();
          reject(req.error);
        };
      };
    });
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      const blob = (record as { blob?: Blob }).blob;
      const name = blob && 'name' in blob ? String((blob as File).name) : '';
      if (name.endsWith('.payload')) keep.add(name);
    }
  } catch {
    /* a failed read must not keep every temp file */
  }
  return keep;
}

function isTempName(name: string): boolean {
  return name.endsWith('.payload') || name.endsWith('.cancel');
}

function runIdOf(name: string): string {
  return name.slice(0, name.lastIndexOf('.'));
}

/** Delete payloads no live page owns and no Recent books record references. Retries while a reload releases a sync handle. */
export async function cleanupOrphans(exceptRunId?: string): Promise<string[]> {
  const keep = await referencedPayloadNames();
  const deadline = Date.now() + (exceptRunId ? 0 : 2200);
  const removed: string[] = [];
  for (;;) {
    removed.push(...(await sweepOrphans(exceptRunId, keep)));
    if (Date.now() >= deadline) return removed;
    if ((await leftoverTemps(exceptRunId, keep)).length === 0) return removed;
    await new Promise((r) => setTimeout(r, 80));
  }
}

async function shouldDrop(name: string, handle: FileSystemHandle, exceptRunId: string | undefined, keep: Set<string>, held: Set<string> | null): Promise<boolean> {
  if (handle.kind !== 'file' || !isTempName(name)) return false;
  const id = runIdOf(name);
  if (id === exceptRunId) return false;
  if (name.endsWith('.payload') && keep.has(name)) return false;
  if (held?.has(LOCK_PREFIX + id)) return false;
  if (!held && name.endsWith('.payload')) {
    const file = await (handle as FileSystemFileHandle).getFile().catch(() => null);
    if (file && Date.now() - file.lastModified <= ORPHAN_AGE_MS) return false;
  }
  return true;
}

async function leftoverTemps(exceptRunId: string | undefined, keep: Set<string>): Promise<string[]> {
  const dir = (await tmpDir()) as Dir;
  const held = await heldLockNames();
  const left: string[] = [];
  if (!dir.entries) return left;
  for await (const [name, handle] of dir.entries()) {
    if (await shouldDrop(name, handle, exceptRunId, keep, held)) left.push(name);
  }
  return left;
}

async function sweepOrphans(exceptRunId: string | undefined, keep: Set<string>): Promise<string[]> {
  const dir = (await tmpDir()) as Dir;
  const held = await heldLockNames();
  const removed: string[] = [];
  if (!dir.entries) return removed;
  for await (const [name, handle] of dir.entries()) {
    if (!(await shouldDrop(name, handle, exceptRunId, keep, held))) continue;
    try {
      await dir.removeEntry(name);
      removed.push(name);
    } catch {
      /* still open somewhere: the caller retries */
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
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await tmpDir();
  } catch {
    return false;
  }
  const names = [payloadName(runId), cancelName(runId)];
  const gone = new Set<string>();
  const t0 = Date.now();
  for (let delay = 50; ; delay = Math.min(1000, delay * 2)) {
    for (const name of names) {
      if (gone.has(name)) continue;
      try {
        await dir.removeEntry(name);
        gone.add(name);
      } catch (e) {
        if ((e as DOMException)?.name === 'NotFoundError') gone.add(name);
      }
    }
    if (gone.size === names.length) return true;
    if (Date.now() - t0 > maxMs) return false;
    await new Promise((r) => setTimeout(r, delay));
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
