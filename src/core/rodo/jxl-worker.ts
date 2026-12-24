import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { makeJxl } from './jxl.ts';

export type Job = { id: number; kind: 'pack'; from: string; to: string; effort: number } | { id: number; kind: 'unpack'; bytes: Uint8Array };
export type Done = { id: number; bytes?: Uint8Array | null; size?: number; error?: string };

const jxl = makeJxl((workerData as { mod: WebAssembly.Module }).mod);
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
async function run(j: Job): Promise<Done> {
  if (j.kind === 'unpack') return { id: j.id, bytes: jxl.unpack(j.bytes) };
  const jpeg = await readFile(j.from);
  const small = jxl.pack(jpeg, j.effort);
  // packed only when it is smaller and is known to come back as it was
  const back = small && small.length < jpeg.length ? jxl.unpack(small) : null;
  if (!small || !back || sha(back) !== sha(jpeg)) return { id: j.id, size: 0 };
  await writeFile(j.to, small);
  return { id: j.id, size: small.length };
}
parentPort!.on('message', (j: Job) => { void run(j).catch((e: Error): Done => ({ id: j.id, error: e.message })).then((d) => parentPort!.postMessage(d)); });
