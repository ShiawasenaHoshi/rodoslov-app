import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import type { Signature } from '../../src/core/rodo/sign.ts';

export const HUMAN: Signature = { kind: 'human', name: 'Василиса', id: 'u1', how: 'card' };
export const OTHER: Signature = { kind: 'human', name: 'Пётр', id: 'u2', how: 'card' };
export const AI: Signature = { kind: 'ai', name: 'Проба', how: 'assistant' };

/** A valid baseline JPEG, grey 8×8 blocks of the given brightness; `tail` bytes follow the end marker, as cameras leave them. */
export function jpeg(seed: number, tail = 0): Buffer {
  const blocks = 16;
  const seg = (m: number, ...b: number[]): number[] => [0xff, m, (b.length + 2) >> 8, (b.length + 2) & 255, ...b];
  const size = blocks * 8;
  const head = [0xff, 0xd8, ...seg(0xe0, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0), ...seg(0xdb, 0, ...new Array<number>(64).fill(8)),
    ...seg(0xc0, 8, size >> 8, size & 255, size >> 8, size & 255, 1, 1, 0x11, 0),
    // DC: categories 0..11 with 4-bit codes; AC: only «end of block», one bit
    ...seg(0xc4, 0x00, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11), ...seg(0xc4, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    ...seg(0xda, 1, 1, 0x00, 0, 63, 0)];
  let bits = '';
  let last = 0;
  let x = seed * 7919 + 1;
  for (let i = 0; i < blocks * blocks; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const v = (x >> 8) % 200 - 100;
    const diff = v - last;
    last = v;
    const n = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
    bits += n.toString(2).padStart(4, '0') + (n ? (diff > 0 ? diff : diff + (1 << n) - 1).toString(2).padStart(n, '0') : '') + '0';
  }
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1');
  const body: number[] = [];
  for (let i = 0; i < bits.length; i += 8) { const b = parseInt(bits.slice(i, i + 8), 2); body.push(b); if (b === 0xff) body.push(0); }
  return Buffer.from([...head, ...body, 0xff, 0xd9, ...new Array<number>(tail).fill(0x5a)]);
}
export const pdf = (seed: number): Buffer => Buffer.concat([Buffer.from(`%PDF-1.4 ${seed}\n`), deflateSync(Buffer.alloc(500, seed))]);
export function put(dir: string, name: string, bytes: Buffer): string { const p = join(dir, name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, bytes); return p; }
