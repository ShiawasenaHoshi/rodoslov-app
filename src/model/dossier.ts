import type { Citation, DocumentLink } from '../core/atdb/genery-layer.ts';
import { DateType } from '../core/atdb/dates.ts';
import { F, T } from './fields.ts';
import type { Model, Pair } from './model.ts';

/** What is known about a person and from where, sorted the way the side panel shows it. */

/** How sure we are of a person: papers, the family's word, a guess; `none` when no source is given at all. */
export type Proof = 'doc' | 'fam' | 'hyp' | 'none';
export function proofOf(m: Model, p: number): Proof {
  const trust = m.metaOf(T.Person, p)?.trust ?? null;
  if (trust !== null && trust <= 3) return 'hyp';
  if (trust !== null && trust <= 6) return 'fam';
  // a portrait proves nothing: only references to sources count
  const backed = (table: number, id: number): boolean => m.citationsOf(table, id).length > 0;
  return backed(T.Person, p) || ownEvents(m, p).some((e) => backed(T.Event, e)) ? 'doc' : 'none';
}
/** Is it a guess who the parents are? */
export function parentsDoubtful(m: Model, p: number): boolean {
  const e = m.birthEvent(p);
  const low = (t: number | null | undefined): boolean => t !== null && t !== undefined && t <= 3;
  return e !== null && (low(m.metaOf(T.Event, e)?.trust) || m.participants(e).some((x) => x.personId !== p && low(x.meta.trust)));
}

/** Parents at a birth or an adoption: the event belongs to the child. */
const PARENT_ROLES: ReadonlySet<number> = new Set([2, 3, 10, 11]);
const ownEvents = (m: Model, p: number): number[] => m.eventsOf(p).filter((x) => !PARENT_ROLES.has(x.roleId)).map((x) => x.eventId);
/** What a comment on the birth says about the link to the parents: it is told beside the parents. */
const PARENTS_NOTE = /^Связь с родителями — (.+)$/;
export function parentsNote(m: Model, p: number): string {
  const e = m.birthEvent(p);
  if (e === null) return '';
  const said = m.str(T.Event, e, F.EventComment).split('\n').map((l) => PARENTS_NOTE.exec(l)?.[1]).find(Boolean);
  return parentsDoubtful(m, p) ? 'гипотеза' : said ?? '';
}
/** The person's couples; a child adopted by one of the two alone is among the couple's when it is the other's own. */
export function familiesOf(m: Model, p: number): Pair[] {
  const pairs = m.pairsOf(p);
  const moved = new Set<string>();
  const out = pairs.map((pair) => {
    const { husband, wife } = pair;
    if (husband === null || wife === null) return pair;
    const more = [husband, wife].flatMap((x) => m.pairsOf(x).filter((a) => a.husband === null || a.wife === null).flatMap((a) => a.children.filter((c) => c.adopted && m.parentPairsOf(c.person).some((b) => !b.child.adopted && [b.pair.husband, b.pair.wife].includes(x === husband ? wife : husband))).map((c) => ({ key: a.key, c }))));
    for (const { key, c } of more) moved.add(`${key} ${c.event}`);
    return { ...pair, children: [...pair.children, ...more.map((x) => x.c)] };
  });
  return out.map((pair) => (pair.husband !== null && pair.wife !== null ? pair : { ...pair, children: pair.children.filter((c) => !moved.has(`${pair.key} ${c.event}`)) }));
}
/** Weddings, divorces and the like of a couple, in list order. */
export function coupleEvents(m: Model, pair: Pair): number[] {
  if (pair.husband === null || pair.wife === null) return [];
  // both may also be witnesses at somebody else's wedding
  const spouse = (e: number, p: number | null): boolean => m.participants(e).some((x) => x.personId === p && !PARENT_ROLES.has(x.roleId) && ['husband', 'wife'].includes(m.roleKind(x.roleId)));
  return [...new Set(ownEvents(m, pair.husband))].filter((e) => spouse(e, pair.husband) && spouse(e, pair.wife));
}
/** The person's events that neither «birth», «death» nor the couples show. */
export function otherEvents(m: Model, p: number): number[] {
  const shown = new Set([m.birthEvent(p), m.deathEvent(p), ...m.pairsOf(p).flatMap((x) => coupleEvents(m, x))]);
  return [...new Set(ownEvents(m, p))].filter((e) => !shown.has(e));
}

/**
 * Date and place of an event in one line, and the rest of its comment. A comment that begins with the
 * same date in fuller words («29.10.1911, крещён 30.10») stands instead of the date.
 */
export function eventWording(m: Model, e: number): { text: string; more: string } {
  const place = m.eventPlace(e);
  const plain = [m.dateText(T.Event, e, F.EventDate), place === null ? '' : m.placeName(place)].filter(Boolean).join(' · ');
  const [first = '', ...rest] = m.str(T.Event, e, F.EventComment).split('\n').filter((l) => !PARENTS_NOTE.test(l) || !m.participants(e).some((x) => PARENT_ROLES.has(x.roleId)));
  const d = m.eventDate(e);
  if (d && first) {
    const { d: day, m: month, y } = d.first;
    const head = day !== null && month !== null ? `0?${day}\\??\\.0?${month}\\??\\.${y}` : month !== null ? `0?${month}\\.${y}` : `(?:\\d{1,2}\\.\\?\\.)?${y}`;
    const kind = d.type === DateType.About ? '~\\s*' : d.type === DateType.Before ? 'до\\s+~?' : d.type === DateType.After ? 'после\\s+' : d.type === DateType.Between ? '~?' : d.type === DateType.Exact || d.type === DateType.Estimated ? '' : null;
    const tail = d.type === DateType.Between ? `[–-]${d.second.y}` : '(?!\\d|\\.\\d|[–-]\\d)';
    if (y !== null && kind !== null && new RegExp(`^${kind}${head}${tail}`).test(first)) {
      const known = first.toLowerCase();
      const said = place === null || m.placeName(place, true).toLowerCase().split(/[^\p{L}]+/u).some((w) => w.length > 3 && known.includes(w.slice(0, 5)));
      return { text: said ? first : `${first} · ${m.placeName(place!)}`, more: rest.join('\n').trim() };
    }
  }
  return { text: plain, more: [first, ...rest].join('\n').trim() };
}
/** Birth and death in one line under a name. */
export function lifeWording(m: Model, p: number): string {
  const [b, d] = [m.birthEvent(p), m.deathEvent(p)].map((e) => (e === null ? '' : eventWording(m, e).text));
  return b && d ? `${b} – ${d}` : b || (d ? `ум. ${d}` : '');
}

export type Verdict = 'doc' | 'fam' | 'hyp';
const VERDICTS: readonly (readonly [string, Verdict])[] = [['подтверждено несколькими источниками', 'doc'], ['один источник', 'fam'], ['гипотеза', 'hyp']];
export interface Claim { cite: Citation; text: string; why: string; verdict: Verdict; verdictText: string; /** Codes of the sources it rests on. */ basis: string[] }
/** self — about the person, named — mentions them, rel — about a relative, note — a summary. */
export type RecordKind = 'self' | 'named' | 'rel' | 'note';
export interface Scan { link: DocumentLink; caption: string }
export interface SourceRecord { cite: Citation; label: string; kind: RecordKind; text: string; scans: Scan[]; /** Several records have the same label: which of them the scans belong to is not on record. */ sharedBy: number }
export interface SourceCard { /** Every reference to it, each with its place in the source. */ cites: { cite: Citation; place: string }[]; source: number; code: string; title: string; facts: [string, string][]; summary: string; documents: DocumentLink[] }
export interface Dossier { claims: Claim[]; records: SourceRecord[]; /** The records are from parish registers and the like. */ registers: boolean; sources: SourceCard[]; /** Documents that belong to none of these; a copy captioned with a source's code is left to the source. */ documents: DocumentLink[] }

/** Labels that records get when a tree is built from a research file. */
const RECORDS: readonly (readonly [RegExp, RecordKind, (she: boolean) => string])[] = [
  [/^Рождение и крещение/, 'self', (she) => (she ? 'Её рождение и крещение' : 'Его рождение и крещение')],
  [/^Рождение родственника/, 'rel', () => 'Рождение родственника'],
  [/^Смерть родственника/, 'rel', () => 'Смерть родственника'],
  [/^Смерть/, 'self', (she) => (she ? 'Её смерть' : 'Его смерть')],
  [/^Венчание/, 'self', (she) => (she ? 'Её венчание' : 'Его венчание')],
  [/^Брак родственника/, 'rel', () => 'Брак родственника'],
  [/^Брак, где упомянут\(а\)/, 'rel', (she) => (she ? 'Брак, где она упомянута' : 'Брак, где он упомянут')],
  [/^Крёстный или крёстная/, 'named', (she) => (she ? 'Она — крёстная (значит, жива в этот год)' : 'Он — крёстный (значит, жив в этот год)')],
  [/^Поручитель на свадьбе/, 'named', () => 'Поручитель на чужой свадьбе (жив в этот год)'],
  [/^Перепись: состав двора и возраст/, 'self', () => 'Перепись: состав двора и возраст'],
  [/^Сводка или вывод из расшифровки/, 'note', () => 'Сводка или вывод из расшифровки'],
];
const ORDER: Record<RecordKind, number> = { self: 0, named: 1, rel: 2, note: 3 };

const position = (m: Model, c: Citation): string => m.str(T.Citation, c.meta.recId, F.CitePosition).trim();
const quote = (m: Model, c: Citation): string => m.str(T.Citation, c.meta.recId, F.CiteQuote).trim();

function claimOf(m: Model, cite: Citation): Claim | null {
  const text = quote(m, cite);
  const found = text && VERDICTS.find(([t]) => new RegExp(`(^|· )${t}$`).test(position(m, cite)));
  if (!found) return null;
  const parts = text.split(/\n+(?=Почему так: |Опирается на: )/);
  const part = (name: string): string => parts.find((x) => x.startsWith(`${name}: `))?.slice(name.length + 2).trim() ?? '';
  return { cite, text: parts[0]!, why: part('Почему так'), verdictText: found[0], verdict: found[1], basis: part('Опирается на').split(/[,;]\s*/).filter(Boolean) };
}

/** «A-0001 · Метрическая книга» → code and title. */
export function splitCode(title: string): [string, string] {
  const x = /^(\p{L}{1,3}-\d+) · (.+)$/su.exec(title);
  return x ? [x[1]!, x[2]!] : ['', title];
}
const COMMENT_PARTS = /^(Шифр|Дата записи|Где лежит|Содержание|Происхождение|Прямота|Надёжность|Доступ|SHA-256): (.*)$/;
function sourceCard(m: Model, id: number): SourceCard {
  const [code, title] = splitCode(m.sourceTitle(id));
  const parts = new Map<string, string>();
  let at = '';
  for (const line of m.str(T.Source, id, F.SourceComment).split('\n')) {
    const x = COMMENT_PARTS.exec(line);
    if (x) at = x[1]!;
    const s = x ? x[2]! : line;
    parts.set(at, parts.has(at) ? `${parts.get(at)}\n${s}` : s);
  }
  const facts: [string, string][] = [];
  for (const f of m.fieldsOf(T.Source)) if (f.id !== F.SourceTitle && f.id !== F.SourceComment) facts.push([f.label, m.fieldText(T.Source, id, f)]);
  for (const [k, l] of [['Шифр', 'Шифр'], ['Дата записи', 'Дата'], ['Надёжность', 'Надёжность']] as const) facts.push([l, parts.get(k) ?? '']);
  return { cites: [], source: id, code, title, facts: facts.filter((x) => x[1] !== ''), summary: [parts.get(''), parts.get('Содержание')].filter(Boolean).join('\n').trim(), documents: [...m.documentsOf(T.Source, id)] };
}

export function dossier(m: Model, p: number): Dossier {
  const she = m.persons.get(p)?.sex === 2;
  const claims: Claim[] = [];
  const records: SourceRecord[] = [];
  const cards = new Map<number, SourceCard>();
  const loose: DocumentLink[] = [];
  let registers = false;
  const targets: [number, number][] = [[T.Person, p], ...[...new Set(ownEvents(m, p))].map((e): [number, number] => [T.Event, e])];
  for (const [table, id] of targets) {
    const here: { place: string; rec: SourceRecord }[] = [];
    for (const cite of m.citationsOf(table, id)) {
      const claim = table === T.Person ? claimOf(m, cite) : null;
      const [text, place] = [quote(m, cite), position(m, cite)];
      if (claim) claims.push(claim);
      else if (!text) { const card = cards.get(cite.sourceId) ?? sourceCard(m, cite.sourceId); card.cites.push({ cite, place }); cards.set(cite.sourceId, card); }
      else {
        const known = RECORDS.find(([re]) => re.test(place));
        if (known) registers = true;
        const kind = known ? known[1] : table === T.Event ? 'self' : 'note';
        const label = known ? place.replace(known[0], known[2](she)) : [table === T.Event ? m.eventTypeName(m.events.get(id)!.type) : '', place || m.sourceTitle(cite.sourceId)].filter(Boolean).join(' · ');
        const rec: SourceRecord = { cite, label, kind, text, scans: [], sharedBy: 1 };
        records.push(rec);
        here.push({ place, rec });
      }
    }
    // a scan belongs to the record whose label its caption begins with
    for (const link of m.documentsOf(table, id)) {
      const caption = m.str(T.DocumentLink, link.meta.recId, F.LinkText).trim();
      const fits = here.filter(({ place }) => place !== '' && (caption === place || caption.startsWith(`${place} · `)));
      const longest = Math.max(...fits.map((x) => x.place.length));
      const own = fits.filter((x) => x.place.length === longest);
      if (own.length === 0) { loose.push(link); continue; }
      const { rec, place } = own.at(-1)!;
      rec.sharedBy = own.length;
      rec.scans.push({ link, caption: caption.slice(place.length).replace(/^ · /, '') });
    }
  }
  records.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  const sources = [...cards.values()];
  return { claims, records, registers, sources, documents: loose.filter((l) => l.isMain || !sources.some((s) => s.code !== '' && s.code === m.str(T.DocumentLink, l.meta.recId, F.LinkText).trim() && s.documents.some((d) => d.documentId === l.documentId))) };
}
