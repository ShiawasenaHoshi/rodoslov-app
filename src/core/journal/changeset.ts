import { readVarint, writeVarint } from './varint.ts';

export type SqlValue =
  | { t: 'undef' }
  | { t: 'null' }
  | { t: 'int'; v: bigint }
  | { t: 'real'; v: number }
  | { t: 'text'; v: string }
  | { t: 'blob'; v: Uint8Array };

export type ChangeOp = 'insert' | 'delete' | 'update';

export interface Change {
  op: ChangeOp;
  indirect: boolean;
  old: SqlValue[] | null;
  new: SqlValue[] | null;
}

export interface TableChanges {
  name: string;
  /** Raw PK flag byte per column: 0 = not a PK column, otherwise the 1-based PK ordinal. */
  pk: number[];
  changes: Change[];
}

export interface Changeset {
  tables: TableChanges[];
}

const OP_CODE: Record<ChangeOp, number> = { insert: 18, delete: 9, update: 23 };
const CODE_OP = new Map<number, ChangeOp>([
  [18, 'insert'],
  [9, 'delete'],
  [23, 'update'],
]);

const utf8 = new TextDecoder('utf-8', { fatal: true });
const utf8enc = new TextEncoder();

function need(buf: Uint8Array, pos: number, n: number, what: string): void {
  if (pos < 0 || pos + n > buf.length) {
    throw new RangeError(`truncated changeset: ${what} at offset ${pos} needs ${n} byte(s), ${buf.length} total`);
  }
}

function readValue(buf: Uint8Array, view: DataView, pos: number): { value: SqlValue; next: number } {
  need(buf, pos, 1, 'value type');
  const type = buf[pos]!;
  switch (type) {
    case 0x00:
      return { value: { t: 'undef' }, next: pos + 1 };
    case 0x05:
      return { value: { t: 'null' }, next: pos + 1 };
    case 0x01:
      need(buf, pos + 1, 8, 'integer value');
      return { value: { t: 'int', v: view.getBigInt64(pos + 1, false) }, next: pos + 9 };
    case 0x02:
      need(buf, pos + 1, 8, 'real value');
      return { value: { t: 'real', v: view.getFloat64(pos + 1, false) }, next: pos + 9 };
    case 0x03:
    case 0x04: {
      const { value: len, next } = readVarint(buf, pos + 1);
      need(buf, next, len, type === 0x03 ? 'text payload' : 'blob payload');
      const bytes = buf.slice(next, next + len);
      return {
        value: type === 0x03 ? { t: 'text', v: utf8.decode(bytes) } : { t: 'blob', v: bytes },
        next: next + len,
      };
    }
    default:
      throw new RangeError(`unknown value type 0x${type.toString(16)} at offset ${pos}`);
  }
}

function readRecord(buf: Uint8Array, view: DataView, pos: number, n: number): { values: SqlValue[]; next: number } {
  const values: SqlValue[] = [];
  let p = pos;
  for (let i = 0; i < n; i++) {
    const r = readValue(buf, view, p);
    values.push(r.value);
    p = r.next;
  }
  return { values, next: p };
}

export function parseChangeset(bytes: Uint8Array): Changeset {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables: TableChanges[] = [];
  let pos = 0;
  let current: TableChanges | null = null;
  while (pos < bytes.length) {
    const b = bytes[pos]!;
    if (b === 0x50) throw new RangeError('patchsets are not supported (expected a changeset)');
    if (b === 0x54) {
      const { value: nCol, next } = readVarint(bytes, pos + 1);
      need(bytes, next, nCol, 'primary-key flags');
      const pk = Array.from(bytes.subarray(next, next + nCol));
      let end = next + nCol;
      while (end < bytes.length && bytes[end] !== 0) end++;
      if (end >= bytes.length) throw new RangeError(`truncated changeset: unterminated table name at offset ${next + nCol}`);
      current = { name: utf8.decode(bytes.slice(next + nCol, end)), pk, changes: [] };
      tables.push(current);
      pos = end + 1;
      continue;
    }
    const op = CODE_OP.get(b);
    if (!op || !current) throw new RangeError(`bad change record (op code 0x${b.toString(16)}) at offset ${pos}`);
    need(bytes, pos + 1, 1, 'indirect flag');
    const indirect = bytes[pos + 1] !== 0;
    let p = pos + 2;
    const n = current.pk.length;
    let oldRec: SqlValue[] | null = null;
    let newRec: SqlValue[] | null = null;
    if (op === 'delete' || op === 'update') {
      const r = readRecord(bytes, view, p, n);
      oldRec = r.values;
      p = r.next;
    }
    if (op === 'insert' || op === 'update') {
      const r = readRecord(bytes, view, p, n);
      newRec = r.values;
      p = r.next;
    }
    current.changes.push({ op, indirect, old: oldRec, new: newRec });
    pos = p;
  }
  return { tables };
}

function writeValue(out: Uint8Array[], v: SqlValue): void {
  switch (v.t) {
    case 'undef':
      out.push(Uint8Array.of(0x00));
      return;
    case 'null':
      out.push(Uint8Array.of(0x05));
      return;
    case 'int': {
      const b = new Uint8Array(9);
      b[0] = 0x01;
      new DataView(b.buffer).setBigInt64(1, v.v, false);
      out.push(b);
      return;
    }
    case 'real': {
      const b = new Uint8Array(9);
      b[0] = 0x02;
      new DataView(b.buffer).setFloat64(1, v.v, false);
      out.push(b);
      return;
    }
    case 'text': {
      const b = utf8enc.encode(v.v);
      out.push(Uint8Array.of(0x03), writeVarint(b.length), b);
      return;
    }
    case 'blob':
      out.push(Uint8Array.of(0x04), writeVarint(v.v.length), v.v);
      return;
  }
}

export function serializeChangeset(cs: Changeset): Uint8Array {
  const out: Uint8Array[] = [];
  for (const t of cs.tables) {
    out.push(Uint8Array.of(0x54), writeVarint(t.pk.length), Uint8Array.from(t.pk), utf8enc.encode(t.name), Uint8Array.of(0));
    for (const ch of t.changes) {
      out.push(Uint8Array.of(OP_CODE[ch.op], ch.indirect ? 1 : 0));
      if (ch.old) for (const v of ch.old) writeValue(out, v);
      if (ch.new) for (const v of ch.new) writeValue(out, v);
    }
  }
  let total = 0;
  for (const c of out) total += c.length;
  const result = new Uint8Array(total);
  let off = 0;
  for (const c of out) {
    result.set(c, off);
    off += c.length;
  }
  return result;
}

/** Same semantics as sqlite3changeset_invert. */
export function invertChangeset(cs: Changeset): Changeset {
  return {
    tables: cs.tables.map((t) => ({
      name: t.name,
      pk: [...t.pk],
      changes: t.changes.map((ch): Change => {
        if (ch.op === 'insert') return { op: 'delete', indirect: ch.indirect, old: ch.new, new: null };
        if (ch.op === 'delete') return { op: 'insert', indirect: ch.indirect, old: null, new: ch.old };
        const oldRec = ch.old!;
        const newRec = ch.new!;
        return {
          op: 'update',
          indirect: ch.indirect,
          old: oldRec.map((o, i) => (t.pk[i] ? o : newRec[i]!.t === 'undef' ? o : newRec[i]!)),
          new: oldRec.map((o, i): SqlValue => (t.pk[i] ? { t: 'undef' } : newRec[i]!.t === 'undef' ? { t: 'undef' } : o)),
        };
      }),
    })),
  };
}

export function isEmptyChangeset(cs: Changeset): boolean {
  return cs.tables.every((t) => t.changes.length === 0);
}
