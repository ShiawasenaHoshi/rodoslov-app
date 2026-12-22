import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { applyEdits } from '../../src/core/edit/apply-edits.ts';
import { createEmptyFile, readSnapshot } from '../../src/core/edit/files.ts';
import { parseGDate } from '../../src/core/atdb/dates.ts';
import type { GDate } from '../../src/core/atdb/dates.ts';
import { openFile } from '../../src/core/workspace/session.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F, T } from '../../src/model/fields.ts';
import { exportGedcom, gedcomDate, generyUid } from '../../src/model/gedcom-export.ts';
import type { GedcomExportOptions } from '../../src/model/gedcom-export.ts';
import { decodeGedcom, gedcomToEdits, parseGedcom, parseGedcomDate } from '../../src/model/gedcom-import.ts';
import type { GedNode } from '../../src/model/gedcom-import.ts';
import { buildModel } from '../../src/model/model.ts';
import type { Model } from '../../src/model/model.ts';
import { sampleTree, makeTempDir, privateTree } from '../helpers/fixtures.ts';

const EMPTY = new URL('../../assets/empty.atdb', import.meta.url).pathname;
const ALL: GedcomExportOptions = { includeLiving: true, mainPhotosOnly: false, julianToGregorian: false, now: new Date(2026, 0, 2) };

const load = (file: string): Model => buildModel(readSnapshot(file, file).layer);
async function build(edits: Edit[]): Promise<Model> {
  const file = join(await makeTempDir(), 'new.atdb');
  await createEmptyFile(EMPTY, file);
  const { ws } = await openFile(file);
  applyEdits(ws, { summary: 'import', edits });
  return buildModel(readSnapshot(file, ws.workFile).layer);
}
const importText = async (text: string) => { const r = gedcomToEdits(parseGedcom(text)); return { ...r, model: await build(r.edits) }; };
const ged = (...lines: string[]): string => ['0 HEAD', '1 SOUR OTHER', '1 CHAR UTF-8', ...lines, '0 TRLR'].join('\n');
const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });
const val = (n: GedNode | undefined, ...path: string[]): string => {
  let cur = n;
  for (const tag of path) cur = cur?.children.find((c) => c.tag === tag);
  return cur?.value.trim() ?? '';
};
const has = (n: GedNode, tag: string): boolean => n.children.some((c) => c.tag === tag);
/** calendar2 means nothing on a single date, though Genery stores it now and then. */
const norm = (d: GDate | null): string => (d === null ? '' : JSON.stringify([d.type, ...(d.type === 4 || d.type === 5 || d.type === 10 ? [d.first, d.second] : [d.first]).map((p, i) => [p.d, p.m, p.y, i ? d.calendar2 : d.calendar])]));

/** The engine trims values, and a few of Genery's own have a space at the end. */
const tidy = (s: string): string => s.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
const personKey = (m: Model, p: number | null): string => (p === null ? '-' : `${tidy(m.fullName(p))}|${m.lifeYears(p)}`);
/** Everything the round trip must keep, by names and dates instead of ids. */
function digest(m: Model, comments = true): string[] {
  const out: string[] = [];
  for (const p of m.persons.values()) {
    const f = (id: number): string => tidy(m.str(T.Person, p.id, id));
    const home = m.link(T.Person, p.id, F.Residence);
    out.push(['P', p.sex, ...[F.Surname, F.BirthSurname, F.Name, F.Patronymic, F.Prefix, F.Suffix, F.Occupation, ...(comments ? [F.PersonComment] : [])].map(f), home ? m.placeName(home.recId) : '', personKey(m, m.father(p.id)), personKey(m, m.mother(p.id)), m.children(p.id).map((c) => personKey(m, c)), m.spouses(p.id).map((s) => `${personKey(m, s.person)}:${s.pair.status}`)].join('¦'));
  }
  for (const e of m.events.values()) {
    const who = m.participants(e.id).map((x) => `${personKey(m, x.personId)}/${x.roleId > 200 ? 26 : x.roleId}`).sort();
    // the parents' births that say nothing but «born» are not exported, as in Genery
    if (e.type === 1 && who.length === 1 && !m.eventDate(e.id) && m.eventPlace(e.id) === null) continue;
    const place = m.eventPlace(e.id);
    const at = m.coords(T.Event, e.id, 120);
    out.push(['E', m.eventTypeName(e.type), norm(m.eventDate(e.id)), place === null ? '' : place && m.str(T.Place, place, F.PlaceName), at ? at.lat.toFixed(5) : '', m.str(T.Event, e.id, F.DeathReason), who].join('¦'));
  }
  return out.sort();
}

describe('dates', () => {
  const samples: [string, string][] = [
    ['1880', '1880'], ['1880-05', 'MAY 1880'], ['1880-05-06', '6 MAY 1880'], ['ju:1880', '@#DJULIAN@ 1880'], ['ju:1799-05-26', '@#DJULIAN@ 26 MAY 1799'], ['bc:44', '44 B.C.'], ['bc:44-03-15', '15 MAR 44 B.C.'],
    ['~1880', 'ABT 1880'], ['calc:1880', 'CAL 1880'], ['est:1880', 'EST 1880'], ['<1880', 'BEF 1880'], ['>ju:1880', 'AFT @#DJULIAN@ 1880'],
    ['1880..1885', 'BET 1880 AND 1885'], ['ju:1880..ju:1885', 'BET @#DJULIAN@ 1880 AND @#DJULIAN@ 1885'], ['from:1880', 'FROM 1880'], ['to:1885-02', 'TO FEB 1885'], ['from:1880..1885', 'FROM 1880 TO 1885'],
    ['1880|1881', 'INT 1880 (1880 или 1881)'], ['ju:1880-05-06|bc:3', 'INT @#DJULIAN@ 6 MAY 1880 (6 мая 1880 ст. ст. или 3 до н. э.)'],
  ];
  it.each(samples)('%s ↔ %s', (cli, text) => {
    const d = parseGDate(cli);
    expect(gedcomDate(d)).toBe(text);
    expect(norm(parseGedcomDate(text).date)).toBe(norm(d));
  });

  it('every kind survives with every shape of parts and calendar', () => {
    const shapes = [[null, null, 1880], [null, 5, 1880], [6, 5, 1880], [6, 5, null], [null, 5, null], [6, null, null], [6, null, 1880]] as const;
    const bad: string[] = [];
    for (let type = 0; type <= 10; type++) for (const calendar of [0, 1, 2]) for (const [d, m, y] of shapes) for (const calendar2 of [0, 1, 2]) {
      const two = [4, 5, 10].includes(type);
      const date: GDate = { type, first: { d, m, y }, second: two ? { d, m, y: y === null ? null : y + 1 } : { d: null, m: null, y: null }, calendar, calendar2: two ? calendar2 : 0 };
      const text = gedcomDate(date);
      if (norm(parseGedcomDate(text).date) !== norm(date)) bad.push(text);
    }
    expect(bad).toEqual([]);
  });

  it('converts full Julian dates on request and only unmarks partial ones', () => {
    expect(gedcomDate(parseGDate('ju:1799-05-26'), true)).toBe('6 JUN 1799');
    expect(gedcomDate(parseGDate('ju:1900-02-29'), true)).toBe('13 MAR 1900');
    expect(gedcomDate(parseGDate('ju:1850-12-25'), true)).toBe('6 JAN 1851');
    expect(gedcomDate(parseGDate('<ju:1850'), true)).toBe('BEF 1850');
  });

  it('reads what other programs write and keeps what it cannot read', () => {
    const same: [string, string][] = [['abt. 1880', '~1880'], ['06.05.1880', '1880-05-06'], ['1880-05-06', '1880-05-06'], ['1880-1885', '1880..1885'], ['(около 1880 г.)', '~1880'], ['@#DGREGORIAN@ 6 MAY 1880', '1880-05-06'], ['11 FEB 1731/32', '1732-02-11'], ['Bef May 1880', '<1880-05']];
    for (const [text, cli] of same) expect([text, norm(parseGedcomDate(text).date)]).toEqual([text, norm(parseGDate(cli))]);
    expect(parseGedcomDate('@#DHEBREW@ 13 CSH 5700')).toEqual({ date: null, rest: '@#DHEBREW@ 13 CSH 5700' });
    expect(parseGedcomDate('31 FEB 1880').date).toBeNull();
    expect(parseGedcomDate('INT 1880 (по словам внучки)')).toMatchObject({ date: { first: { y: 1880 } }, rest: 'по словам внучки' });
  });
});

describe('bytes and records', () => {
  const text = '0 HEAD\n1 CHAR ANSI\n0 @I1@ INDI\n1 NAME Иван /Петров/\n0 TRLR\n';
  const cp1251 = Uint8Array.from([...text].map((c) => { const n = c.codePointAt(0)!; return n < 128 ? n : n - 0x410 + 0xc0; }));
  it('decodes UTF-8, UTF-16 and CP1251', () => {
    const utf8 = new TextEncoder().encode(text);
    const u16 = (be: boolean, bom: boolean): Uint8Array => { const b = Buffer.from((bom ? '\ufeff' : '') + text, 'utf16le'); return new Uint8Array(be ? b.swap16() : b); };
    for (const bytes of [utf8, Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]), u16(false, true), u16(true, true), u16(false, false), u16(true, false), cp1251]) expect(decodeGedcom(bytes)).toBe(text);
  });
  it('refuses ANSEL with letters, accepts plain ASCII marked ANSEL', () => {
    expect(() => decodeGedcom(Uint8Array.from([...new TextEncoder().encode('0 HEAD\n1 CHAR ANSEL\n1 NOTE '), 0xe2, 0x65]))).toThrow(/ANSEL/);
    expect(decodeGedcom(new TextEncoder().encode('0 HEAD\n1 CHAR ANSEL\n'))).toContain('ANSEL');
  });
  it('joins CONT and CONC, unescapes @, survives broken lines', () => {
    const t = parseGedcom('0 HEAD\r\n0 @N1@ NOTE one\r\n1 CONC two\r\n1 CONT a@@b\r\nbroken\r\n0 TRLR');
    expect(t.byXref.get('N1')?.value).toBe('onetwo\na@b\nbroken');
    expect(t.warnings).toHaveLength(1);
    expect(() => parseGedcom('hello')).toThrow(/GEDCOM/);
  });
});

describe('export', () => {
  it('writes the Pushkin sample as valid lines and links both ways', () => {
    const m = load(sampleTree());
    const text = exportGedcom(m, { ...ALL, dbGuid: 'x' });
    const lines = text.split('\r\n');
    expect(lines.pop()).toBe('');
    expect(lines.every((l) => /^\d (@\w+@ )?[A-Z_]+( .+)?$/.test(l) && Buffer.byteLength(l) <= 255)).toBe(true);
    const t = parseGedcom(text);
    expect(t.warnings).toEqual([]);
    const of = (tag: string): GedNode[] => t.records.filter((r) => r.tag === tag);
    expect([of('INDI').length, of('FAM').length]).toEqual([m.persons.size, m.pairs.size]);
    for (const f of of('FAM')) for (const [tag, back] of [['HUSB', 'FAMS'], ['WIFE', 'FAMS'], ['CHIL', 'FAMC']]) for (const c of f.children.filter((x) => x.tag === tag)) {
      expect(t.byXref.get(c.value.replaceAll('@', ''))!.children.some((x) => x.tag === back && x.value === `@${f.xref}@`)).toBe(true);
    }
  });

  it('splits long text without spaces at the seams and restores it', async () => {
    const long = `Почта a@b.ru ${'слово '.repeat(60)}конец\n\nвторой абзац ${'ы'.repeat(200)}`;
    const m = await build([{ op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }, str('$p', F.PersonComment, long)]);
    const text = exportGedcom(m, ALL);
    expect(text.split('\r\n').some((l) => l.endsWith(' '))).toBe(false);
    expect((await importText(text)).model.str(T.Person, 1, F.PersonComment)).toBe(long);
  });

  const family: Edit[] = [
    { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, str('$dad', F.Name, 'Иван'), str('$dad', F.Surname, 'Сидоров'),
    { op: 'create', ref: 'mum', table: 'person', cols: { sex: 2 } }, str('$mum', F.Name, 'Анна'),
    { op: 'create', ref: 'kid', table: 'person', cols: { sex: 2 } }, str('$kid', F.Name, 'Тайна'), str('$kid', F.PersonComment, 'секрет'),
    { op: 'create', ref: 'foster', table: 'person', cols: { sex: 1 } }, str('$foster', F.Name, 'Олег'),
    ...['dad', 'mum', 'foster'].flatMap((p): Edit[] => [{ op: 'create', ref: `d${p}`, table: 'event', cols: { eventType: 2 } }, { op: 'join', event: `$d${p}`, person: `$${p}`, role: 4 }]),
    { op: 'create', ref: 'b', table: 'event', cols: { eventType: 1 } }, { op: 'set', target: '$b', field: F.EventDate, value: { kind: 'date', date: parseGDate('1990-01-02') } },
    { op: 'join', event: '$b', person: '$kid', role: 1 }, { op: 'join', event: '$b', person: '$dad', role: 2 }, { op: 'join', event: '$b', person: '$mum', role: 3 },
    { op: 'create', ref: 'a', table: 'event', cols: { eventType: 8 } }, { op: 'set', target: '$a', field: F.EventDate, value: { kind: 'date', date: parseGDate('1995') } },
    { op: 'join', event: '$a', person: '$kid', role: 9 }, { op: 'join', event: '$a', person: '$foster', role: 10 },
    { op: 'create', ref: 'c', table: 'event', cols: { eventType: 7 } }, { op: 'join', event: '$c', person: '$kid', role: 30 }, { op: 'join', event: '$c', person: '$foster', role: 31 },
    { op: 'create', ref: 's', table: 'source' }, str('$s', F.SourceTitle, 'Книга'), { op: 'link', ref: 'l', kind: 'source', from: '$s', to: '$b' }, str('$l', F.CitePosition, 'л. 5'), str('$l', F.CiteQuote, 'цитата'),
    { op: 'create', ref: 'x', table: 'document', cols: { path: 'a/1.jpg' } }, { op: 'link', kind: 'document', from: '$x', to: '$dad', main: true },
    { op: 'create', ref: 'y', table: 'document', cols: { path: 'a/2.jpg' } }, { op: 'link', kind: 'document', from: '$y', to: '$dad' },
  ];

  it('leaves only a bare record of the living', async () => {
    const m = await build(family);
    const t = parseGedcom(exportGedcom(m, { ...ALL, includeLiving: false }));
    const kid = t.byXref.get('I3')!;
    expect(kid.children.map((c) => c.tag)).toEqual(['NAME', 'SEX', 'FAMC', 'FAMC']);
    expect(kid.children[0]!.value).toBe('Живой //');
    const text = exportGedcom(m, { ...ALL, includeLiving: false });
    for (const s of ['Тайна', 'секрет', '1990', '1995', 'Книга']) expect(text).not.toContain(s);
  });

  it('honours the filter, levels and main photos', async () => {
    const m = await build([...family, { op: 'meta', target: '$dad', conf: 5 }, { op: 'meta', target: '$mum', trust: 3 }]);
    const names = (o: Partial<GedcomExportOptions>): string[] => parseGedcom(exportGedcom(m, { ...ALL, ...o })).records.filter((r) => r.tag === 'INDI').map((r) => val(r, 'NAME', 'GIVN'));
    expect(names({ persons: new Set([1, 3]) })).toEqual(['Иван', 'Тайна']);
    expect(names({ maxConf: 4 })).toEqual(['Анна', 'Тайна', 'Олег']);
    expect(names({ minTrust: 4 })).toEqual(['Иван', 'Тайна', 'Олег']);
    const files = (o: Partial<GedcomExportOptions>): number => (exportGedcom(m, { ...ALL, ...o }).match(/ FILE /g) ?? []).length;
    expect([files({}), files({ mainPhotosOnly: true })]).toEqual([2, 1]);
  });

  it('adoption, godparents, citations and files come back', async () => {
    const m = await build(family);
    const text = exportGedcom(m, { ...ALL, filesDir: 'x.ged.files' });
    expect(text).toContain('2 PEDI adopted');
    const back = await importText(text);
    expect(back.warnings).toEqual([]);
    expect(digest(back.model)).toEqual(digest(m));
    expect(back.files).toEqual([{ stored: 'a\\1.jpg', original: 'x.ged.files\\a/1.jpg' }, { stored: 'a\\2.jpg', original: 'x.ged.files\\a/2.jpg' }]);
    const c = back.model.layer.citations[0]!;
    expect([back.model.str(T.Citation, c.meta.recId, F.CitePosition), back.model.str(T.Citation, c.meta.recId, F.CiteQuote)]).toEqual(['л. 5', 'цитата']);
    expect(back.model.mainPhoto(T.Person, 1)?.documentId).toBe(1);
  });
});

describe('round trip', () => {
  it('Pushkin: the same people, kinship, events and dates', async () => {
    const m = load(sampleTree());
    const { model: b, warnings } = await importText(exportGedcom(m, ALL));
    expect(warnings).toEqual([]);
    expect(digest(b)).toEqual(digest(m));
    expect([b.persons.size, b.pairs.size, b.layer.documents.length, b.layer.documentLinks.filter((l) => l.isMain).length]).toEqual([m.persons.size, m.pairs.size, 17, 17]); // the 18th photo hangs on a clan, which GEDCOM does not have
  });
  it('adds to a file that already has places and event types without doubling them', async () => {
    const text = exportGedcom(load(sampleTree()), ALL);
    const file = join(await makeTempDir(), 'p.atdb');
    await createEmptyFile(sampleTree(), file);
    const { ws } = await openFile(file);
    const before = load(file);
    applyEdits(ws, { summary: 'i', edits: gedcomToEdits(parseGedcom(text), before).edits });
    const after = buildModel(readSnapshot(file, ws.workFile).layer);
    expect([after.persons.size, after.layer.places.length, after.layer.eventTypes.length, after.layer.clans.length]).toEqual([before.persons.size * 2, before.layer.places.length, before.layer.eventTypes.length, before.layer.clans.length]);
  });
});

describe('files of other programs', () => {
  it('names, maiden names, patronymics', async () => {
    const { model: m } = await importText(ged(
      '0 @I1@ INDI', '1 NAME Анна Петровна /Иванова/', '2 GIVN Анна Петровна', '2 SURN Иванова', '2 _MARNM Сидорова', '1 SEX F',
      '0 @I2@ INDI', '1 NAME Иван Кузьмич /Сидоров/ мл.', '1 SEX M', '1 _FOO bar', '2 BAZ qux',
      '0 @I3@ INDI', '1 NAME John Fitzgerald /Kennedy/', '1 SEX M', '1 NAME Jack //', '2 TYPE aka',
      '0 @I4@ INDI', '1 NAME Гасан Али оглы /Мамедов/', '1 SEX M',
      '0 @I5@ INDI', '1 NAME Петрович',
    ));
    const n = (p: number) => [m.surname(p), m.birthSurname(p), m.givenName(p), m.patronymic(p)];
    expect(n(1)).toEqual(['Сидорова', 'Иванова', 'Анна', 'Петровна']);
    expect(n(2)).toEqual(['Сидоров', '', 'Иван', 'Кузьмич']);
    expect(m.str(T.Person, 2, F.Suffix)).toBe('мл.');
    expect(m.str(T.Person, 2, F.PersonComment)).toBe('_FOO: bar; BAZ: qux');
    expect(n(3)).toEqual(['Kennedy', '', 'John Fitzgerald', '']);
    expect(m.str(T.Person, 3, F.PersonComment)).toBe('Другое имя: Jack');
    expect(n(4)).toEqual(['Мамедов', '', 'Гасан', 'Али оглы']);
    expect(n(5)).toEqual(['', '', 'Петрович', '']);
  });

  it('places become one hierarchy with coordinates', async () => {
    const { model: m } = await importText(ged(
      '0 @I1@ INDI', '1 BIRT', '2 PLAC Село, Уезд, Губерния', '3 MAP', '4 LATI N55.5', '4 LONG W37.25', '1 DEAT', '2 PLAC Город, Губерния',
      '0 @I2@ INDI', '1 BIRT', '2 PLAC Село, Уезд, Губерния', '3 MAP', '4 LATI N56', '4 LONG E38',
    ));
    expect(m.layer.places.length).toBe(4);
    const village = m.eventPlace(m.birthEvent(1)!)!;
    expect(m.placeName(village)).toBe('Губерния, Уезд, Село');
    expect(m.coords(T.Place, village, F.PlaceCoords)).toEqual({ lat: 55.5, lon: -37.25 });
    expect(m.coords(T.Event, m.birthEvent(2)!, 120)).toEqual({ lat: 56, lon: 38 });
  });

  it('never emits what the engine refuses: warns and keeps the text', async () => {
    const { model: m, warnings } = await importText(ged(
      '0 @H@ INDI', '1 NAME Он //', '1 SEX M', '0 @W@ INDI', '1 NAME Она //', '1 SEX F', '0 @H2@ INDI', '1 NAME Другой //', '1 SEX M', '0 @U@ INDI', '1 NAME Кто-то //',
      '0 @K@ INDI', '1 NAME Дитя //', '1 SEX F', '1 FAMC @F1@', '1 FAMC @F2@', '1 FAMC @NOPE@', '1 BIRT', '2 DATE 1900', '1 BIRT', '2 DATE 1901',
      '0 @F1@ FAM', '1 HUSB @W@', '1 WIFE @H@', '1 CHIL @K@', '1 CHIL @K@', '1 MARR', '2 DATE 1899', '2 HUSB', '3 AGE 20',
      '0 @F2@ FAM', '1 HUSB @H2@', '1 WIFE @W@', '1 CHIL @K@',
      '0 @F3@ FAM', '1 HUSB @H@', '1 WIFE @H2@', '1 MARR', '0 @F4@ FAM', '1 HUSB @H@', '1 WIFE @H@', '1 CHIL @H@',
      '0 @F5@ FAM', '1 HUSB @U@', '1 WIFE @W@',
    ));
    expect([m.father(5), m.mother(5)]).toEqual([1, 2]); // swapped HUSB/WIFE put right by sex
    expect(m.str(T.Person, 5, F.PersonComment)).toContain('Другой родитель (отец): Другой');
    expect(m.str(T.Person, 5, F.PersonComment)).toContain('1901');
    expect(m.eventsOf(5).filter((e) => e.roleId === 1)).toHaveLength(1);
    expect(m.spouses(4).map((s) => s.person)).toEqual([2]);
    expect(warnings.length).toBeGreaterThanOrEqual(5);
  });

  it('parents split over two families, single parents, PEDI and ADOP', async () => {
    const { model: m } = await importText(ged(
      '0 @H@ INDI', '1 SEX M', '0 @W@ INDI', '1 SEX F', '0 @A@ INDI', '1 SEX M',
      '0 @K@ INDI', '1 FAMC @F1@', '1 FAMC @F2@', '1 FAMC @F3@', '2 PEDI adopted', '1 ADOP', '2 DATE 1910', '2 FAMC @F3@',
      '0 @F1@ FAM', '1 HUSB @H@', '1 CHIL @K@', '0 @F2@ FAM', '1 WIFE @W@', '1 CHIL @K@', '0 @F3@ FAM', '1 HUSB @A@', '1 CHIL @K@',
    ));
    expect([m.father(4), m.mother(4), m.children(3), m.children(3, true)]).toEqual([1, 2, [], [4]]);
    expect([...m.events.values()].map((e) => e.type).sort()).toEqual([1, 8]);
  });

  it('events: standard, custom, shared by _UID, records by pointer', async () => {
    const { model: m, stats } = await importText(ged(
      '0 @I1@ INDI', '1 SEX M', '1 OCCU Кузнец', '1 CENS', '2 _UID A', '2 DATE 1897', '1 EVEN', '2 TYPE Награда', '1 BURI', '2 PLAC X', '1 RESI', '2 DATE FROM 1900 TO 1910', '1 NOTE @N1@', '1 OBJE @M1@', '1 SOUR @S1@', '2 PAGE 7', '2 QUAY 3',
      '0 @I2@ INDI', '1 SEX F', '1 CENS', '2 _UID A', '2 DATE 1897',
      '0 @N1@ NOTE Общая', '1 CONT заметка', '0 @M1@ OBJE', '1 FILE C:\\Users\\me\\photo.JPG', '2 FORM jpg', '2 TITL Портрет', '0 @S1@ SOUR', '1 TITL Книга', '1 AUTH Автор',
    ));
    expect(stats).toMatchObject({ persons: 2, events: 4, sources: 1, documents: 1 });
    expect([...m.events.values()].map((e) => m.eventTypeName(e.type)).sort()).toEqual(['Захоронение', 'Награда', 'Перепись', 'Проживание']);
    expect(m.str(T.Person, 1, F.Occupation)).toBe('Кузнец');
    expect(m.str(T.Person, 1, F.PersonComment)).toBe('Общая\nзаметка');
    expect([m.layer.documents[0]!.path, m.documentTitle(1)]).toEqual(['photo.JPG', 'Портрет']);
    expect(m.str(T.Source, 1, F.SourceComment)).toBe('Автор: Автор');
  });
});

// ── the real file: compare counts and booleans only, private values must not reach the output ──

// RODOSLOV_PRIVATE_GEDCOM: Genery's GEDCOM export of the tree in RODOSLOV_PRIVATE_TREE
const PRIVATE_GED = process.env.RODOSLOV_PRIVATE_GEDCOM;
const PRIVATE = PRIVATE_GED ? privateTree() : undefined;
describe.skipIf(!PRIVATE)('against Genery’s own export (private)', () => {
  const read = async () => parseGedcom(decodeGedcom(await readFile(PRIVATE_GED!)));
  type Tree = Awaited<ReturnType<typeof read>>;
  const indi = (t: Tree): GedNode[] => t.records.filter((r) => r.tag === 'INDI');
  const uidOf = (t: Tree, ptr: string): string => val(t.byXref.get(ptr.replaceAll('@', '')), '_UID');
  /** Family links of everybody as «parent/child» and «husband/wife» pairs of _UIDs. */
  const links = (t: Tree): string[] => t.records.filter((r) => r.tag === 'FAM').map((f) => ['HUSB', 'WIFE', 'CHIL'].map((tag) => f.children.filter((c) => c.tag === tag).map((c) => uidOf(t, c.value)).join('+')).join('/')).sort();
  const counts = (t: Tree) => ({
    INDI: indi(t).length, FAM: t.records.filter((r) => r.tag === 'FAM').length, SOUR: t.records.filter((r) => r.tag === 'SOUR').length,
    ...Object.fromEntries(['BIRT', 'DEAT', 'CHR', 'RESI', 'MARR', 'CHIL', 'FAMC', 'FAMS', 'OBJE', 'SOUR'].map((tag) => [`.${tag}`, t.records.filter((r) => r.tag !== 'SOUR').reduce((n, r) => n + r.children.filter((c) => c.tag === tag).length, 0)])),
  });

  it('exports the same people, dates and families', async () => {
    const theirs = await read();
    const ours = parseGedcom(exportGedcom(load(PRIVATE!), ALL));
    expect(counts(ours)).toEqual(counts(theirs));
    const byUid = new Map(indi(ours).map((r) => [val(r, '_UID'), r]));
    const paths = [['NAME'], ['NAME', 'GIVN'], ['NAME', 'SURN'], ['NAME', '_MARNM'], ['SEX'], ['BIRT'], ['BIRT', 'DATE'], ['BIRT', 'PLAC'], ['BIRT', 'PLAC', 'MAP', 'LATI'], ['DEAT'], ['DEAT', 'DATE'], ['CHR', 'DATE'], ['RESI', 'PLAC'], ['DEAT', 'NOTE'], ['NOTE']];
    // Genery says «Детей нет» in the note, we say NCHI 0
    const at = (r: GedNode, p: string[]): string => (p[0] === 'NOTE' ? val(r, ...p).replace(/^Детей нет\n?/m, '').trim() : val(r, ...p));
    const differ = Object.fromEntries(paths.map((p) => [p.join('.'), indi(theirs).filter((r) => { const o = byUid.get(val(r, '_UID')); return !o || at(o, p) !== at(r, p) || (p[0] !== 'NOTE' && has(o, p[0]!) !== has(r, p[0]!)); }).length]));
    expect(differ).toEqual(Object.fromEntries(paths.map((p) => [p.join('.'), 0])));
    const same = JSON.stringify(links(ours)) === JSON.stringify(links(theirs));
    expect(same).toBe(true);
  });

  it('imports Genery’s file with the same links, quickly', async () => {
    const theirs = await read();
    const m = load(PRIVATE!);
    const r = gedcomToEdits(theirs);
    const start = performance.now();
    const b = await build(r.edits);
    expect(performance.now() - start < 8000).toBe(true);
    expect([b.persons.size, r.warnings.length]).toEqual([m.persons.size, 0]);
    // people are created in file order, so row ids give the pairing
    const uid = new Map(indi(theirs).map((x, i) => [i + 1, val(x, '_UID')]));
    const src = new Map([...m.persons.values()].map((p) => [generyUid(p.meta), p.id]));
    const orig = (p: number): number => src.get(uid.get(p)!)!;
    const ids = [...b.persons.keys()];
    const wrong = (f: (p: number) => boolean): number => ids.filter((p) => !f(p)).length;
    const eq = (a: (number | null)[], c: (number | null)[]): boolean => JSON.stringify(a) === JSON.stringify(c);
    const map = (l: number[]): number[] => l.map(orig);
    const nameOf = (x: Model, p: number): string => [x.surname(p), x.birthSurname(p), x.givenName(p), x.patronymic(p)].join('|');
    const joined = (x: Model, p: number): string => [x.surname(p), x.birthSurname(p), x.givenName(p), x.patronymic(p)].filter(Boolean).join(' ');
    const dates = (x: Model, p: number): string => [x.birthEvent(p), x.deathEvent(p)].map((e) => (e === null ? '' : norm(x.eventDate(e)))).join();
    expect({
      sex: wrong((p) => b.persons.get(p)!.sex === m.persons.get(orig(p))!.sex),
      names: wrong((p) => joined(b, p) === joined(m, orig(p))),
      parents: wrong((p) => eq(map(b.parents(p)), m.parents(orig(p)))),
      children: wrong((p) => eq(map(b.children(p)).sort(), m.children(orig(p)).sort())),
      spouses: wrong((p) => eq(map(b.spouses(p).map((s) => s.person)).sort(), m.spouses(orig(p)).map((s) => s.person).sort())),
      dates: wrong((p) => dates(b, p) === dates(m, orig(p))),
    }).toEqual({ sex: 0, names: 0, parents: 0, children: 0, spouses: 0, dates: 0 });
    // Genery glues the patronymic to the given name; all must come apart again
    expect(wrong((p) => nameOf(b, p) === nameOf(m, orig(p)))).toBe(0);
  });

  it('puts custom fields back when the target file has them', async () => {
    const m = load(PRIVATE!);
    const file = join(await makeTempDir(), 't.atdb');
    await createEmptyFile(PRIVATE!, file);
    const { ws } = await openFile(file);
    applyEdits(ws, { summary: 'i', edits: gedcomToEdits(await read(), m).edits });
    const b = buildModel(readSnapshot(file, ws.workFile).layer);
    const count = (x: Model, table: number): number => x.layer.values.filter((v) => v.fieldId > 200 && v.owner.recTable === table).length;
    const comments = (x: Model): number => x.layer.values.filter((v) => v.fieldId === F.PersonComment).length;
    expect([T.Person, T.Event, T.Source, T.Document].map((t) => count(b, t) === 2 * count(m, t))).toEqual([true, true, true, true]);
    expect([comments(b) === 2 * comments(m), b.layer.places.length === m.layer.places.length]).toEqual([true, true]);
  });

  it('our own export comes back whole', async () => {
    // comments differ on purpose: a new file has no custom fields, so their lines stay in the comment
    const m = load(PRIVATE!);
    const r = gedcomToEdits(parseGedcom(exportGedcom(m, ALL)));
    const b = await build(r.edits);
    expect([JSON.stringify(digest(b, false)) === JSON.stringify(digest(m, false)), r.warnings.length]).toEqual([true, 0]);
  });
});
