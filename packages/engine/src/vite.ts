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
