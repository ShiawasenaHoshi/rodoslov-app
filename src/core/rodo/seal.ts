import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readFacts } from './facts.ts';
import type { FactChange, Facts } from './facts.ts';
import { allChanges, headsOf, newId } from './sign.ts';
import type { ChangeRow, Signature } from './sign.ts';

/**
 * Hashes of all facts and signatures as Rodoslov last saved them. What differs on opening was changed by something else.
 * One line per object: `<guid> <slot>=<hash> …`; signatures: `# <id>=<hash> …`. Finds mistakes, not forgers.
 */
const short = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
const rowHash = (r: ChangeRow): string => short(JSON.stringify([r.guid, r.slot, r.parent, r.parent2, r.kind, r.name, r.author, r.at, r.how, r.old, r.new, r.note]));

export function makeSeal(db: DatabaseSync): string {
  const facts = readFacts(db);
  const lines = [...facts].map(([guid, slots]) => `${guid} ${[...slots].map(([s, v]) => `${s}=${short(v)}`).join(' ')}`).sort();
  const signed = allChanges(db).map((r) => `# ${r.id}=${rowHash(r)}`).sort();
  return `${[...lines, ...signed].join('\n')}\n`;
}
interface Seal { facts: Map<string, Map<string, string>>; signed: Map<string, string> }
export function parseSeal(text: string): Seal {
  const facts: Seal['facts'] = new Map();
  const signed: Seal['signed'] = new Map();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const [head = '', ...rest] = line.split(' ');
    const pairs = rest.map((p): [string, string] => { const i = p.lastIndexOf('='); return [p.slice(0, i), p.slice(i + 1)]; });
    if (head === '#') for (const [k, v] of pairs) signed.set(k, v); else facts.set(head, new Map(pairs));
  }
  return { facts, signed };
}

export interface Outside {
  /** Facts changed by something else than Rodoslov since its last save. */
  facts: { guid: string; slot: string }[];
  /** Signatures put or altered outside, shown as unknown. */
  forged: number;
  /** Signatures removed or altered outside: the values they stood for have no known author now. */
  lost: number;
  /** Who said they did it; empty when nobody did. */
  declared: { kind: 'ai' | 'program'; name: string; note: string | null }[];
}

/** Records what changed outside as changes of their own. Runs on the copy taken from the file, before anybody edits it. */
export function acceptOutside(db: DatabaseSync, sealText: string | null, now: Date): Outside {
  const seal = parseSeal(sealText ?? '');
  const facts = readFacts(db);
  let rows = allChanges(db);
  const fresh = rows.filter((r) => seal.signed.get(r.id) !== rowHash(r));
  let forged = 0;
  for (const r of fresh) {
    if (r.kind !== 'human') continue;
    forged++;
    db.prepare("UPDATE rodoslov_changes SET kind = 'unknown', name = '', author = NULL, note = ? WHERE id = ?").run([`подписано вне Родослова как «${r.name}»`, r.note].filter(Boolean).join('; '), r.id);
  }
  const said = (db.prepare('SELECT kind, name, note FROM rodoslov_outside ORDER BY id').all() as { kind: string; name: string; note: string | null }[]);
  const declared = said.flatMap((d) => (d.kind === 'ai' || d.kind === 'program' ? [{ kind: d.kind, name: d.name, note: d.note } as const] : []));
  const claims = said.filter((d) => d.kind !== 'ai' && d.kind !== 'program').map((d) => `подписано вне Родослова как «${d.name}»`);
  // one row says who it was; with several nobody can tell which change is whose
  const one = declared.length === 1 && claims.length === 0 ? declared[0]! : null;
  const by: Signature = one ? { kind: one.kind, name: one.name, how: 'outside', note: one.note }
    : { kind: 'unknown', name: '', how: 'outside', note: [...declared.map((d) => `${d.kind === 'ai' ? 'ИИ' : 'программа'} «${d.name}»`), ...claims].join(', ') || null };
  const present = new Set(rows.map((r) => r.id));
  const lost = [...seal.signed.keys()].filter((id) => !present.has(id)).length + fresh.filter((r) => r.kind !== 'human' && seal.signed.has(r.id)).length;
  // a row added outside continues the fact's history even when it does not say so, or has a wrong clock
  const strangers = new Set(fresh.filter((r) => !seal.signed.has(r.id)).map((r) => r.id));
  const sealed = headsOf(rows.filter((r) => !strangers.has(r.id)));
  const found: Outside['facts'] = [];
  // the value is what Rodoslov last saved: such a row tells of nothing and must not stand over whoever set the value
  const idle = new Set(sealText === null ? [] : rows.filter((r) => strangers.has(r.id) && seal.facts.get(r.guid)?.get(r.slot) === hashOf(facts, r)).map((r) => r.id));
  if (idle.size > 0) {
    for (const r of rows) if (idle.has(r.id)) { found.push({ guid: r.guid, slot: r.slot }); db.prepare('DELETE FROM rodoslov_changes WHERE id = ?').run(r.id); }
    rows = rows.filter((r) => !idle.has(r.id));
  }
  const fact = new Map(rows.map((r) => [r.id, `${r.guid} ${r.slot}`]));
  for (const r of rows) {
    if (strangers.has(r.id)) for (const p of ['parent', 'parent2'] as const) if (r[p] !== null && fact.get(r[p]) !== `${r.guid} ${r.slot}`) { r[p] = null; db.prepare(`UPDATE rodoslov_changes SET ${p} = NULL WHERE id = ?`).run(r.id); }
    const head = strangers.has(r.id) && r.parent === null ? sealed.get(r.guid)?.get(r.slot) : undefined;
    if (!head) continue;
    r.parent = head.id;
    db.prepare('UPDATE rodoslov_changes SET parent = ? WHERE id = ?').run(head.id, r.id);
  }
  const heads = headsOf(rows);
  const signedHere = new Set(fresh.map((r) => `${r.guid} ${r.slot} ${r.new}`));
  const record = (c: FactChange): void => {
    found.push({ guid: c.guid, slot: c.slot });
    // whoever wrote a proper row for the change has told already
    if (signedHere.has(`${c.guid} ${c.slot} ${c.new}`)) return;
    const head = heads.get(c.guid)?.get(c.slot);
    db.prepare(`INSERT INTO rodoslov_changes (id, guid, slot, parent, kind, name, author, at, how, old, new, note) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'outside', ?, ?, ?)`)
      .run(newId(), c.guid, c.slot, head?.id ?? null, by.kind, by.name, now.toISOString(), head?.new ?? c.old, c.new, by.note ?? null);
  };
  if (sealText !== null) compare(facts, seal, record);
  // an untouched tree must stay the same file, or it would look unsaved
  if (said.length > 0) db.exec('DELETE FROM rodoslov_outside');
  return { facts: found, forged, lost, declared };
}

const hashOf = (facts: Facts, r: { guid: string; slot: string }): string | undefined => { const v = facts.get(r.guid)?.get(r.slot); return v === undefined ? undefined : short(v); };

function compare(facts: Facts, seal: Seal, record: (c: FactChange) => void): void {
  for (const [guid, slots] of facts) {
    const was = seal.facts.get(guid);
    for (const [slot, v] of slots) if (was?.get(slot) !== short(v)) record({ guid, slot, old: null, new: v });
    for (const slot of was?.keys() ?? []) if (!slots.has(slot)) record({ guid, slot, old: null, new: null });
  }
  for (const guid of seal.facts.keys()) if (!facts.has(guid)) record({ guid, slot: 'x', old: null, new: null });
}
