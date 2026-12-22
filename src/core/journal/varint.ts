/** SQLite varint: 1–9 bytes, big-endian 7-bit groups with continuation bit; 9th byte carries 8 bits. */
export function readVarint(buf: Uint8Array, pos: number): { value: number; next: number } {
  let value = 0n;
  for (let i = 0; i < 9; i++) {
    const byte = buf[pos + i];
    if (byte === undefined) throw new RangeError('truncated varint');
    if (i === 8) {
      value = (value << 8n) | BigInt(byte);
      return { value: toSafe(value), next: pos + 9 };
    }
    value = (value << 7n) | BigInt(byte & 0x7f);
    if ((byte & 0x80) === 0) return { value: toSafe(value), next: pos + i + 1 };
  }
  throw new RangeError('unreachable');
}

function toSafe(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('varint exceeds safe integer');
  return Number(v);
}

export function writeVarint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`bad varint ${value}`);
  let v = BigInt(value);
  if (v > 0x00ffffffffffffffn) {
    // 9-byte form: 8 groups of 7 bits, then a full byte.
    const out = new Uint8Array(9);
    out[8] = Number(v & 0xffn);
    v >>= 8n;
    for (let i = 7; i >= 0; i--) {
      out[i] = Number(v & 0x7fn) | 0x80;
      v >>= 7n;
    }
    return out;
  }
  const groups: number[] = [];
  do {
    groups.unshift(Number(v & 0x7fn));
    v >>= 7n;
  } while (v > 0n);
  return Uint8Array.from(groups.map((g, i) => (i < groups.length - 1 ? g | 0x80 : g)));
}
