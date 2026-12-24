import type { ReactNode } from 'react';
import type { DocumentLink } from '../../core/atdb/genery-layer.ts';
import { AiMark } from './authors.tsx';
import { coupleEvents, dossier, eventWording, lifeWording, otherEvents, familiesOf, parentsNote, proofOf } from '../../model/dossier.ts';
import type { SourceCard, SourceRecord } from '../../model/dossier.ts';
import { F, T } from '../../model/fields.ts';
import type { Pair } from '../../model/model.ts';
import { docUrl } from '../bridge-client.ts';
import { DocItem, DocMenu, Facts, isImage, ObjLink, pairText, Tasks, useCiteMenu, useEventMenu } from './inspector.tsx';
import { useDoc } from './store.tsx';
import { MenuButton } from './ui.tsx';

const PROOF = { doc: 'подтверждено документами', fam: 'со слов семьи', hyp: 'гипотеза', none: 'источники не указаны' };

function Card({ title, note, children, ev }: { title: string; note?: ReactNode; children: ReactNode; ev?: boolean }) {
  return <section className={`insp ${ev ? 'ev' : ''}`}><h3>{title}{note ? <em>{note}</em> : null}</h3>{children}</section>;
}
/** `event` is the birth or adoption on whose place in the list the order of children depends. */
function Relative({ id, note, event, person }: { id: number; note?: string | null; event?: number; person?: number }) {
  const { m, select } = useDoc();
  const menu = useEventMenu(person ?? id);
  const small = [lifeWording(m, id), note].filter(Boolean).join(' · ');
  const link = <button className={`plink ${proofOf(m, id)}`} onClick={() => select(T.Person, id)}>{m.fullName(id)}{small && <small>{small}</small>}</button>;
  if (event === undefined || !m.eventsOf(person ?? id).some((x) => x.eventId === event)) return link;
  return <div className="child">{link}<MenuButton title={`Действия с событием: ${m.eventTitle(event)}`} items={() => menu(event)} /></div>;
}
/** «**bold**» and «`file`» of transcriptions. */
function Marked({ text }: { text: string }) {
  return <>{text.split(/(\*\*.+?\*\*|`[^`]+`)/).map((x, i) => (i % 2 === 0 ? x : x.startsWith('**') ? <b key={i}>{x.slice(2, -2)}</b> : <span key={i} className="fn">{x.slice(1, -1)}</span>))}</>;
}
function EventRow({ id, person, label }: { id: number | null; person: number; label: string }) {
  const { m, show } = useDoc();
  const menu = useEventMenu(person);
  if (id === null) return <div><dt>{label}</dt><dd>—</dd></div>;
  const { text, more } = eventWording(m, id);
  const others = m.participants(id).filter((x) => x.personId !== person && ![2, 3].includes(x.roleId)).map((x) => `${m.roleName(x.roleId, m.persons.get(x.personId)?.sex ?? null).toLowerCase()}: ${m.fullName(x.personId)}`);
  return <div className="event-row"><dt>{label}</dt><dd><button className="event" title="Открыть событие" onClick={() => show({ kind: 'card', table: T.Event, guid: m.guidOf(T.Event, id)! })}>{text || (more ? '' : 'без даты')}<AiMark guid={m.guidOf(T.Event, id) ?? null} slot={`f:${F.EventDate}`} />
    {[more, others.join('; ')].filter(Boolean).map((x, i) => <span key={i} className="muted small">{x}</span>)}</button><MenuButton title="Действия с событием" items={() => menu(id)} /></dd></div>;
}
function Couple({ pair, person }: { pair: Pair; person: number }) {
  const { m } = useDoc();
  const menu = useEventMenu(person);
  const other = pair.husband === person ? pair.wife : pair.husband;
  if (other === null && pair.children.length === 0) return null;
  const events = coupleEvents(m, pair);
  const words = events.map((e) => {
    const type = m.events.get(e)!.type;
    const { text, more } = eventWording(m, e);
    const guests = m.participants(e).filter((x) => x.personId !== pair.husband && x.personId !== pair.wife).map((x) => `${m.roleName(x.roleId, m.persons.get(x.personId)?.sex ?? null).toLowerCase()} ${m.fullName(x.personId)}`);
    const all = [text, ...more.split('\n'), ...guests].filter(Boolean).join(', ');
    return { e, text: type === 3 ? all : `${m.eventTypeName(type).toLowerCase()} ${all}`.trim() };
  });
  // the wedding's own words may already tell about the divorce
  const said = words.filter((x, i) => x.text && !words.some((y, j) => j < i && y.text.includes(x.text)));
  return <Card title={other !== null ? 'Супруг(а) и дети' : 'Дети'} note={said.map((x) => x.text).join('; ') || (other === null ? '' : pairText(pair))}>
    {events.length > 0 && <div className="corner">{events.map((e) => <MenuButton key={e} title={`Действия с событием: ${m.eventTitle(e)}`} items={() => menu(e)} />)}</div>}
    {other !== null && <Relative id={other} />}
    <div className="kids">{pair.children.length ? pair.children.map((c) => <Relative key={`${c.person}-${c.event}`} id={c.person} note={c.adopted ? 'усыновление' : null} event={c.event} person={person} />) : <p className="none">не найдено</p>}</div>
  </Card>;
}

const frameName = (title: string): string => {
  const sheet = /Л\.([\dоб-]+)/.exec(title), shot = /-(\d{4})\.\w+$/.exec(title), file = /Д\.(\d+[а-я]?)/.exec(title) ?? /-1-(\d+)-/.exec(title);
  return [file && `д. ${file[1]}`, sheet ? `л. ${sheet[1]}` : shot ? `кадр ${shot[1]}` : ''].filter(Boolean).join(', ') || title;
};
/** Whole pages of a register are buttons, cuttings are pictures, everything else is a file to open. */
function Scans({ list }: { list: readonly { link: DocumentLink; caption: string }[] }) {
  const { m, doc, show } = useDoc();
  const view = (l: DocumentLink) => show({ kind: 'viewer', doc: l.documentId, link: l.meta.guid });
  const items = list.map((x) => { const path = m.layer.documents.find((d) => d.meta.recId === x.link.documentId)!.path; return { ...x, path, title: m.documentTitle(x.link.documentId), there: !doc.missingFiles.includes(path) || doc.previews.includes(path) }; });
  const whole = items.filter((x) => x.title.startsWith('Полный кадр') || !isImage(x.path) || !x.there);
  const cut = items.filter((x) => !whole.includes(x));
  return <>
    {cut.length > 0 && <div className="cuts">{cut.map((x) => <figure key={x.link.meta.recId}><button onClick={() => view(x.link)} title={x.title}><img src={docUrl(x.path)} alt={x.title} loading="lazy" /></button><DocMenu link={x.link} />
      <figcaption>{x.title.startsWith('Вырезка') ? (x.caption ? `вырезка ${x.caption}` : 'вырезка со сканом не сверялась') : x.caption || x.title}</figcaption></figure>)}</div>}
    {whole.length > 0 && <div className="docs">{whole.map((x) => (x.title.startsWith('Полный кадр') && x.there ? <div key={x.link.meta.recId} className="doc-file"><button className="scan-file" title={x.path} onClick={() => view(x.link)}>Полный кадр архива · {frameName(x.title.replace(/^Полный кадр · /, ''))}</button><DocMenu link={x.link} /></div> : <DocItem key={x.link.meta.recId} link={x.link} file />))}</div>}
  </>;
}
function Record({ r, registers }: { r: SourceRecord; registers: boolean }) {
  const { m } = useDoc();
  const cite = useCiteMenu();
  const [line = '', ...rest] = r.text.split('\n');
  const first = line.replace(/^\s*(\d+\.|-|#+)\s+/, '');
  const long = first.length > 140;
  const more = (long ? [first, ...rest] : rest).join('\n').trim();
  const source = m.sourceTitle(r.cite.sourceId);
  return <details className={`rec ${r.kind}`} open={r.kind === 'self'}><summary><span className="what">{r.label}</span><span className={long ? 'short' : ''}><Marked text={long ? `${first.slice(0, 139)}…` : first} /></span></summary>
    {more && <div className="rtext"><Marked text={more} /></div>}
    {r.sharedBy > 1 && r.scans.length > 0 && <p className="hint">Сканы относятся к одной из записей «{r.label}», их здесь {r.sharedBy}.</p>}
    <Scans list={r.scans} />
    {registers && r.scans.length === 0 && <p className="none">скана к этой записи нет</p>}
    <div className="docs"><ObjLink table={T.Source} id={r.cite.sourceId}>{source.startsWith('Расшифровка') ? 'расшифровка целиком' : source}</ObjLink><MenuButton title="Действия со ссылкой" items={() => cite(r.cite)} /></div>
  </details>;
}
function Source({ s }: { s: SourceCard }) {
  const cite = useCiteMenu();
  return <details className="art" id={`src-${s.source}`}><summary>{s.code && <b>{s.code} </b>}{s.title}</summary>
    {s.cites.map(({ cite: c, place }) => (place || s.cites.length > 1) && <div className="cited" key={c.meta.recId}><span>{place || 'без указания места'}</span><MenuButton title="Действия со ссылкой" items={() => cite(c)} /></div>)}
    {s.facts.length > 0 && <dl className="facts">{s.facts.map(([l, x]) => <div key={l}><dt>{l}</dt><dd>{x}</dd></div>)}</dl>}
    <Scans list={s.documents.map((link) => ({ link, caption: '' }))} />
    {s.summary && <p className="sum">{s.summary}</p>}
    <div className="docs"><ObjLink table={T.Source} id={s.source}>источник целиком</ObjLink>{s.cites.length === 1 && !s.cites[0]!.place && <MenuButton title="Действия со ссылкой" items={() => cite(s.cites[0]!.cite)} />}</div>
  </details>;
}
const openSource = (id: number): void => {
  const d = document.getElementById(`src-${id}`) as HTMLDetailsElement | null;
  if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
};

/** The person in the same order as on the family page: dates, parents, families, then what it all rests on. */
export function PersonPanel({ id, stamp }: { id: number; stamp: ReactNode }) {
  const { m, root, select } = useDoc();
  const cite = useCiteMenu();
  const proof = proofOf(m, id);
  const parents = m.parentPairsOf(id).flatMap(({ pair, child }) => [pair.husband, pair.wife].filter((x): x is number => x !== null).map((p) => ({ p, adopted: child.adopted })));
  const { claims, records, registers, sources, documents } = dossier(m, id);
  const NAMES: readonly number[] = [F.Surname, F.Name, F.Patronymic, F.BirthSurname, F.PersonComment];
  const fields = m.fieldsOf(T.Person).filter((f) => !NAMES.includes(f.id)).map((f) => ({ label: f.label, text: m.fieldText(T.Person, id, f), f })).filter((x) => x.text !== '');
  const notes = m.str(T.Person, id, F.PersonComment);
  const siblings = m.siblings(id);
  const half = (s: number): string => (m.father(s) === m.father(id) && m.father(id) !== null ? 'по отцу' : 'по матери');
  const basis = (code: string): ReactNode => {
    const here = sources.find((s) => s.code === code);
    if (here) return <button className="linkish" onClick={() => openSource(here.source)}>{code}</button>;
    const far = m.layer.sources.find((s) => m.sourceTitle(s.meta.recId).startsWith(`${code} · `));
    return far ? <button className="linkish" onClick={() => select(T.Source, far.meta.recId)}>{code}</button> : code;
  };
  return <>
    <div className="meta">{id === root && <span className="proof you">главный человек</span>}<span className={`proof ${proof}`}>{PROOF[proof]}</span></div>
    <Card title="Даты"><dl className="facts"><EventRow id={m.birthEvent(id)} person={id} label="Рождение" /><EventRow id={m.deathEvent(id)} person={id} label="Смерть" />
      {otherEvents(m, id).map((e) => { const role = m.eventsOf(id).find((x) => x.eventId === e)!.roleId; const name = m.eventTypeName(m.events.get(e)!.type); return <EventRow key={e} id={e} person={id} label={role >= 100 ? `${name} (${m.roleName(role, m.persons.get(id)?.sex ?? null).toLowerCase()})` : name} />; })}</dl>
      <Facts fields={fields.filter((x) => !x.f.user)} table={T.Person} id={id} />
      {notes && <p className="notes">{notes}</p>}</Card>
    {parents.length > 0 && <Card title="Родители" note={parentsNote(m, id)}>{parents.map(({ p, adopted }) => <Relative key={`${p}-${adopted}`} id={p} note={adopted ? 'усыновление' : null} />)}</Card>}
    {familiesOf(m, id).map((pair) => <Couple key={pair.key} pair={pair} person={id} />)}
    {claims.length > 0 && <Card ev title="Что установлено" note={claims.length}>{claims.map((c) => <div className="claim" key={c.cite.meta.recId}><p>{c.text}</p>
      <div className="st"><span className={`proof ${c.verdict}`}>{c.verdictText}</span>{c.basis.length > 0 && <span>опирается на: {c.basis.map((b, i) => <span key={b}>{i > 0 && ', '}{basis(b)}</span>)}</span>}<MenuButton title="Действия со ссылкой" items={() => cite(c.cite)} /></div>
      {c.why && <details><summary>почему так</summary><p>{c.why}</p></details>}</div>)}</Card>}
    {records.length > 0 && <Card ev title={registers ? 'Записи в метрических книгах' : 'Выписки из источников'} note={records.length}>
      {registers && <p className="hint">Сверху — записи о самом человеке, ниже — где он упомянут и записи о родне.</p>}{records.map((r) => <Record key={r.cite.meta.recId} r={r} registers={registers} />)}</Card>}
    {sources.length + documents.length > 0 && <Card ev title="Документы и источники" note={sources.length + documents.length}>
      {documents.length > 0 && <div className="thumbs">{documents.map((l) => <DocItem key={l.meta.recId} link={l} />)}</div>}{sources.map((s) => <Source key={s.source} s={s} />)}</Card>}
    {claims.length + records.length + sources.length + documents.length === 0 && <Card ev title="Доказательства"><p className="none">отдельных записей нет</p></Card>}
    <Tasks owner={{ table: T.Person, guid: m.guidOf(T.Person, id)! }} id={id} quiet />
    <details className="rest"><summary>Ещё{siblings.length ? `: братья и сёстры (${siblings.length})` : ''}</summary>
      {siblings.map((s) => <Relative key={s.person} id={s.person} note={s.full ? null : half(s.person)} />)}
      <Facts fields={fields.filter((x) => x.f.user)} table={T.Person} id={id} />{stamp}</details>
  </>;
}
