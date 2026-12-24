import { useEffect } from 'react';
import type { ReactNode } from 'react';
import type { Citation, DocumentLink } from '../../core/atdb/genery-layer.ts';
import { F, T } from '../../model/fields.ts';
import { PairStatus } from '../../model/model.ts';
import type { Model, Pair } from '../../model/model.ts';
import { bridge, docUrl } from '../bridge-client.ts';
import { AiMark, Authors } from './authors.tsx';
import { stamp } from './cards.tsx';
import { PersonPanel } from './person-panel.tsx';
import { useDoc } from './store.tsx';
import type { CardPrefill, Sel } from './store.tsx';
import { Avatar, Btn, Framed, Icon, MenuButton } from './ui.tsx';
import type { MenuItem } from './ui.tsx';

export const isImage = (path: string): boolean => /\.(jpe?g|png|gif|webp|bmp|avif|svg)$/i.test(path);

export function Section({ title, children, actions, count }: { title: string; children: ReactNode; actions?: ReactNode; count?: number }) {
  return <section className="insp"><header><h3>{title}{count ? <small>{count}</small> : null}</h3>{actions}</header>{children}</section>;
}
export function PersonLink({ id, note }: { id: number; note?: ReactNode }) {
  const { m, select } = useDoc();
  return <button className="person-link" onClick={() => select(T.Person, id)}><Avatar m={m} id={id} size={28} /><span><span>{m.fullName(id)}</span><small>{[m.lifeYears(id), note].filter(Boolean).map((x, i) => <span key={i}>{x}</span>)}</small></span></button>;
}
export const ObjLink = ({ table, id, children }: { table: number; id: number; children?: ReactNode }) => { const { m, select } = useDoc(); return <button className="linkish" onClick={() => select(table, id)}>{children ?? m.title(table, id)}</button>; };

const PAIR_TEXT: Record<number, string> = { [PairStatus.Marriage]: 'в браке', [PairStatus.UnoffMarriage]: 'неофициальный брак', [PairStatus.Divorce]: 'в разводе', [PairStatus.UnoffDivorce]: 'разошлись', [PairStatus.BeforeMarriage]: 'помолвка', [PairStatus.Children]: 'есть дети', [PairStatus.Undefined]: '' };
export const pairText = (p: Pair): string => PAIR_TEXT[p.status] ?? '';

/** Prefilled card for a new relative. */
export function relativePrefill(m: Model, id: number, kind: 'father' | 'mother' | 'spouse' | 'son' | 'daughter' | 'brother' | 'sister', pair?: Pair): CardPrefill {
  const g = (p: number | null | undefined) => (p == null ? null : m.guidOf(T.Person, p));
  const sex = m.persons.get(id)?.sex;
  const clan = g2(m, id);
  if (kind === 'father') return { sex: 1, parentOf: { child: g(id)!, which: 'father' }, clan };
  if (kind === 'mother') return { sex: 2, parentOf: { child: g(id)!, which: 'mother' } };
  if (kind === 'spouse') return { sex: sex === 2 ? 1 : 2, spouseOf: g(id)! };
  if (kind === 'son' || kind === 'daughter') {
    const p = pair ?? (m.pairsOf(id).length === 1 ? m.pairsOf(id)[0] : undefined);
    const father = p ? p.husband : sex === 2 ? null : id;
    return { sex: kind === 'son' ? 1 : 2, childOf: { father: g(father), mother: g(p ? p.wife : sex === 2 ? id : null) }, clan: father === null ? null : g2(m, father) };
  }
  return { sex: kind === 'brother' ? 1 : 2, childOf: { father: g(m.father(id)), mother: g(m.mother(id)) }, clan };
}
const g2 = (m: Model, id: number): string | null => { const c = m.link(T.Person, id, F.Clan); return c ? m.guidOf(T.Clan, c.recId) : null; };

export function useRelativeMenu() {
  const { m, show } = useDoc();
  return (id: number): MenuItem[] => {
    const add = (kind: Parameters<typeof relativePrefill>[2], pair?: Pair) => () => show({ kind: 'card', table: T.Person, guid: null, prefill: relativePrefill(m, id, kind, pair) });
    const pairs = m.pairsOf(id).filter((p) => p.husband !== null && p.wife !== null);
    const kids: MenuItem[] = pairs.length > 1
      ? pairs.flatMap((p): MenuItem[] => { const o = m.givenName((p.husband === id ? p.wife : p.husband)!); return [{ label: `Сын (${o})`, run: add('son', p) }, { label: `Дочь (${o})`, run: add('daughter', p) }]; })
      : [{ label: 'Сын', run: add('son') }, { label: 'Дочь', run: add('daughter') }];
    const noParents = m.parents(id).length === 0;
    return [
      { label: 'Отец', run: add('father'), disabled: m.father(id) !== null }, { label: 'Мать', run: add('mother'), disabled: m.mother(id) !== null },
      { label: m.persons.get(id)?.sex === 2 ? 'Муж' : 'Жена', run: add('spouse') }, { line: true, label: '' }, ...kids, { line: true, label: '' },
      { label: 'Брат', run: add('brother'), disabled: noParents }, { label: 'Сестра', run: add('sister'), disabled: noParents },
    ];
  };
}
/** Actions common to every object. */
export function useObjectMenu() {
  const a = useDoc();
  const { m, show, run, select, setRoot, go } = a;
  return (table: number, id: number): MenuItem[] => {
    const meta = m.metaOf(table, id)!;
    const name = m.title(table, id);
    const list: MenuItem[] = [{ label: 'Изменить…', icon: 'edit', run: () => show({ kind: 'card', table, guid: meta.guid }) }];
    if (table === T.Person) list.push(
      { label: 'Показать на древе', icon: 'tree', run: () => { setRoot(id); select(T.Person, id, 'tree'); } },
      { label: 'Кем приходится…', icon: 'link', run: () => show({ kind: 'kinship', a: meta.guid }) },
      { label: 'Роспись предков и потомков', icon: 'reports', run: () => { select(T.Person, id); go('reports'); } });
    if (table === T.Document) { const p = m.layer.documents.find((d) => d.meta.recId === id)!.path; list.push({ label: 'Открыть в другой программе', run: () => void a.attempt(() => bridge.openDocument(p)) }, { label: 'Показать в Finder', run: () => void a.attempt(() => bridge.revealDocument(p)) }); }
    list.push({ label: meta.favorite ? 'Убрать из избранного' : 'В избранное', icon: 'star', run: () => void run(meta.favorite ? 'Убрано из избранного' : 'В избранное', [{ op: 'meta', target: meta.guid, fav: !meta.favorite }]) }, { line: true, label: '' });
    const used = usage(m, table, id);
    list.push({ label: 'Удалить…', icon: 'trash', danger: true, run: () => show({ kind: 'confirm', title: `Удалить «${name}»?`, text: `${used}${used ? ' ' : ''}Удаление можно отменить: ⌘Z.`, ok: 'Удалить', danger: true, run: () => { void run(`Удалено: ${name}`, [{ op: 'delete', target: meta.guid }]).then((r) => { if (r) select(table, null); }); } }) });
    return list;
  };
}
function usage(m: Model, table: number, id: number): string {
  if (table === T.Person) return 'Вместе с человеком пропадут события, где он единственный основной участник: рождение, смерть и подобные. Общие события останутся.';
  const n = m.layer.values.filter((v) => v.kind === 'link' && v.link.recTable === table && v.link.recId === id).length;
  if (table === T.Place) { const kids = m.layer.places.filter((p) => p.parentId === id).length; return n + kids ? `Место указано в записях: ${n}, вложенных мест: ${kids}. В записях место станет пустым, вложенные места останутся и поднимутся на уровень выше.` : ''; }
  if (table === T.Clan) return n ? `Род указан у людей: ${n}. Люди останутся.` : '';
  if (table === T.Source) { const c = m.layer.citations.filter((x) => x.sourceId === id).length; return c ? `На источник ссылаются записи: ${c}. Ссылки пропадут.` : ''; }
  if (table === T.Document) { const c = m.layer.documentLinks.filter((x) => x.documentId === id).length; return `${c ? `Документ привязан к записям: ${c}. ` : ''}Сам файл в папке документов останется.`; }
  return '';
}

export function Inspector() {
  const { m, sel, selId, show, run, trail, select } = useDoc();
  const menu = useObjectMenu();
  const add = useAddMenu();
  useEffect(() => {
    if (!sel) return;
    // menus, dialogs and the search box take Escape for themselves
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog') && !(e.target as Element).closest?.('input, textarea, select')) select(sel.table, null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  if (!sel || selId === null) return null;
  const { table } = sel;
  const meta = m.metaOf(table, selId)!;
  const fields = m.fieldsOf(table, table === T.Event ? m.events.get(selId)!.type : undefined);
  const close = () => select(table, null);
  const stamps = <p className="muted small stamp">Создано {stamp(meta.created)}{meta.edited && meta.edited !== meta.created ? <><br />Изменено {stamp(meta.edited)}</> : null}{meta.trust !== null && meta.trust < 10 ? <><br />Достоверность {meta.trust} из 10</> : null}{meta.conf ? <><br />Конфиденциальность {meta.conf} из 10</> : null}</p>;
  const portrait = (table === T.Person || table === T.Clan) && m.mainPhoto(table, selId);
  return <aside className="inspector" key={sel.guid} aria-label="Подробности">
    <div className="insp-top"><Btn kind="ghost" icon="back" title="Назад" disabled={!trail} onClick={() => trail?.()} /><span className="grow" />
      <MenuButton kind="" icon="plus" label="Добавить" title="Добавить родственника, событие, документ" items={() => add(sel, selId)} /><Btn kind="ghost" icon="edit" title="Изменить" onClick={() => show({ kind: 'card', table, guid: sel.guid })} />
      <button className={`fav ${meta.favorite ? 'on' : ''}`} title={meta.favorite ? 'Убрать из избранного' : 'В избранное'} aria-pressed={meta.favorite} onClick={() => void run(meta.favorite ? 'Убрано из избранного' : 'В избранное', [{ op: 'meta', target: sel.guid, fav: !meta.favorite }])}><Icon name="star" /></button>
      <MenuButton title="Ещё действия" items={() => menu(table, selId)} /><Btn kind="ghost" icon="close" title="Закрыть" onClick={close} /></div>
    <div className="insp-scroll">
      <div className="insp-head"><h2>{table === T.Event ? m.eventTypeName(m.events.get(selId)!.type) : m.title(table, selId)}</h2>{portrait && <Avatar m={m} id={selId} size={64} table={table} />}</div>
      {table === T.Person ? <PersonPanel id={selId} stamp={stamps} /> : <>
        <Facts fields={fields.map((f) => ({ label: f.label, text: m.fieldText(table, selId, f), f })).filter((x) => x.text !== '' && !(table !== T.Event && x.text === m.title(table, selId)))} table={table} id={selId} />
        {table === T.Event && <EventParts id={selId} />}
        {table === T.Place && <PlaceParts id={selId} />}
        {table === T.Clan && <People title="Люди рода" ids={[...m.persons.keys()].filter((p) => m.link(T.Person, p, F.Clan)?.recId === selId)} />}
        {(table === T.Source || table === T.Document || table === T.Task) && <Uses table={table} id={selId} />}
        {table !== T.Document && <Docs owner={sel} id={selId} />}
        {table !== T.Source && <Cites owner={sel} id={selId} />}
        {table !== T.Task && <Tasks owner={sel} id={selId} />}
        {stamps}</>}
      <Authors table={table} id={selId} guid={sel.guid} />
    </div>
  </aside>;
}
export function Facts({ fields, table, id }: { fields: { label: string; text: string; f: { id: number; type: string } }[]; table: number; id: number }) {
  const { m, attempt } = useDoc();
  if (!fields.length) return null;
  return <dl className="facts">{fields.map(({ label, text, f }) => {
    const l = m.link(table, id, f.id);
    return <div key={f.id} className={f.type === 'comment' ? 'long' : ''}><dt>{label}</dt><dd>{l ? <ObjLink table={l.recTable} id={l.recId} /> : f.type === 'url' || f.type === 'email' ? <button className="linkish" onClick={() => void attempt(() => bridge.openExternal(f.type === 'email' ? `mailto:${text}` : text))}>{text}</button> : text}<AiMark guid={m.guidOf(table, id) ?? null} slot={`f:${f.id}`} /></dd></div>;
  })}</dl>;
}
function People({ title, ids }: { title: string; ids: number[] }) {
  return ids.length ? <Section title={title} count={ids.length}>{ids.slice(0, 200).map((i) => <PersonLink key={i} id={i} />)}</Section> : null;
}
/** What can be done with an event of a person. */
export function useEventMenu(person: number) {
  const { m, show, run, select } = useDoc();
  const guid = m.guidOf(T.Person, person)!;
  return (e: number): MenuItem[] => {
    const eg = m.guidOf(T.Event, e)!;
    return [
      { label: 'Изменить…', icon: 'edit', run: () => show({ kind: 'card', table: T.Event, guid: eg }) }, { label: 'Перейти к событию', icon: 'events', run: () => select(T.Event, e) },
      { label: 'Выше в списке', icon: 'up', run: () => void run('Порядок событий', [{ op: 'moveEvent', person: guid, event: eg, dir: -1 }]) }, { label: 'Ниже в списке', icon: 'down', run: () => void run('Порядок событий', [{ op: 'moveEvent', person: guid, event: eg, dir: 1 }]) },
      { label: 'Добавить источник…', icon: 'sources', run: () => show({ kind: 'link', link: 'source', to: { table: T.Event, guid: eg } }) }, { label: 'Привязать документ…', icon: 'documents', run: () => show({ kind: 'link', link: 'document', to: { table: T.Event, guid: eg } }) },
      { line: true, label: '' }, { label: 'Удалить событие', icon: 'trash', danger: true, run: () => void run(`Удалено событие: ${m.eventTypeName(m.events.get(e)!.type)}`, [{ op: 'delete', target: eg }]) },
    ];
  };
}
const shorten = (s: string): string => (s.length > 34 ? `${s.slice(0, 33)}…` : s);
export function useCiteMenu() {
  const { m, show, run, select } = useDoc();
  return (c: Citation): MenuItem[] => [{ label: 'Изменить…', icon: 'edit', run: () => show({ kind: 'card', table: T.Citation, guid: c.meta.guid }) }, { label: `Перейти к источнику: ${shorten(m.sourceTitle(c.sourceId))}`, icon: 'sources', run: () => select(T.Source, c.sourceId) }, { label: 'Убрать ссылку', icon: 'close', danger: true, run: () => void run('Убрана ссылка на источник', [{ op: 'unlink', target: c.meta.guid }]) }];
}
/** Everything that can be added to an object, in one menu. */
function useAddMenu() {
  const { m, show } = useDoc();
  const relatives = useRelativeMenu();
  return (owner: Sel, id: number): MenuItem[] => {
    const link = (label: string, icon: string, kind: 'document' | 'source' | 'task'): MenuItem => ({ label, icon, run: () => show({ kind: 'link', link: kind, to: owner }) });
    return [
      ...(owner.table === T.Person ? [...relatives(id), { line: true, label: '' }, { label: 'Событие…', icon: 'events', run: () => show({ kind: 'card', table: T.Event, guid: null, prefill: { person: m.guidOf(T.Person, id)!, eventType: 5 } }) }] : []),
      ...(owner.table !== T.Document ? [link('Документ…', 'documents', 'document')] : []), ...(owner.table !== T.Source ? [link('Источник…', 'sources', 'source')] : []), ...(owner.table !== T.Task ? [link('Задача…', 'tasks', 'task')] : []),
    ];
  };
}
function EventParts({ id }: { id: number }) {
  const { m } = useDoc();
  return <Section title="Участники" count={m.participants(id).length}>{m.participants(id).map((p) => <PersonLink key={p.meta.recId} id={p.personId} note={[m.roleName(p.roleId, m.persons.get(p.personId)?.sex ?? null).toLowerCase(), m.str(T.Participation, p.meta.recId, F.PartText)].filter(Boolean).join(', ')} />)}</Section>;
}
function PlaceParts({ id }: { id: number }) {
  const { m, show } = useDoc();
  const me = m.layer.places.find((p) => p.meta.recId === id)!;
  const inside = m.layer.places.filter((p) => p.parentId === id);
  const same = me.groupId === null ? [] : m.layer.places.filter((p) => p.groupId === me.groupId && p !== me);
  const events = m.layer.events.filter((e) => m.eventPlace(e.meta.recId) === id);
  const people = [...m.persons.keys()].filter((p) => m.link(T.Person, p, F.Residence)?.recId === id);
  return <>
    {same.length > 0 && <Section title="Другие названия">{same.map((p) => <ObjLink key={p.meta.recId} table={T.Place} id={p.meta.recId} />)}</Section>}
    <Section title="Внутри" count={inside.length} actions={<Btn icon="plus" kind="ghost" title="Добавить место внутри" onClick={() => show({ kind: 'card', table: T.Place, guid: null, prefill: { parentPlace: me.meta.guid } })} />}>{inside.map((p) => <ObjLink key={p.meta.recId} table={T.Place} id={p.meta.recId}>{m.str(T.Place, p.meta.recId, F.PlaceName)}</ObjLink>)}</Section>
    <People title="Живут здесь" ids={people} />
    {events.length > 0 && <Section title="События" count={events.length}>{events.slice(0, 200).map((e) => <EventLine key={e.meta.recId} id={e.meta.recId} />)}</Section>}
  </>;
}
export function EventLine({ id }: { id: number }) {
  const { m, select } = useDoc();
  return <button className="event" onClick={() => select(T.Event, id)}><b>{m.eventTitle(id)}</b><span className="muted">{m.participants(id).slice(0, 3).map((p) => m.fullName(p.personId)).join(', ')}</span></button>;
}
/** What a source, document or task is attached to. */
function Uses({ table, id }: { table: number; id: number }) {
  const { m, run, show } = useDoc();
  const links = table === T.Source ? m.layer.citations.filter((l) => l.sourceId === id) : table === T.Document ? m.layer.documentLinks.filter((l) => l.documentId === id) : m.layer.taskLinks.filter((l) => l.taskId === id);
  const doc = table === T.Document ? m.layer.documents.find((d) => d.meta.recId === id)! : null;
  return <>
    {doc && <DocThumb id={id} big />}
    <Section title="Где используется" count={links.length}>{links.map((l) => <div className="use" key={l.meta.recId}><div>
      <ObjLink table={l.target.recTable} id={l.target.recId}>{l.target.recTable === T.Event ? `${m.eventTitle(l.target.recId)}: ${m.participants(l.target.recId).slice(0, 2).map((p) => m.fullName(p.personId)).join(', ')}` : m.title(l.target.recTable, l.target.recId)}</ObjLink>
      <small>{table === T.Source ? m.str(T.Citation, l.meta.recId, F.CitePosition) : table === T.Document ? m.str(T.DocumentLink, l.meta.recId, F.LinkText) : m.str(T.TaskLink, l.meta.recId, F.TaskLinkText)}</small></div>
      <MenuButton title="Действия со связью" items={[{ label: 'Изменить…', icon: 'edit', run: () => show({ kind: 'card', table: l.meta.recTable, guid: l.meta.guid }) }, { label: 'Убрать связь', icon: 'close', danger: true, run: () => void run('Убрана связь', [{ op: 'unlink', target: l.meta.guid }]) }]} /></div>)}</Section>
  </>;
}
export function DocThumb({ id, link, big, size = 84 }: { id: number; link?: DocumentLink; big?: boolean; size?: number }) {
  const { m, doc, show, attempt } = useDoc();
  const d = m.layer.documents.find((x) => x.meta.recId === id)!;
  const missing = doc.missingFiles.includes(d.path) && !doc.previews.includes(d.path);
  const image = isImage(d.path) && !missing;
  const open = () => { if (missing) return; if (isImage(d.path) || /\.pdf$/i.test(d.path)) show({ kind: 'viewer', doc: id, ...(link ? { link: link.meta.guid } : {}) }); else void attempt(() => bridge.openDocument(d.path)); };
  return <button className={`thumb ${big ? 'big' : ''} ${missing ? 'missing' : ''}`} onClick={open} title={missing ? `Файл не найден: ${d.path}` : m.documentTitle(id)}>
    {image ? big ? <img src={docUrl(d.path)} alt={m.documentTitle(id)} loading="lazy" /> : <span className="thumb-pic" style={{ width: size, height: size }}><Framed src={docUrl(d.path)} frame={link?.frame ?? null} size={size} /></span> : <span className="thumb-pic file" style={{ width: big ? undefined : size, height: size }}>{missing ? 'нет файла' : (d.path.split('.').at(-1) ?? '').slice(0, 5)}</span>}
    {!big && <small>{(link && m.str(T.DocumentLink, link.meta.recId, F.LinkText)) || m.documentTitle(id)}</small>}
  </button>;
}
/** A linked document with its menu; `file` draws it as a button in a row. */
export function DocItem({ link: l, file }: { link: DocumentLink; file?: boolean }) {
  const { m, show, attempt, doc } = useDoc();
  const d = m.layer.documents.find((x) => x.meta.recId === l.documentId)!;
  const missing = doc.missingFiles.includes(d.path) && !doc.previews.includes(d.path);
  return <div className={file ? 'doc-file' : l.isMain ? 'main' : ''}>{file ? <button className="scan-file" disabled={missing} title={d.path} onClick={() => (isImage(d.path) || /\.pdf$/i.test(d.path) ? show({ kind: 'viewer', doc: d.meta.recId, link: l.meta.guid }) : void attempt(() => bridge.openDocument(d.path)))}>{missing ? 'Файл не найден' : 'Открыть файл'}: {d.path.split(/[\\/]/).at(-1)}</button> : <DocThumb id={l.documentId} link={l} />}
    <DocMenu link={l} /></div>;
}
export function DocMenu({ link: l }: { link: DocumentLink }) {
  const { m, show, run } = useDoc();
  const { recTable } = l.target;
  const d = m.layer.documents.find((x) => x.meta.recId === l.documentId)!;
  return <MenuButton title="Действия с документом" items={[
      ...(recTable === T.Person || recTable === T.Clan ? [{ label: l.isMain ? 'Не главное фото' : recTable === T.Clan ? 'Сделать гербом' : 'Сделать главным фото', icon: 'star', run: () => void run(l.isMain ? 'Снято главное фото' : 'Выбрано главное фото', [{ op: 'mainPhoto', target: l.meta.guid, main: !l.isMain }]) }] : []),
      { label: 'Выделить фрагмент…', icon: 'frame', run: () => show({ kind: 'viewer', doc: l.documentId, link: l.meta.guid }), disabled: !isImage(d.path) },
      { label: 'Подпись…', icon: 'edit', run: () => show({ kind: 'card', table: T.DocumentLink, guid: l.meta.guid }) }, { label: 'Перейти к документу', icon: 'documents', run: () => show({ kind: 'viewer', doc: l.documentId }) },
      { line: true, label: '' }, { label: 'Отвязать', icon: 'close', danger: true, run: () => void run('Документ отвязан', [{ op: 'unlink', target: l.meta.guid }]) }]} />;
}
function Docs({ owner, id }: { owner: Sel; id: number }) {
  const { m, show } = useDoc();
  const list = m.documentsOf(owner.table, id);
  return <Section title="Документы" count={list.length} actions={<Btn icon="plus" kind="ghost" title="Добавить документ" onClick={() => show({ kind: 'link', link: 'document', to: owner })} />}><div className="thumbs">{list.map((l) => <DocItem key={l.meta.recId} link={l} />)}</div></Section>;
}
function Cites({ owner, id }: { owner: Sel; id: number }) {
  const { m, show } = useDoc();
  const menu = useCiteMenu();
  const list = m.citationsOf(owner.table, id);
  return <Section title="Источники" count={list.length} actions={<Btn icon="plus" kind="ghost" title="Добавить источник" onClick={() => show({ kind: 'link', link: 'source', to: owner })} />}>
    {list.map((c) => <div className="use" key={c.meta.recId}><div><ObjLink table={T.Source} id={c.sourceId} /><small>{m.str(T.Citation, c.meta.recId, F.CitePosition)}</small>{m.str(T.Citation, c.meta.recId, F.CiteQuote) && <blockquote>{m.str(T.Citation, c.meta.recId, F.CiteQuote)}</blockquote>}</div>
      <MenuButton title="Действия со ссылкой" items={() => menu(c)} /></div>)}</Section>;
}
export function Tasks({ owner, id, quiet }: { owner: Sel; id: number; quiet?: boolean }) {
  const { m, show, run } = useDoc();
  const list = m.tasksOf(owner.table, id);
  if (quiet && list.length === 0) return null;
  return <Section title="Задачи" count={list.length} actions={<Btn icon="plus" kind="ghost" title="Добавить задачу" onClick={() => show({ kind: 'link', link: 'task', to: owner })} />}>
    {list.map((t) => { const g = m.guidOf(T.Task, t.taskId)!; const done = !!m.num(T.Task, t.taskId, F.TaskDone); return <div className={`use ${done ? 'done' : ''}`} key={t.meta.recId}><input type="checkbox" aria-label="Выполнено" checked={done} onChange={() => void run(done ? 'Задача снова открыта' : 'Задача выполнена', [{ op: 'set', target: g, field: F.TaskDone, value: done ? null : { kind: 'num', num: 1 } }])} /><div><ObjLink table={T.Task} id={t.taskId} /><small>{m.dateText(T.Task, t.taskId, F.TaskDue)}</small></div><Btn icon="close" kind="ghost" title="Отвязать задачу" onClick={() => void run('Задача отвязана', [{ op: 'unlink', target: t.meta.guid }])} /></div>; })}</Section>;
}
