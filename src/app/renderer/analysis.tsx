import { useMemo, useState } from 'react';
import { RULE_TITLES, runChecks } from '../../model/checks.ts';
import type { CheckRule } from '../../model/checks.ts';
import { plural } from '../../model/dates-util.ts';
import { findDuplicates } from '../../model/duplicates.ts';
import { F, T } from '../../model/fields.ts';
import { anniversaries, computeStats } from '../../model/stats.ts';
import type { Count } from '../../model/stats.ts';
import { PersonLink } from './inspector.tsx';
import { Toolbar } from './lists.tsx';
import { useDoc } from './store.tsx';
import { Btn, Check, Dialog, Empty, Select } from './ui.tsx';

export function ChecksSection() {
  const { m, doc, select, setting, setSetting } = useDoc();
  const hidden = setting<string[]>('hiddenChecks', []);
  const [rule, setRule] = useState<CheckRule | ''>('');
  const [showHidden, setShowHidden] = useState(false);
  const all = useMemo(() => runChecks(m).filter((c) => c.rule !== 'duplicate'), [m]);
  const live = all.filter((c) => showHidden || !hidden.includes(c.id));
  const list = live.filter((c) => !rule || c.rule === rule);
  const rules = [...new Set(live.map((c) => c.rule))];
  return <main className="section"><Toolbar title="Замечания" count={String(live.length)}>
    <Select label="Вид замечания" value={rule} options={[['', 'Все виды'], ...rules.map((r) => [r, `${RULE_TITLES[r]} (${live.filter((c) => c.rule === r).length})`] as const)]} onChange={setRule} />
    {hidden.length > 0 && <Check value={showHidden} onChange={setShowHidden}>Скрытые</Check>}</Toolbar>
    <div className="scroll">{doc.missingFiles.length > 0 && !rule && <div className="note bad">Не найдены файлы документов: {doc.missingFiles.length}. {doc.missingFiles.slice(0, 5).join(', ')}{doc.missingFiles.length > 5 ? '…' : ''}</div>}
      {list.length === 0 && <Empty title="Замечаний нет"><p className="muted">Даты и связи не противоречат друг другу.</p></Empty>}
      {list.slice(0, 500).map((c) => <div key={c.id} className={`check-item ${c.severity} ${hidden.includes(c.id) ? 'off' : ''}`}><button onClick={() => { if (c.persons[0] !== undefined) select(T.Person, c.persons[0]); else if (c.events[0] !== undefined) select(T.Event, c.events[0]); }}><b>{RULE_TITLES[c.rule]}</b><span>{c.text}</span></button>
        <Btn kind="ghost" onClick={() => setSetting('hiddenChecks', hidden.includes(c.id) ? hidden.filter((x) => x !== c.id) : [...hidden, c.id])}>{hidden.includes(c.id) ? 'Вернуть' : 'Скрыть'}</Btn></div>)}</div></main>;
}

export function DuplicatesSection() {
  const { m, show, setting, setSetting } = useDoc();
  const not = setting<string[]>('notDuplicates', []);
  const key = (a: number, b: number) => [m.guidOf(T.Person, a)!, m.guidOf(T.Person, b)!].sort().join('-');
  const all = useMemo(() => findDuplicates(m), [m]);
  const list = all.filter((d) => !not.includes(key(d.a, d.b)));
  return <main className="section"><Toolbar title="Дубли" count={String(list.length)}><Btn onClick={() => show({ kind: 'merge', a: '', b: '' })}>Объединить двух людей…</Btn></Toolbar><div className="scroll">
    {list.length === 0 && <Empty title="Похожих людей не нашлось" />}
    {list.slice(0, 300).map((d) => <div className="dup" key={key(d.a, d.b)}><div><PersonLink id={d.a} /><PersonLink id={d.b} /></div><p className="muted small">{d.reasons.join(', ')}</p><Btn onClick={() => show({ kind: 'merge', a: m.guidOf(T.Person, d.a)!, b: m.guidOf(T.Person, d.b)! })}>Сравнить</Btn><Btn kind="ghost" onClick={() => setSetting('notDuplicates', [...not, key(d.a, d.b)])}>Разные люди</Btn></div>)}</div></main>;
}

/** Side by side comparison: every differing field is chosen by the user. */
export function MergeDialog({ a, b, onClose }: { a: string; b: string; onClose: () => void }) {
  const { m, run, select } = useDoc();
  const people = useMemo(() => [...m.persons.keys()].map((id) => [id, `${m.fullName(id)} ${m.lifeYears(id)}`] as const).sort((x, y) => x[1].localeCompare(y[1], 'ru')), [m]);
  const [ids, setIds] = useState<[number, number]>(() => [m.meta(a)?.recId ?? people[0]?.[0] ?? 0, m.meta(b)?.recId ?? people[0]?.[0] ?? 0]);
  const [take, setTake] = useState<ReadonlySet<number>>(new Set());
  const [x, y] = ids;
  const rows = m.fieldsOf(T.Person).map((f) => ({ id: f.id, label: f.label, a: m.fieldText(T.Person, x, f), b: m.fieldText(T.Person, y, f) })).filter((r) => r.a || r.b);
  const ev = (label: string, id: number, get: (p: number) => number | null) => { const t = (p: number) => { const e = get(p); if (e === null) return ''; const pl = m.eventPlace(e); return [m.dateText(T.Event, e, F.EventDate), pl === null ? '' : m.placeName(pl)].filter(Boolean).join(', '); }; return { id, label, a: t(x), b: t(y) }; };
  const both = [...rows, ev('Рождение', -1, (p) => m.birthEvent(p)), ev('Смерть', -4, (p) => m.deathEvent(p))].filter((r) => r.a || r.b);
  const family = (p: number) => <>{m.parents(p).map((q) => <div key={q}>{m.fullName(q)} <small className="muted">родитель</small></div>)}{m.spouses(p).map((s) => <div key={`s${s.person}`}>{m.fullName(s.person)} <small className="muted">супруг(а)</small></div>)}<small className="muted">детей: {m.children(p).length}, событий: {m.eventsOf(p).length}</small></>;
  const pickPerson = (i: 0 | 1) => <Select label={i ? 'Второй' : 'Первый'} value={ids[i]} options={people} onChange={(v) => { setIds(i ? [ids[0], v] : [v, ids[1]]); setTake(new Set()); }} />;
  const go = async () => { const g = m.guidOf(T.Person, x)!; if (await run(`Объединены: ${m.fullName(x)}`, [{ op: 'mergePersons', keep: g, drop: m.guidOf(T.Person, y)!, take: [...take] }])) { onClose(); select(T.Person, x); } };
  if (people.length < 2) return <Dialog title="Объединить двух людей" onClose={onClose}><p>В древе меньше двух человек, объединять некого.</p></Dialog>;
  return <Dialog title="Объединить двух людей" wide onClose={onClose} onSubmit={() => void go()} footer={<><span className="muted small">Останется первый. События, документы и источники второго перейдут к нему, комментарии к рождению и смерти сложатся.</span><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" type="submit" disabled={x === y}>Объединить</Btn></>}>
    <table className="merge"><thead><tr><th /><th>{pickPerson(0)}</th><th>{pickPerson(1)}</th></tr></thead><tbody>
      {both.map((r) => { const differ = r.a && r.b && r.a !== r.b; const second = differ ? take.has(r.id) : !r.a; const set = (v: boolean) => { const n = new Set(take); if (v) n.add(r.id); else n.delete(r.id); setTake(n); }; return <tr key={r.id} className={differ ? 'differ' : ''}><th>{r.label}</th>
        <td className={second ? '' : 'pick'}><label>{differ && <input type="radio" checked={!second} onChange={() => set(false)} />}{r.a}</label></td><td className={second ? 'pick' : ''}><label>{differ && <input type="radio" checked={second} onChange={() => set(true)} />}{r.b}</label></td></tr>; })}
      <tr><th>Родные</th><td>{family(x)}</td><td>{family(y)}</td></tr></tbody></table></Dialog>;
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
export function CalendarSection() {
  const { m, select } = useDoc();
  const [days, setDays] = useState(60);
  const [living, setLiving] = useState(false);
  const list = useMemo(() => anniversaries(m, { days, livingOnly: living }), [m, days, living]);
  const kind = { birth: 'день рождения', wedding: 'годовщина свадьбы', death: 'день памяти' };
  return <main className="section"><Toolbar title="Памятные даты" count={String(list.length)}><Check value={living} onChange={setLiving}>Только живые</Check><Select label="Период" value={days} options={[[7, 'Неделя'], [30, 'Месяц'], [60, 'Два месяца'], [180, 'Полгода'], [365, 'Год']]} onChange={setDays} /></Toolbar>
    <div className="scroll">{list.length === 0 && <Empty title="В этот период памятных дат нет" />}{list.map((a) => <button key={`${a.kind}-${a.event}`} className="anniv" onClick={() => select(T.Person, a.persons[0]!)}><span className="day"><b>{a.date.d}</b>{MONTHS[a.date.m - 1]}</span><span><b>{a.persons.map((p) => m.fullName(p)).join(' и ')}</b><small>{a.title ?? kind[a.kind]}{a.years !== null ? `, ${a.years} ${plural(a.years, 'год', 'года', 'лет')}` : ''}</small></span>{a.round && <span className="chip">круглая дата</span>}<small className="muted">{a.inDays === 0 ? 'сегодня' : a.inDays === 1 ? 'завтра' : `через ${a.inDays} ${plural(a.inDays, 'день', 'дня', 'дней')}`}</small></button>)}</div></main>;
}

function Bars({ title, rows }: { title: string; rows: readonly Count[] }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map((r) => r.count));
  return <section className="bars"><h3>{title}</h3>{rows.map((r) => <div key={r.name}><span title={r.name}>{r.name}</span><i style={{ width: `${(r.count / max) * 100}%` }} /><em>{r.count}</em></div>)}</section>;
}
export function StatsSection() {
  const { m, root, filtered, filter } = useDoc();
  const s = useMemo(() => computeStats(m, { top: 10, ...(root === null ? {} : { root }), ...(filtered ? { persons: filtered } : {}) }), [m, root, filtered]);
  const one = (n: number | null) => (n === null ? '—' : n.toLocaleString('ru', { maximumFractionDigits: 1 }));
  const tiles: [string, string, string?][] = [['Людей', one(s.persons), `мужчин ${s.males}, женщин ${s.females}`], ['Живых', one(s.living), `умерших ${s.deceased}`], ['Пар', one(s.couples)], ['Событий', one(s.events)], ['Средняя продолжительность жизни', one(s.averageLifespan), `по ${s.lifespanKnown} людям`], ['Детей в среднем', one(s.averageChildren), 'у тех, у кого они есть']];
  return <main className="section"><Toolbar title="Статистика" {...(filter ? { count: `фильтр: ${filter.name}` } : {})} /><div className="scroll stats"><div className="tiles">{tiles.map(([l, v, n]) => <div key={l}><small>{l}</small><b>{v}</b><small>{n}</small></div>)}</div>
    <div className="charts"><Bars title="Рождений по десятилетиям" rows={s.birthsPerDecade.map((d) => ({ name: `${d.decade}-е`, count: d.count }))} /><Bars title="Фамилии" rows={s.surnames} /><Bars title="Мужские имена" rows={s.maleNames} /><Bars title="Женские имена" rows={s.femaleNames} /><Bars title="События" rows={s.eventsPerType} />
      <section className="bars"><h3>Долгожители</h3>{s.longestLived.map((l) => <PersonLink key={l.person} id={l.person} note={`${l.age} ${plural(l.age, 'год', 'года', 'лет')}`} />)}</section></div></div></main>;
}
