import { existsSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Done, Job } from './jxl-worker.ts';

type Ask = { kind: 'pack'; from: string; to: string; effort: number } | { kind: 'unpack'; bytes: Uint8Array };

const HERE = import.meta.dirname;
let mod: WebAssembly.Module | null = null;
function startWorker(): Worker {
  // in the built app the assets lie beside main/, in the sources three folders up
  const built = join(HERE, 'jxl-worker.cjs');
  const app = existsSync(built);
  mod ??= new WebAssembly.Module(readFileSync(app ? join(HERE, '../assets/jxl.wasm') : join(HERE, '../../../assets/jxl.wasm')));
  // inside the app's archive a worker cannot be started by path
  const w = app ? new Worker(readFileSync(built, 'utf8'), { eval: true, workerData: { mod } }) : new Worker(new URL('./jxl-worker.ts', import.meta.url), { workerData: { mod } });
  w.unref();
  return w;
}

interface Waiting { ask: Ask; ok(d: Done): void; fail(e: Error): void }
interface Hand { worker: Worker; now: Waiting | null }
const hands: Hand[] = [];
const line: Waiting[] = [];
const MOST = Math.max(1, Math.min(4, availableParallelism() - 2));
let last = 0;
let rest: NodeJS.Timeout | undefined;

function next(): void {
  while (line.length > 0) {
    let h = hands.find((x) => x.now === null);
    if (!h) { if (hands.length >= MOST) return; h = hire(); }
    h.now = line.shift()!;
    h.worker.ref();
    h.worker.postMessage({ id: ++last, ...h.now.ask } as Job);
  }
  clearTimeout(rest);
  // a worker that has packed large scans holds much memory
  if (hands.every((h) => h.now === null)) rest = setTimeout(() => { for (const h of hands.splice(0)) void h.worker.terminate(); }, 5000).unref();
}
function hire(): Hand {
  const h: Hand = { worker: startWorker(), now: null };
  const free = (): Waiting | null => { const w = h.now; h.now = null; h.worker.unref(); return w; };
  h.worker.on('message', (d: Done) => { const w = free(); if (d.error !== undefined) w?.fail(new Error(d.error)); else w?.ok(d); next(); });
  h.worker.on('error', (e) => { const i = hands.indexOf(h); if (i >= 0) hands.splice(i, 1); free()?.fail(e as Error); next(); });
  hands.push(h);
  return h;
}
const ask = (a: Ask): Promise<Done> => new Promise((ok, fail) => { line.push({ ask: a, ok, fail }); next(); });

/** Writes `to` and returns true when the JPEG packs without loss. */
export const packJpeg = async (from: string, to: string, effort: number): Promise<boolean> => ((await ask({ kind: 'pack', from, to, effort })).size ?? 0) > 0;
export const unpackJpeg = async (bytes: Uint8Array): Promise<Uint8Array | null> => (await ask({ kind: 'unpack', bytes })).bytes ?? null;
