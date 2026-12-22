import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEmptyFile, readSnapshot } from '../../src/core/edit/files.ts';
import { coupleEvents, dossier, eventWording, lifeWording, otherEvents, familiesOf, parentsDoubtful, parentsNote, proofOf, splitCode } from '../../src/model/dossier.ts';
import { applyEdits } from '../../src/core/edit/apply-edits.ts';
import type { Edit } from '../../src/model/edits.ts';
import { openFile } from '../../src/core/workspace/session.ts';
import { F, T } from '../../src/model/fields.ts';
import { maidenSurname } from '../../src/model/maiden.ts';
import { buildModel } from '../../src/model/model.ts';
import type { Model } from '../../src/model/model.ts';
import { DEFAULT_STYLE, nodeLines } from '../../src/model/tree-svg.ts';
import { makeTempDir } from '../helpers/fixtures.ts';

const EMPTY = join(import.meta.dirname, '../../assets/empty.atdb');
const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target: `$${target}`, field, value: { kind: 'str', text } });
async function build(edits: Edit[]): Promise<{ m: Model; id: (ref: string) => number }> {
  const file = join(await makeTempDir(), 'd.atdb');
  await createEmptyFile(EMPTY, file);
  const { ws } = await openFile(file);
  const { refs } = applyEdits(ws, { summary: 'test', edits });
  const m = buildModel(readSnapshot(file, ws.workFile).layer);
  return { m, id: (r) => m.meta(refs[r]!)!.recId };
}
const person = (ref: string, sex: 1 | 2, surname: string, born = '', name = ref): Edit[] => [{ op: 'create', ref, table: 'person', cols: { sex } }, str(ref, F.Name, name), ...(surname ? [str(ref, F.Surname, surname)] : []), ...(born ? [str(ref, F.BirthSurname, born)] : [])];
const event = (ref: string, eventType: number, people: [string, number][], comment = '', date?: object): Edit[] => [
  { op: 'create', ref, table: 'event', cols: { eventType } }, ...people.map(([p, role]): Edit => ({ op: 'join', event: `$${ref}`, person: `$${p}`, role })),
  ...(comment ? [str(ref, F.EventComment, comment)] : []), ...(date ? [{ op: 'set', target: `$${ref}`, field: F.EventDate, value: { kind: 'date', date } } as Edit] : []),
];
const none = { d: null, m: null, y: null };
const day = (d: number | null, m: number | null, y: number, type = 0, y2: number | null = null) => ({ type, first: { d, m, y }, second: { ...none, y: y2 }, calendar: 0, calendar2: 0 });

describe('the surname a woman was born with', () => {
  it('is told from the husband\'s, by the field, by the father, or stays unknown', async () => {
    const { m, id } = await build([
      ...person('dad', 1, 'Сомов (Сомин)'), ...person('hub', 1, 'Ершов (Йоршов)'), ...person('hub2', 1, 'Ершов'),
      ...person('field', 2, 'Ершова', 'Щукина?'), ...person('unknown', 2, 'Ершова'), ...person('variant', 2, 'Йоршова'), ...person('swapped', 2, 'Сомова', 'Ершова'),
      ...person('daughter', 2, 'Сомова'), ...person('derived', 2, 'Ершова'), ...person('kept', 2, 'Карасёва'), ...person('single', 2, 'Линева'), ...person('nameless', 2, 'Ершова', '', ''), ...person('doubt', 2, 'Ершова', '?'),
      ...['swapped', 'daughter', 'derived'].flatMap((k) => event(`b${k}`, 1, [[k, 1], ['dad', 2]])),
      ...['field', 'unknown', 'variant', 'swapped', 'derived', 'kept', 'nameless', 'doubt'].flatMap((k) => event(`w${k}`, 3, [['hub', 5], [k, 6]])),
    ]);
    const of = (r: string) => maidenSurname(m, id(r));
    expect(['field', 'unknown', 'variant', 'swapped', 'daughter', 'derived', 'kept', 'single'].map(of)).toEqual(['Щукина?', '', '', 'Сомова', 'Сомова', 'Сомова', 'Карасёва', 'Линева']);
    const card = (r: string, maiden: boolean) => nodeLines(m, id(r), { ...DEFAULT_STYLE, maiden }).map((l) => l.text);
    expect(card('field', true)).toEqual(['Щукина?', 'field']);
    expect(card('field', false)).toEqual(['Ершова (Щукина?)', 'field']);
    expect(card('unknown', true)).toEqual(['unknown']);
    expect(card('hub2', true)).toEqual(['Ершов', 'hub2']);
    expect(card('doubt', true)).toEqual(['doubt']);
    expect(nodeLines(m, id('unknown'), { ...DEFAULT_STYLE, maiden: true, fields: DEFAULT_STYLE.fields.filter((f) => f.field === 'surname') }).map((l) => l.text)).toEqual(['Ершова']);
    // nothing but the husband's surname is known: better than an empty card
    expect(card('nameless', true)).toEqual(['Ершова']);
  });
});

describe('what the side panel says about a person', () => {
  it('uses the fuller words of a comment instead of a date, only while they agree', async () => {
    const { m, id } = await build([
      ...person('p', 1, 'Сомов'),
      ...event('full', 1, [['p', 1]], '9.10.1911, крещён 10.10 (кн. 5)\nсвязь — гипотеза', day(9, 10, 1911)), ...event('moved', 5, [['p', 26]], '9.10.1911, крещён', day(8, 10, 1911)),
      ...event('about', 5, [['p', 26]], '~1810 (56 л. в 1866)', day(null, null, 1810, 1)), ...event('year', 5, [['p', 26]], '1810.05', day(null, null, 1810)), ...event('about2', 5, [['p', 26]], '1810 год', day(null, null, 1810, 1)),
      ...event('range', 5, [['p', 26]], '1850–1857 примерно', day(null, null, 1850, 4, 1857)), ...event('range2', 5, [['p', 26]], '~1850–1857', day(null, null, 1850, 4, 1857)), ...event('dayOnly', 5, [['p', 26]], '11.?.1875, крещён 12', day(null, null, 1875)), ...event('none', 2, [['p', 4]], 'пропал'),
    ]);
    const of = (r: string) => eventWording(m, id(r));
    expect(of('full')).toEqual({ text: '9.10.1911, крещён 10.10 (кн. 5)', more: 'связь — гипотеза' });
    expect(of('moved')).toEqual({ text: '08.10.1911', more: '9.10.1911, крещён' });
    expect(of('about').text).toBe('~1810 (56 л. в 1866)');
    expect(of('about2').more).toBe('1810 год');
    expect(of('year').more).toBe('1810.05');
    expect(of('range').text).toBe('1850–1857 примерно');
    expect(of('range2').text).toBe('~1850–1857');
    expect(of('dayOnly').text).toBe('11.?.1875, крещён 12');
    expect(of('none')).toEqual({ text: '', more: 'пропал' });
    expect(lifeWording(m, id('p'))).toBe('9.10.1911, крещён 10.10 (кн. 5)');
    expect(otherEvents(m, id('p'))).toHaveLength(7);
  });

  it('does not take a wedding the couple only witnessed for their own, and keeps the place', async () => {
    const { m, id } = await build([
      ...person('dad', 1, 'Сомов'), ...person('mum', 2, 'Линева'), ...person('girl', 2, 'Сомова'), ...person('groom', 1, 'Ершов'),
      ...event('w1', 3, [['dad', 5], ['mum', 6]]), ...event('w2', 3, [['groom', 5], ['girl', 6], ['dad', 27], ['mum', 27]]),
      { op: 'create', ref: 'pl', table: 'place' }, str('pl', F.PlaceName, 'Тестовка'),
      ...event('b', 1, [['girl', 1], ['dad', 2]], '1901 год, метрика', day(null, null, 1901)), { op: 'set', target: '$b', field: F.EventPlace, value: { kind: 'link', to: '$pl' } } as Edit,
    ]);
    const [pair] = m.pairsOf(id('dad')).filter((x) => x.wife !== null);
    expect(coupleEvents(m, pair!)).toEqual([id('w1')]);
    expect(otherEvents(m, id('dad'))).toEqual([id('w2')]);
    expect(eventWording(m, id('b')).text).toBe('1901 год, метрика · Тестовка');
  });

  it('puts a stepchild with the couple and the word about the parents beside them', async () => {
    const { m, id } = await build([
      ...person('mum', 2, 'Линева'), ...person('dad', 1, 'Сомов'), ...person('step', 1, 'Ершов'), ...person('kid', 2, 'Ершова'), ...person('own', 1, 'Ершов'), ...person('ward', 1, 'Щукин'),
      ...event('b1', 1, [['kid', 1], ['dad', 2], ['mum', 3]], 'Связь с родителями — со слов семьи', day(null, null, 1901)), ...event('b2', 1, [['own', 1], ['step', 2], ['mum', 3]]),
      ...event('a1', 8, [['kid', 9], ['step', 10]]), ...event('a2', 8, [['ward', 9], ['step', 10]]),
    ]);
    const kids = (r: string) => familiesOf(m, id(r)).map((f) => f.children.map((c) => m.givenName(c.person)));
    expect(kids('mum')).toEqual([['kid'], ['own', 'kid']]);
    expect(kids('step').filter((x) => x.length).sort()).toEqual([['own', 'kid'], ['ward']]);
    expect(kids('dad')).toEqual([['kid']]);
    expect(parentsNote(m, id('kid'))).toBe('со слов семьи');
    expect(eventWording(m, id('b1'))).toEqual({ text: '1901', more: '' });
  });

  it('sorts citations into findings, records with their scans, and sources; nothing is lost', async () => {
    const cite = (ref: string, from: string, to: string, pos: string, quote: string): Edit[] => [{ op: 'link', ref, kind: 'source', from: `$${from}`, to: `$${to}` }, ...(pos ? [str(ref, F.CitePosition, pos)] : []), ...(quote ? [str(ref, F.CiteQuote, quote)] : [])];
    const doc = (ref: string, to: string, caption: string, path = `${ref}.jpg`): Edit[] => [{ op: 'create', ref: `d${ref}`, table: 'document', cols: { path } }, { op: 'link', ref, kind: 'document', from: `$d${ref}`, to: `$${to}` }, ...(caption ? [str(ref, F.LinkText, caption)] : [])];
    const source = (ref: string, title: string, comment = ''): Edit[] => [{ op: 'create', ref, table: 'source' }, str(ref, F.SourceTitle, title), ...(comment ? [str(ref, F.SourceComment, comment)] : [])];
    const { m, id } = await build([
      ...person('she', 2, 'Сомова'), ...person('kid', 1, 'Ершов'), ...person('bare', 1, 'Ершов'), ...person('mum', 2, 'Линева'),
      ...event('birth', 1, [['she', 1], ['mum', 3]]), ...event('kidBirth', 1, [['kid', 1], ['she', 3]]),
      ...source('reg', 'Реестр'), ...source('book', 'Расшифровка 1'), ...source('a1', 'A-0001 · Книга 1801 года', 'Шифр: ф. 1\nГде лежит: шкаф\nСодержание: родилась\nи крещена\nНадёжность: высокая'), ...source('plain', 'Мемуары', 'Просто текст'),
      ...cite('c1', 'reg', 'she', 'C-1 · гипотеза', 'Она родилась в 1801\n\nПочему так: по возрасту\n\nОпирается на: A-0001, A-0002'),
      ...cite('c2', 'book', 'birth', 'Рождение и крещение · 1801', 'запись 7'), ...cite('c3', 'book', 'she', 'Рождение родственника · 1805', 'брат'), ...cite('c4', 'book', 'she', 'Рождение родственника · 1805', 'сестра'),
      ...cite('c5', 'book', 'she', 'Крёстный или крёстная · 1820', 'у соседей'), ...cite('c6', 'a1', 'she', '', ''), ...cite('c7', 'plain', 'she', 'с. 5', ''), ...cite('c9', 'plain', 'she', 'с. 9', ''), ...cite('c8', 'plain', 'kidBirth', '', 'о сыне'),
      ...doc('s1', 'birth', 'Рождение и крещение · 1801 · сверена'), ...doc('s2', 'she', 'Рождение родственника · 1805'), ...doc('s3', 'she', 'Рождение родственника · 18055'), ...doc('photo', 'she', ''), ...doc('face', 'bare', ''), ...doc('copy', 'she', 'A-0001'), { op: 'link', ref: 'copy2', kind: 'document', from: '$dcopy', to: '$a1' }, { op: 'link', ref: 'photo2', kind: 'document', from: '$dphoto', to: '$a1' },
    ]);
    const d = dossier(m, id('she'));
    expect(d.claims.map((c) => [c.text, c.why, c.verdict, c.basis])).toEqual([['Она родилась в 1801', 'по возрасту', 'hyp', ['A-0001', 'A-0002']]]);
    expect(d.registers).toBe(true);
    expect(d.records.map((r) => [r.kind, r.label, r.text, r.scans.map((s) => s.caption), r.sharedBy])).toEqual([
      ['self', 'Её рождение и крещение · 1801', 'запись 7', ['сверена'], 1], ['named', 'Она — крёстная (значит, жива в этот год) · 1820', 'у соседей', [], 1],
      ['rel', 'Рождение родственника · 1805', 'брат', [], 1], ['rel', 'Рождение родственника · 1805', 'сестра', [''], 2],
    ]);
    expect(d.sources.map((s) => [s.code, s.title, s.facts, s.summary, s.cites.map((c) => c.place)])).toEqual([['A-0001', 'Книга 1801 года', [['Шифр', 'ф. 1'], ['Надёжность', 'высокая']], 'родилась\nи крещена', ['']], ['', 'Мемуары', [], 'Просто текст', ['с. 5', 'с. 9']]]);
    expect(d.documents.map((l) => m.documentTitle(l.documentId)).sort()).toEqual(['photo.jpg', 's3.jpg']);
    // a quotation from a book without such labels is not a parish register
    expect(dossier(m, id('kid'))).toMatchObject({ registers: false, records: [{ kind: 'self', label: 'Рождение · Мемуары', text: 'о сыне' }] });
    expect([proofOf(m, id('she')), proofOf(m, id('kid')), proofOf(m, id('bare'))]).toEqual(['doc', 'doc', 'none']);
    expect(parentsDoubtful(m, id('she'))).toBe(false);
    m.metaOf(T.Event, id('birth'))!.trust = 3;
    m.metaOf(T.Person, id('she'))!.trust = 6;
    expect([parentsDoubtful(m, id('she')), proofOf(m, id('she'))]).toEqual([true, 'fam']);
    expect(splitCode('Книга · 5')).toEqual(['', 'Книга · 5']);
  });
});
