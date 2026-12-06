interface StitchOffline {
  workerUrl: string;
  coreBytes: Uint8Array;
  wasmBytes: Uint8Array;
}

function offlineBundle(): StitchOffline | undefined {
  const g = globalThis as typeof globalThis & { __STITCH_OFFLINE__?: StitchOffline };
  return g.__STITCH_OFFLINE__;
}

/** True inside the single-file download, where the page may not have OPFS. */
export function isOfflineBundle(): boolean {
  return !!offlineBundle();
}

function createOfflineWorker(offline: StitchOffline): Worker {
  // Classic worker. file:// cannot start a module worker, and a worker cannot
  // fetch blob: URLs created on the page, so the bytes travel with the message
  // and the worker turns them into its own blob URLs.
  const worker = new Worker(offline.workerUrl, { name: "bindery" });
  const core = offline.coreBytes.slice();
  const wasm = offline.wasmBytes.slice();
  worker.postMessage({ type: "stitch-assets", core, wasm }, [core.buffer, wasm.buffer]);
  return worker;
}

let pending: ReturnType<typeof createEngine> | null = null;

function createEngine() {
  const created = (async () => {
    const api = await import("@bindery/engine");
    const offline = offlineBundle();
    const pipeline = offline
      ? api.createPipeline({
          createWorker: () => createOfflineWorker(offline),
          ffmpeg: { coreURL: "blob:stitch-offline/core", wasmURL: "blob:stitch-offline/wasm" },
        })
      : (await import("@bindery/engine/vite")).createVitePipeline();
    return {
      pipeline,
      inspectFiles: api.inspectFiles,
      suggestBook: api.suggestBook,
      outputFilename: api.outputFilename,
      readImageInfo: api.readImageInfo,
      cleanupOrphans: api.cleanupOrphans,
    };
  })();
  created.catch(() => {
    if (pending === created) pending = null;
  });
  return created;
}

/** One pipeline for the page. Heavy work stays inside the engine. */
export function loadEngine() {
  return (pending ??= createEngine());
}

const orphansGate = { started: false };

/**
 * Sweep leftover payloads once. No run id, so a live book's lock is what protects it.
 * A failure is ignored. A second call does nothing.
 */
export async function cleanupOnce(
  load: () => Promise<{ cleanupOrphans: (exceptRunId?: string) => Promise<string[]> }>,
  gate: { started: boolean } = orphansGate,
): Promise<void> {
  if (gate.started) return;
  gate.started = true;
  try {
    const api = await load();
    await api.cleanupOrphans();
  } catch {
    /* a failed sweep must not block the page */
  }
}

export function binderyError(err: unknown): { code: string; message: string; detail?: string; fileIndex?: number; fileName?: string } | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { name?: string; code?: unknown; message?: unknown; detail?: unknown; fileIndex?: unknown; fileName?: unknown };
  if (e.name !== "BinderyError" || typeof e.code !== "string") return null;
  return {
    code: e.code,
    message: typeof e.message === "string" ? e.message : e.code,
    detail: typeof e.detail === "string" ? e.detail : undefined,
    fileIndex: typeof e.fileIndex === "number" ? e.fileIndex : undefined,
    fileName: typeof e.fileName === "string" ? e.fileName : undefined,
  };
}
