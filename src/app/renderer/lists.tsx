import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { F, T } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { normalize } from '../../model/search.ts';
import { DocThumb, useObjectMenu } from './inspector.tsx';
import { FilterButton } from './filters-ui.tsx';
import { useApp, useDoc } from './store.tsx';
import { Avatar, Btn, DataTable, Empty, Icon, MenuButton, Segmented } from './ui.tsx';
import type { Column } from './ui.tsx';

const ADD: Record<number, string> = { [T.Person]: 'Человек', [T.Event]: 'Событие', [T.Place]: 'Место', [T.Source]: 'Источник', [T.Document]: 'Документы', [T.Clan]: 'Род', [T.Task]: 'Задача' };
const sortOf = (m: Model, table: number, id: number, field: number): number | null => { const s = m.dateValue(table, id, field)?.sort; return s ? (s[0] ?? null) : null; };

export function columnsFor(m: Model, table: number): Column<number>[] {
  const c = (key: string, title: string, width: number, text: (id: number) => string, extra: Partial<Column<number>> = {}): Column<number> => ({ key, title, width, text, ...extra });
  const count = (key: string, title: string, map: Map<number, number>): Column<number> => c(key, title, 90, (id) => String(map.get(id) ?? ''), { sort: (id) => map.get(id) ?? 0, align: 'right' });
  const tally = (ids: Iterable<number>) => { const r = new Map<number, number>(); for (const i of ids) r.set(i, (r.get(i) ?? 0) + 1); return r; };
  const field = (id: number, width = 150): Column<number> => { const f = m.fields.find((x) => x.id === id)!; return c(`f${id}`, f.label, width, (r) => m.fieldText(table, r, f), f.type === 'date' ? { sort: (r) => sortOf(m, table, r, id) } : f.type === 'int' || f.type === 'real' ? { sort: (r) => m.num(table, r, id) } : {}); };
  const extra = (used: number[]) => m.fieldsOf(table).filter((f) => !used.includes(f.id) && f.eventType === undefined).map((f) => field(f.id));
  const common = [c('edited', 'Изменено', 140, (id) => m.metaOf(table, id)?.edited ?? m.metaOf(table, id)?.created ?? ''), c('trust', 'Достоверность', 110, (id) => String(m.metaOf(table, id)?.trust ?? 10), { sort: (id) => m.metaOf(table, id)?.trust ?? 10, align: 'right' })];
  if (table === T.Person) {
    const ev = (key: string, title: string, get: (p: number) => number | null): Column<number>[] => [
      c(key, title, 170, (p) => { const e = get(p); return e === null ? '' : m.dateText(T.Event, e, F.EventDate); }, { sort: (p) => { const e = get(p); return e === null ? null : sortOf(m, T.Event, e, F.EventDate); } }),
      c(`${key}Place`, `Место ${key === 'birth' ? 'рождения' : 'смерти'}`, 220, (p) => { const e = get(p); const pl = e === null ? null : m.eventPlace(e); return pl === null ? '' : m.placeName(pl); }),
    ];
    return [
      c('name', 'Фамилия, имя, отчество', 330, (p) => m.fullName(p), { cell: (p) => <span className="cell-name"><Avatar m={m} id={p} size={24} />{m.fullName(p)}{m.metaOf(T.Person, p)!.favorite && <span className="starred">★</span>}</span> }),
      ...ev('birth', 'Рождение', (p) => m.birthEvent(p)), ...ev('death', 'Смерть', (p) => m.deathEvent(p)),
      c('father', 'Отец', 200, (p) => (m.father(p) === null ? '' : m.fullName(m.father(p)!))), c('mother', 'Мать', 200, (p) => (m.mother(p) === null ? '' : m.fullName(m.mother(p)!))),
      c('spouses', 'Супруги', 220, (p) => m.spouses(p).map((s) => m.fullName(s.person)).join('; ')), c('children', 'Детей', 80, (p) => String(m.children(p).length || ''), { sort: (p) => m.children(p).length, align: 'right' }),
      c('sex', 'Пол', 60, (p) => ({ 1: 'М', 2: 'Ж' })[m.persons.get(p)!.sex ?? 0] ?? ''), ...m.fieldsOf(T.Person).map((f) => field(f.id)), ...common];
  }
  if (table === T.Event) return [
    c('type', 'Событие', 180, (e) => m.eventTypeName(m.events.get(e)!.type)), field(F.EventDate, 180),
    c('who', 'Участники', 380, (e) => m.participants(e).map((p) => m.fullName(p.personId)).join('; ')), c('place', 'Место', 260, (e) => { const p = m.eventPlace(e); return p === null ? '' : m.placeName(p); }), field(F.EventComment, 240), ...common];
  if (table === T.Source) return [field(F.SourceTitle, 420), c('kind', 'Вид', 100, (s) => ['Книга', 'Устный', 'Сайт'][m.layer.sources.find((x) => x.meta.recId === s)?.sourceType ?? 0] ?? ''), count('uses', 'Ссылок', tally(m.layer.citations.map((x) => x.sourceId))), ...extra([F.SourceTitle]), ...common];
  if (table === T.Clan) { const n = tally([...m.persons.keys()].map((p) => m.link(T.Person, p, F.Clan)?.recId).filter((x): x is number => x !== undefined)); return [c('name', 'Род', 260, (x) => m.clanName(x)), count('people', 'Людей', n), ...extra([F.ClanName]), ...common]; }
  if (table === T.Task) return [field(F.TaskTitle, 340), field(F.TaskDue, 140), field(F.TaskState, 200), c('done', 'Выполнено', 100, (t) => (m.num(T.Task, t, F.TaskDone) ? 'да' : '')), c('about', 'К чему относится', 300, (t) => m.layer.taskLinks.filter((l) => l.taskId === t).map((l) => m.title(l.target.recTable, l.target.recId)).join('; ')), field(F.TaskComment, 240), ...common];
  if (table === T.Document) return [c('title', 'Описание', 320, (d) => m.documentTitle(d)), field(F.DocDate, 140), field(F.DocType, 120), field(F.DocPlace, 200), c('path', 'Файл', 280, (d) => m.layer.documents.find((x) => x.meta.recId === d)!.path), count('uses', 'Привязок', tally(m.layer.documentLinks.map((x) => x.documentId))), field(F.DocComment, 220), ...common];
  return [c('name', 'Место', 360, (p) => m.placeName(p)), count('events', 'Событий', tally(m.layer.events.map((e) => m.eventPlace(e.meta.recId)).filter((x): x is number => x !== null))), ...extra([]), ...common];
}
export const DEFAULT_COLS: Record<number, string[]> = {
  [T.Person]: ['name', 'birth', 'birthPlace', 'death', 'father', 'mother'], [T.Event]: ['type', `f${F.EventDate}`, 'who', 'place'], [T.Source]: [`f${F.SourceTitle}`, 'kind', 'uses', `f${F.SourceComment}`],
  [T.Clan]: ['name', 'people', `f${F.ClanComment}`], [T.Task]: [`f${F.TaskTitle}`, `f${F.TaskDue}`, 'done', 'about'], [T.Document]: ['title', `f${F.DocDate}`, 'path', 'uses'], [T.Place]: ['name', 'events', `f${F.PlaceCoords}`],
};

export function useAdd() {
  const { show } = useApp();
  return (table: number) => show({ kind: 'card', table, guid: null });
}
/** Search box of a section; Cmd+F focuses it. */
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { const h = () => { ref.current?.focus(); ref.current?.select(); }; window.addEventListener('rodoslov:find', h); return () => window.removeEventListener('rodoslov:find', h); }, []);
  return <span className="search"><Icon name="search" size={15} /><input ref={ref} type="search" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { onChange(''); e.currentTarget.blur(); } }} /></span>;
}
export function Toolbar({ title, count, children }: { title: string; count?: string; children?: ReactNode }) {
  return <div className="toolbar"><h1>{title}{count !== undefined && <small>{count}</small>}</h1><span className="grow" />{children}</div>;
}

export function ListSection({ table, title }: { table: number; title: string }) {
  const { m, selId, sel, select, show, setting, setSetting, filtered } = useDoc();
  const add = useAdd();
  const menu = useObjectMenu();
  const [q, setQ] = useState('');
  const query = useDeferredValue(q);
  const [mode, setMode] = [setting(`mode${table}`, table === T.Place ? 'tree' : table === T.Document ? 'grid' : 'table'), (v: string) => setSetting(`mode${table}`, v)];
  const all = useMemo(() => columnsFor(m, table), [m, table]);
  const shown = setting<string[]>(`cols${table}`, DEFAULT_COLS[table]!);
  const columns = useMemo(() => shown.map((k) => all.find((c) => c.key === k)).filter((c): c is Column<number> => !!c), [all, shown]);
  const sort = setting<{ key: string; desc: boolean } | null>(`sort${table}`, { key: DEFAULT_COLS[table]![0]!, desc: false });
  const ids = useMemo(() => {
    const src = { [T.Person]: m.layer.persons, [T.Event]: m.layer.events, [T.Place]: m.layer.places, [T.Source]: m.layer.sources, [T.Document]: m.layer.documents, [T.Clan]: m.layer.clans, [T.Task]: m.layer.tasks }[table]!;
    return src.map((x) => x.meta.recId);
  }, [m, table]);
  const text = useMemo(() => {
    const first = all.slice(0, table === T.Person ? 9 : 6);
    return new Map(ids.map((id) => [id, normalize(first.map((c) => c.text(id)).join(' '))]));
  }, [all, ids, table]);
  const rows = useMemo(() => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    return ids.filter((id) => (table !== T.Person || !filtered || filtered.has(id)) && words.every((w) => text.get(id)!.includes(w)));
  }, [ids, text, query, filtered, table]);
  const selected = sel?.table === table ? selId : null;
  // a picture chosen elsewhere or just added comes into sight; one under the pointer stays put
  const gallery = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const [box, on] = [gallery.current, gallery.current?.querySelector('.tile.on')];
    if (!box || !on) return;
    const [b, t] = [box.getBoundingClientRect(), on.getBoundingClientRect()];
    if (t.bottom <= b.top + 20 || t.top >= b.bottom - 20) on.scrollIntoView({ block: 'center' });
  }, [selected, mode]);
  const guid = (id: number) => m.guidOf(table, id)!;
  const open = (id: number) => (table === T.Document ? show({ kind: 'viewer', doc: id }) : show({ kind: 'card', table, guid: guid(id) }));
  const count = rows.length === ids.length ? String(ids.length) : `${rows.length} из ${ids.length}`;
  return <main className="section">
    <Toolbar title={title} count={count}>
      <SearchBox value={q} onChange={setQ} placeholder="Поиск в списке" />
      {table === T.Person && <FilterButton />}
      {(table === T.Place || table === T.Document) && <Segmented label="Вид" value={mode} options={[table === T.Place ? ['tree', 'Дерево'] : ['grid', 'Галерея'], ['table', 'Таблица']]} onChange={setMode} />}
      {mode === 'table' && <MenuButton icon="columns" title="Колонки таблицы" items={[...all.map((c) => ({ label: c.title, checked: shown.includes(c.key), run: () => setSetting(`cols${table}`, shown.includes(c.key) ? (shown.length > 1 ? shown.filter((k) => k !== c.key) : shown) : [...shown, c.key]) })), { line: true, label: '' }, { label: 'Как было', run: () => setSetting(`cols${table}`, DEFAULT_COLS[table]) }]} />}
      <Btn icon="plus" kind="primary" onClick={() => add(table)}>{ADD[table]}</Btn>
    </Toolbar>
    {mode === 'tree' && table === T.Place ? <PlaceTree rows={rows} searching={query !== ''} />
      : mode === 'grid' && table === T.Document ? <div className="gallery" ref={gallery}>{rows.length === 0 && <Empty title={query ? 'Ничего не нашлось' : 'Документов пока нет'}><p className="muted">Добавьте сканы, фотографии или PDF.</p></Empty>}{rows.map((id) => <div key={id} className={`tile ${id === selected ? 'on' : ''}`} onMouseDown={() => select(T.Document, id)}><DocThumb id={id} size={150} /></div>)}</div>
        : <DataTable rows={rows} columns={columns} keyOf={(id) => id} selected={selected} onSelect={(id) => select(table, id)} onOpen={open} sort={sort} onSort={(s) => setSetting(`sort${table}`, s)} onContext={(id) => menu(table, id)}
          empty={<Empty title={query || (table === T.Person && filtered) ? 'Ничего не нашлось' : 'Здесь пока пусто'}>{!query && <Btn icon="plus" onClick={() => add(table)}>{ADD[table]}</Btn>}</Empty>} />}
  </main>;
}

function PlaceTree({ rows, searching }: { rows: number[]; searching: boolean }) {
  const { m, selId, select, show } = useDoc();
  const [closed, setClosed] = useState<ReadonlySet<number>>(new Set());
  const tree = useMemo(() => {
    const keep = new Set<number>();
    const parent = new Map(m.layer.places.map((p) => [p.meta.recId, p.parentId]));
    for (const r of rows) for (let p: number | null = r; p !== null && !keep.has(p); p = parent.get(p) ?? null) keep.add(p);
    const kids = new Map<number | null, number[]>();
    for (const p of m.layer.places) if (keep.has(p.meta.recId)) { const k = kids.get(p.parentId) ?? []; k.push(p.meta.recId); kids.set(p.parentId, k); }
    const name = (id: number) => m.str(T.Place, id, F.PlaceName);
    for (const k of kids.values()) k.sort((a, b) => name(a).localeCompare(name(b), 'ru'));
    return kids;
  }, [m, rows]);
  const uses = useMemo(() => { const r = new Map<number, number>(); for (const e of m.layer.events) { const p = m.eventPlace(e.meta.recId); if (p !== null) r.set(p, (r.get(p) ?? 0) + 1); } return r; }, [m]);
  const draw = (parent: number | null, depth: number): ReactNode => (tree.get(parent) ?? []).map((id) => {
    const has = tree.has(id);
    const open = searching || !closed.has(id);
    return <li key={id} role="treeitem" aria-expanded={has ? open : undefined}><div className={`place ${id === selId ? 'on' : ''}`} style={{ paddingLeft: 12 + depth * 20 }} onMouseDown={() => select(T.Place, id)} onDoubleClick={() => show({ kind: 'card', table: T.Place, guid: m.guidOf(T.Place, id)! })}>
      <button className="twist" aria-label={open ? 'Свернуть' : 'Развернуть'} style={{ visibility: has ? 'visible' : 'hidden' }} onClick={() => { const n = new Set(closed); if (n.has(id)) n.delete(id); else n.add(id); setClosed(n); }}><Icon name={open ? 'down' : 'right'} size={13} /></button>
      {m.str(T.Place, id, F.PlaceName) || 'Без названия'}<small>{uses.get(id) ? `событий: ${uses.get(id)}` : ''}</small></div>{has && open && <ul role="group">{draw(id, depth + 1)}</ul>}</li>;
  });
  return <div className="places">{rows.length ? <ul role="tree">{draw(null, 0)}</ul> : <Empty title={searching ? 'Ничего не нашлось' : 'Мест пока нет'} />}</div>;
}
