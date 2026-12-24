import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { GDate } from '../../core/atdb/dates.ts';
import type { Edit, EditCols, Target } from '../../model/edits.ts';
import { Draft, TABLE_NAME } from '../../model/draft.ts';
import { coordsOf, F, FIRST_USER_ID, numberOf, T } from '../../model/fields.ts';
import type { FieldInfo, Model } from '../../model/model.ts';
import { heldBy, isBlank, marriageEdits, marriagesOf, NO_EVENT } from '../../model/marriages.ts';
import type { Marriage, MarriageKind } from '../../model/marriages.ts';
import { patronymicFrom, surnameFor } from '../../model/names-ru.ts';
import { bridge } from '../bridge-client.ts';
import { useDoc } from './store.tsx';
import type { CardPrefill, Sel } from './store.tsx';
import { Area, Btn, Check, DateInput, Dialog, Icon, Picker, Row, Segmented, Select, Text } from './ui.tsx';
import type { DateDraft, Option, Pick } from './ui.tsx';

const TITLES: Record<number, readonly [string, string]> = {
  [T.Person]: ['Новый человек', 'Человек'], [T.Event]: ['Новое событие', 'Событие'], [T.Place]: ['Новое место', 'Место'], [T.Source]: ['Новый источник', 'Источник'], [T.Document]: ['Новый документ', 'Документ'],
  [T.Clan]: ['Новый род', 'Род'], [T.Task]: ['Новая задача', 'Задача'], [T.Citation]: ['', 'Ссылка на источник'], [T.DocumentLink]: ['', 'Связь с документом'], [T.TaskLink]: ['', 'Связь с задачей'],
};

export function useOptions(m: Model) {
  return useMemo(() => {
    const cache = new Map<string, Option[]>();
    return (table: number, sex?: 1 | 2): Option[] => {
      const k = `${table}:${sex ?? ''}`;
      let o = cache.get(k);
      if (!o) {
        const ids = table === T.Person ? [...m.persons.values()].filter((p) => !sex || p.sex === sex || p.sex === null || p.sex === 3).map((p) => p.id)
          : (table === T.Place ? m.layer.places : table === T.Clan ? m.layer.clans : table === T.Source ? m.layer.sources : table === T.Document ? m.layer.documents : table === T.Task ? m.layer.tasks : m.layer.events).map((x) => x.meta.recId);
        o = ids.map((id) => ({ id, label: m.title(table, id), sub: table === T.Person ? [m.lifeYears(id), m.father(id) === null ? '' : `отец ${m.givenName(m.father(id)!)}`].filter(Boolean).join(', ') : table === T.Event ? m.participants(id).slice(0, 2).map((p) => m.fullName(p.personId)).join(', ') : '' }));
        o.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
        cache.set(k, o);
      }
      return o;
    };
  }, [m]);
}

type FieldDraft = { text: string } | { flag: boolean } | DateDraft | { pick: Pick };
function initial(m: Model, table: number, id: number | null, f: FieldInfo): FieldDraft {
  if (f.type === 'date') return { date: id === null ? null : m.date(table, id, f.id), bad: false };
  if (f.type === 'bool') return { flag: id !== null && !!m.num(table, id, f.id) };
  if (f.type === 'place' || f.type === 'clan' || f.type === 'person') { const l = id === null ? null : m.link(table, id, f.id); return { pick: l ? { id: l.recId } : null }; }
  return { text: id === null ? '' : m.fieldText(table, id, f) };
}
function problem(f: FieldInfo, d: FieldDraft): string | null {
  if ('bad' in d) return d.bad ? 'Не понял дату' : null;
  if (!('text' in d) || d.text.trim() === '') return null;
  if (f.type === 'int') return Number.isInteger(numberOf(d.text)) ? null : 'Нужно целое число';
  if (f.type === 'real') return Number.isFinite(numberOf(d.text)) ? null : 'Нужно число';
  if (f.type === 'coords') return coordsOf(d.text) ? null : 'Нужны широта и долгота, например 50.6, 38.4';
  return null;
}
function toEdit(dr: Draft, target: Target, f: FieldInfo, d: FieldDraft): void {
  if ('bad' in d) dr.value(target, f.id, d.date ? { kind: 'date', date: d.date } : null);
  else if ('flag' in d) dr.value(target, f.id, d.flag ? { kind: 'num', num: 1 } : null);
  else if ('pick' in d) { const to = dr.target(f.type === 'place' ? T.Place : f.type === 'clan' ? T.Clan : T.Person, d.pick); dr.value(target, f.id, to ? { kind: 'link', to } : null); }
  else if (d.text.trim() === '') dr.value(target, f.id, null);
  else if (f.type === 'coords') { const [a, b] = coordsOf(d.text)!; dr.value(target, f.id, { kind: 'num', num: a, num2: b }); }
  else if (f.type === 'int' || f.type === 'real') dr.value(target, f.id, { kind: 'num', num: numberOf(d.text) });
  else dr.text(target, f.id, d.text);
}

export function FieldInput({ m, f, value, onChange, suggest }: { m: Model; f: FieldInfo; value: FieldDraft; onChange: (d: FieldDraft) => void; suggest?: string | undefined }) {
  const options = useOptions(m);
  const listId = `sg-${f.id}`;
  // Genery completes a text field from the values already used in it
  const known = useMemo(() => f.type !== 'text' || f.noAutofill ? [] : [...new Set(m.layer.values.filter((v) => v.fieldId === f.id && v.kind === 'str').map((v) => (v as { text: string | null }).text ?? ''))].filter(Boolean).slice(0, 400), [m, f]);
  if ('bad' in value) return <DateInput value={value.date} onChange={onChange} />;
  if ('flag' in value) return <Check value={value.flag} onChange={(flag) => onChange({ flag })}>{f.label}</Check>;
  if ('pick' in value) return <Picker label={f.label} value={value.pick} options={options(f.type === 'place' ? T.Place : f.type === 'clan' ? T.Clan : T.Person)} canCreate onChange={(pick) => onChange({ pick })} {...(f.type === 'place' ? { placeholder: 'Губерния, уезд, село' } : {})} />;
  if (f.type === 'comment') return <Area value={value.text} onChange={(text) => onChange({ text })} />;
  return <>
    <Text value={value.text} onChange={(text) => onChange({ text })} {...(known.length ? { list: listId } : {})} {...(suggest && !value.text ? { placeholder: suggest } : f.type === 'coords' ? { placeholder: 'широта, долгота' } : {})} />
    {known.length > 0 && <datalist id={listId}>{known.map((k) => <option key={k} value={k} />)}</datalist>}
    {suggest && value.text === '' && <button type="button" className="hint-btn" onClick={() => onChange({ text: suggest })}>вставить «{suggest}»</button>}
  </>;
}

const KIND_NAMES: readonly (readonly [MarriageKind, string])[] = [[3, 'Свадьба'], [37, 'Венчание'], [31, 'Неофициальный брак']];
let made = 0;
const newMarriage = (): Marriage => ({ key: `n${++made}`, spouse: null, kind: 3, wedding: NO_EVENT, divorced: false, divorce: NO_EVENT });
/** «Браки и разводы», the same for men and women: the couple's own events, so the spouse's card shows them too. */
function Marriages({ m, rows, sex, self, fixed, options, onChange, onBad }: { m: Model; rows: Marriage[]; sex: number; self: number | null; fixed: boolean; options: ReturnType<typeof useOptions>; onChange: (r: Marriage[]) => void; onBad: (key: string, bad: boolean) => void }) {
  const { show: ask } = useDoc();
  const put = (r: Marriage) => onChange(rows.map((x) => (x.key === r.key ? r : x)));
  /** Asks first when more than a date and a place would go. */
  const letGo = (events: (number | null)[], title: string, run: () => void) => {
    const held = [...new Set(events.flatMap((e) => (e === null ? [] : heldBy(m, e).split(', ').filter(Boolean))))].join(', ');
    if (held) ask({ kind: 'confirm', title, text: `К записи привязано: ${held}. После сохранения карточки это пропадёт вместе с ней.`, ok: 'Убрать', danger: true, run }); else run();
  };
  return <><h4>Браки и разводы</h4>
    {rows.map((r, i) => {
      const spouse = r.spouse && 'id' in r.spouse ? r.spouse.id : null;
      const known = spouse !== null && !r.key.startsWith('n');
      const n = rows.length > 1 ? ` ${i + 1}` : '';
      const place = (label: string, e: 'wedding' | 'divorce') => <Picker label={`${label}${n}`} value={r[e].place} options={options(T.Place)} canCreate placeholder="Губерния, уезд, село" onChange={(p) => put({ ...r, [e]: { ...r[e], place: p } })} />;
      const date = (e: 'wedding' | 'divorce') => <DateInput value={r[e].date} onChange={(d) => { onBad(`${r.key} ${e}`, d.bad); put({ ...r, [e]: { ...r[e], date: d.date } }); }} />;
      return <div className="marriage" key={r.key} role="group" aria-label={`Брак${n}`}>
        <Row label="Супруг(а)"><div className="inline">{known || (fixed && i === 0) ? <strong className="grow">{m.fullName(spouse!)}</strong>
          : <Picker label={`Супруг(а)${n}`} value={r.spouse} options={options(T.Person, sex === 1 ? 2 : sex === 2 ? 1 : undefined).filter((o) => o.id !== self)} canCreate placeholder="Фамилия Имя Отчество, можно не заполнять" onChange={(p) => put({ ...r, spouse: p })} />}
          {!(fixed && i === 0) && !r.key.startsWith('p') && <Btn icon="close" kind="ghost" title={`Убрать брак${n}`} onClick={() => letGo([r.wedding.event, r.divorce.event], 'Убрать этот брак?', () => { onBad(`${r.key} wedding`, false); onBad(`${r.key} divorce`, false); onChange(rows.filter((x) => x.key !== r.key)); })} />}</div></Row>
        <Row label="Брак" {...(r.wedding.event !== null ? { hint: 'Чтобы сменить вид, уберите этот брак и добавьте новый' } : {})}>{r.wedding.event !== null ? <span className="fixed">{KIND_NAMES.find(([k]) => k === r.kind)![1]}</span>
          : <Segmented label={`Вид брака${n}`} value={r.kind ?? 0} options={[...KIND_NAMES, ...(r.key.startsWith('n') ? [] : [[0, 'Не записан'] as const])]} onChange={(k) => { if (k === 0) onBad(`${r.key} wedding`, false); put({ ...r, kind: k === 0 ? null : (k as MarriageKind), ...(k === 0 ? { wedding: NO_EVENT } : {}) }); }} />}</Row>
        {r.kind !== null && <><Row label="Дата">{date('wedding')}</Row><Row label="Место">{place('Место брака', 'wedding')}</Row></>}
        <Row label=""><Check value={r.divorced} onChange={(on) => { if (on) put({ ...r, divorced: true }); else letGo([r.divorce.event], 'Убрать развод?', () => { onBad(`${r.key} divorce`, false); put({ ...r, divorced: false, divorce: NO_EVENT }); }); }}>Развод</Check></Row>
        {r.divorced && <><Row label="Дата развода">{date('divorce')}</Row><Row label="Место развода">{place('Место развода', 'divorce')}</Row></>}
      </div>;
    })}
    <Btn icon="plus" kind="ghost" onClick={() => onChange([...rows, newMarriage()])}>Добавить брак</Btn></>;
}

const LEVELS = Array.from({ length: 11 }, (_, i) => [i, String(i)] as const);
interface Part { key: number; role: number; person: Pick; guid: string | null; text: string; was?: { role: number; person: number; text: string } }

export function CardDialog({ table, guid, prefill = {}, onClose }: { table: number; guid: string | null; prefill?: CardPrefill; onClose: () => void }) {
  const { m, run, select, setting, setSetting, show: ask } = useDoc();
  const id = guid ? (m.meta(guid)?.recId ?? null) : null;
  const meta = guid ? m.meta(guid) : undefined;
  const options = useOptions(m);
  const person = id !== null ? m.persons.get(id) : undefined;

  const [etype, setType] = useState(table === T.Event ? (id !== null ? m.events.get(id)!.type : (prefill.eventType ?? 1)) : 0);
  const [sex, setSex] = useState<0 | 1 | 2 | 3>(table === T.Person ? ((person?.sex ?? prefill.sex ?? 0) as 0 | 1 | 2 | 3) : 0);
  const [drafts, setDrafts] = useState<ReadonlyMap<number, FieldDraft>>(() => {
    const d = new Map<number, FieldDraft>();
    if (prefill.surname) d.set(F.Surname, { text: prefill.surname });
    if (prefill.patronymic) d.set(F.Patronymic, { text: prefill.patronymic });
    if (prefill.clan) d.set(F.Clan, { pick: { id: m.meta(prefill.clan)!.recId } });
    return d;
  });
  const [conf, setConf] = useState(meta?.conf ?? 0);
  const [trust, setTrust] = useState(meta?.trust ?? 10);
  const [more, setMore] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  // person: birth, death, parents
  const bEv = table === T.Person && id !== null ? m.birthEvent(id) : null;
  const dEv = table === T.Person && id !== null ? m.deathEvent(id) : null;
  const evDate = (e: number | null): DateDraft => ({ date: e === null ? null : m.eventDate(e), bad: false });
  const evPlace = (e: number | null): Pick => { const p = e === null ? null : m.eventPlace(e); return p === null ? null : { id: p }; };
  const [birth, setBirth] = useState({ date: evDate(bEv), place: evPlace(bEv) });
  const [death, setDeath] = useState({ on: dEv !== null, date: evDate(dEv), place: evPlace(dEv), reason: dEv === null ? '' : m.str(T.Event, dEv, F.DeathReason) });
  const parent0 = (which: 'father' | 'mother'): Pick => {
    if (id !== null) { const p = which === 'father' ? m.father(id) : m.mother(id); return p === null ? null : { id: p }; }
    const g = prefill.childOf?.[which];
    return g ? { id: m.meta(g)!.recId } : null;
  };
  const [father, setFather] = useState<Pick>(() => parent0('father'));
  const [mother, setMother] = useState<Pick>(() => parent0('mother'));
  const married = useMemo(() => (table === T.Person && id !== null ? marriagesOf(m, id) : []), []); // eslint-disable-line
  const [marriages, setMarriages] = useState<Marriage[]>(() => (prefill.spouseOf ? [{ ...newMarriage(), spouse: { id: m.meta(prefill.spouseOf)!.recId } }] : married));
  const [badDates, setBadDates] = useState<ReadonlySet<string>>(new Set());

  // event: participants
  const [parts, setParts] = useState<Part[]>(() => {
    if (table !== T.Event) return [];
    if (id !== null) return m.participants(id).map((p) => { const text = m.str(T.Participation, p.meta.recId, F.PartText); return { key: p.meta.recId, role: p.roleId, person: { id: p.personId }, guid: p.meta.guid, text, was: { role: p.roleId, person: p.personId, text } }; });
    return blankParts(m, prefill.eventType ?? 1, prefill);
  });
  // place, source, clan
  const place = table === T.Place && id !== null ? m.layer.places.find((p) => p.meta.recId === id) : undefined;
  const [parentPlace, setParentPlace] = useState<Pick>(() => (place?.parentId != null ? { id: place.parentId } : prefill.parentPlace ? { id: m.meta(prefill.parentPlace)!.recId } : null));
  const [mask, setMask] = useState<number | null>(place?.maskFull ?? null);
  const [sameAs, setSameAs] = useState<Pick>(() => { const s = place?.groupId != null ? m.layer.places.find((p) => p.groupId === place.groupId && p !== place) : undefined; return s ? { id: s.meta.recId } : null; });
  const src = table === T.Source && id !== null ? m.layer.sources.find((s) => s.meta.recId === id) : undefined;
  const [stype, setStype] = useState<0 | 1 | 2>((src?.sourceType ?? 0) as 0 | 1 | 2);
  const clan = table === T.Clan && id !== null ? m.layer.clans.find((c) => c.meta.recId === id) : undefined;
  const [color, setColor] = useState<number | null>(clan?.color ?? null);

  const fields = m.fieldsOf(table, table === T.Event ? etype : undefined).filter((f) => table !== T.Person || !f.area || sex === 0 || sex === 3 || f.area.toUpperCase().includes(sex === 1 ? 'M' : 'F'));
  /** A new child gets the father's surname and patronymic until the user types something else. */
  const draftOf = (f: FieldInfo): FieldDraft | undefined => { const d = drafts.get(f.id); if (d || id !== null) return d; const s = suggestFor(f); return s ? { text: s } : undefined; };
  const val = (f: FieldInfo): FieldDraft => draftOf(f) ?? initial(m, table, id, f);
  const setVal = (f: FieldInfo, d: FieldDraft) => setDrafts(new Map(drafts).set(f.id, d));
  const text = (field: number): string => { const d = drafts.get(field); if (d && 'text' in d) return d.text; if (id !== null) return m.str(table, id, field); const f = fields.find((x) => x.id === field); const v = f && draftOf(f); return v && 'text' in v ? v.text : ''; };

  const suggestFor = (f: FieldInfo): string | undefined => {
    if (table !== T.Person || (sex !== 1 && sex !== 2) || father === null || !('id' in father)) return undefined;
    if (f.id === F.Patronymic) return patronymicFrom(m.givenName(father.id), sex) || undefined;
    if (f.id === F.Surname && id === null) return surnameFor(m.surname(father.id), sex) || undefined;
    return undefined;
  };
  const errors = fields.map((f) => problem(f, val(f))).filter(Boolean);
  if (birth.date.bad || (death.on && death.date.bad) || badDates.size > 0) errors.push('Не понял дату');
  if (table === T.Place && text(F.PlaceName).trim() === '') errors.push('Впишите название места');
  if (table === T.Event && !parts.some((p) => p.person)) errors.push('Добавьте хотя бы одного участника');
  if (table === T.Person && id === null && !text(F.Name).trim() && !text(F.Surname).trim()) errors.push('Впишите имя или фамилию');

  if (marriages.some((r) => isBlank(r) && !married.some((x) => x.key === r.key))) errors.push('Впишите супруга, дату или место брака либо уберите этот брак');

  // closing a card with something typed into it asks first; main asks the same when the file is closed (see Dialog)
  const typed = JSON.stringify([[...drafts], sex, etype, conf, trust, birth, death, father, mother, marriages, badDates.size, parts, parentPlace, mask, sameAs, stype, color]);
  const untouched = useRef(typed);
  const dirty = typed !== untouched.current;
  const leave = () => { if (dirty && !busy) ask({ kind: 'confirm', title: 'Закрыть карточку?', text: 'То, что вы в неё вписали, не сохранится.', ok: 'Закрыть', danger: true, run: onClose }); else onClose(); };

  const save = async () => {
    setTried(true);
    if (errors.length || busy) return;
    const d = new Draft(m);
    const isNew = id === null;
    const same = (a: Pick, b: Pick) => JSON.stringify(a) === JSON.stringify(b);
    const cols: EditCols = {};
    if (table === T.Person && sex !== (person?.sex ?? 0)) cols.sex = sex === 0 ? null : sex;
    if (table === T.Event && isNew) cols.eventType = etype;
    if (table === T.Source && stype !== (src?.sourceType ?? 0)) cols.sourceType = stype;
    if (table === T.Clan && color !== (clan?.color ?? null)) cols.color = color;
    if (table === T.Place) {
      if (isNew ? parentPlace : !same(parentPlace, place?.parentId != null ? { id: place.parentId } : null)) cols.parent = d.target(T.Place, parentPlace);
      if (mask !== (place?.maskFull ?? null)) cols.maskFull = mask;
      const was = place?.groupId != null;
      if (sameAs ? !was || !('id' in sameAs) || m.layer.places.find((p) => p.meta.recId === sameAs.id)?.groupId !== place!.groupId : was) cols.sameAs = d.target(T.Place, sameAs);
    }
    // parents are given new sex first, so that role checks see it
    const target = isNew ? d.create(TABLE_NAME[table]!, cols) : guid!;
    if (!isNew && Object.keys(cols).length) d.edits.push({ op: 'cols', target, cols });
    for (const f of fields) {
      const v = draftOf(f);
      if (v && JSON.stringify(v) !== JSON.stringify(initial(m, table, id, f))) toEdit(d, target, f, v);
    }
    const setEvent = (ev: number | null, type: number, role: number, now: { date: DateDraft; place: Pick }): Target | null => {
      const was = { date: evDate(ev), place: evPlace(ev) };
      const dateNew = JSON.stringify(now.date.date) !== JSON.stringify(was.date.date);
      const placeNew = !same(now.place, was.place);
      if (ev === null && !dateNew && !placeNew && type === 1) return null;
      let t: Target;
      if (ev === null) { t = d.create('event', { eventType: type }); d.edits.push({ op: 'join', event: t, person: target, role }); } else t = m.guidOf(T.Event, ev)!;
      if (dateNew) d.value(t, F.EventDate, now.date.date ? { kind: 'date', date: now.date.date as GDate } : null);
      if (placeNew) { const to = d.target(T.Place, now.place); d.value(t, F.EventPlace, to ? { kind: 'link', to } : null); }
      return t;
    };
    if (table === T.Person) {
      setEvent(bEv, 1, 1, birth);
      if (death.on) {
        const t = setEvent(dEv, 2, 4, death)!;
        if (death.reason !== (dEv === null ? '' : m.str(T.Event, dEv, F.DeathReason))) d.text(t, F.DeathReason, death.reason);
      } else if (dEv !== null) d.edits.push({ op: 'delete', target: m.guidOf(T.Event, dEv)! });
      for (const [which, p, s] of [['father', father, 1], ['mother', mother, 2]] as const) {
        const before = id === null ? null : which === 'father' ? m.father(id) : m.mother(id);
        if (p && 'id' in p ? p.id !== before : p !== null || before !== null) d.edits.push({ op: 'setParent', child: target, which, parent: d.target(T.Person, p, s) });
      }
      if (prefill.parentOf) {
        d.edits.push({ op: 'setParent', child: prefill.parentOf.child, which: prefill.parentOf.which, parent: target });
      }
      marriageEdits(m, d, target, sex, married, marriages);
    }
    if (table === T.Event) {
      const kept = new Set(parts.filter((p) => p.person).map((p) => p.key));
      const moved = (p: Part) => p.was && (!p.person || !('id' in p.person) || p.person.id !== p.was.person);
      if (id !== null) for (const p of m.participants(id)) { const now = parts.find((x) => x.key === p.meta.recId); if (!kept.has(p.meta.recId) || moved(now!)) d.edits.push({ op: 'leave', event: target, person: m.guidOf(T.Person, p.personId)! }); }
      const recast = parts.filter((p) => p.was && !moved(p) && p.role !== p.was.role);
      if (recast.length) d.edits.push({ op: 'roles', event: target, set: recast.map((p) => ({ person: m.guidOf(T.Person, p.was!.person)!, role: p.role })) });
      for (const p of parts) {
        if (!p.person) continue;
        if (!p.was || moved(p)) {
          const k = m.roleKind(p.role);
          const ref = `part${p.key}`;
          d.edits.push({ op: 'join', ref, event: target, person: d.target(T.Person, p.person, k === 'husband' ? 1 : k === 'wife' ? 2 : undefined)!, role: p.role });
          if (p.text.trim()) d.text(`$${ref}`, F.PartText, p.text);
          const was = p.was && m.metaOf(T.Participation, p.key);
          if (was && (was.conf || was.trust !== null)) d.edits.push({ op: 'meta', target: `$${ref}`, conf: was.conf ?? 0, trust: was.trust ?? 10 });
        }
        else if (p.text !== p.was.text) d.text(p.guid!, F.PartText, p.text);
      }
    }
    if (prefill.linkTo && isNew && (table === T.Source || table === T.Task)) d.edits.push({ op: 'link', kind: table === T.Source ? 'source' : 'task', from: target, to: prefill.linkTo.guid });
    if (conf !== (meta?.conf ?? 0) || trust !== (meta?.trust ?? 10)) d.edits.push({ op: 'meta', target, conf, trust });
    if (d.edits.length === 0) { onClose(); return; }
    setBusy(true);
    const what = table === T.Person ? [text(F.Surname), text(F.Name)].join(' ').trim() : table === T.Event ? m.eventTypeName(etype) : '';
    const refs = await run(`${isNew ? TITLES[table]![0] : `Правка: ${TITLES[table]![1].toLowerCase()}`}${what ? ` — ${what}` : ''}`, d.edits);
    setBusy(false);
    if (!refs) return;
    onClose();
    // what was added to somebody shows on that card; leaving it would only lose the place
    if (isNew && !prefill.person && !prefill.linkTo) setSetting('lastNew', { table, guid: refs[target.slice(1)] });
  };

  const show = (f: FieldInfo) => <Row key={f.id} label={f.type === 'bool' ? '' : f.label} error={tried ? problem(f, val(f)) : null}><FieldInput m={m} f={f} value={val(f)} onChange={(v) => setVal(f, v)} suggest={suggestFor(f)} /></Row>;
  const byId = (i: number) => { const f = fields.find((x) => x.id === i); return f ? show(f) : null; };
  const PERSON_TOP = [F.Surname, F.BirthSurname, F.Name, F.Patronymic];
  const PERSON_MAIN: number[] = [F.Clan, F.Residence, F.Occupation, F.PersonComment];
  const rest = fields.filter((f) => ![...PERSON_TOP, ...PERSON_MAIN].includes(f.id));
  const filledRest = rest.some((f) => { const v = val(f); return 'text' in v ? v.text !== '' : 'flag' in v ? v.flag : 'pick' in v ? v.pick !== null : v.date !== null; });

  const couples = <Marriages m={m} rows={marriages} sex={sex} self={id} fixed={prefill.spouseOf !== undefined} options={options} onChange={setMarriages} onBad={(k, bad) => { const next = new Set(badDates); if (bad) next.add(k); else next.delete(k); if (next.size !== badDates.size) setBadDates(next); }} />;
  let body: ReactNode;
  if (table === T.Person) body = <>
    <Row label="Пол"><Segmented label="Пол" value={sex} options={[[1, 'Мужской'], [2, 'Женский'], [0, 'Не указан']]} onChange={setSex} /></Row>
    {PERSON_TOP.map(byId)}
    {prefill.spouseOf && couples}
    <h4>Рождение</h4>
    <Row label="Дата"><DateInput value={birth.date.date} onChange={(date) => setBirth({ ...birth, date })} /></Row>
    <Row label="Место"><Picker label="Место рождения" value={birth.place} options={options(T.Place)} canCreate placeholder="Губерния, уезд, село" onChange={(p) => setBirth({ ...birth, place: p })} /></Row>
    <Row label="Отец"><Picker label="Отец" value={father} options={options(T.Person, 1).filter((o) => o.id !== id)} canCreate placeholder="Фамилия Имя Отчество" onChange={setFather} /></Row>
    <Row label="Мать"><Picker label="Мать" value={mother} options={options(T.Person, 2).filter((o) => o.id !== id)} canCreate placeholder="Фамилия Имя Отчество" onChange={setMother} /></Row>
    {!prefill.spouseOf && couples}
    <h4>Смерть</h4>
    <Row label=""><Check value={death.on} onChange={(on) => setDeath({ ...death, on })}>{sex === 2 ? 'Умерла' : 'Умер'}</Check></Row>
    {death.on && <>
      <Row label="Дата"><DateInput value={death.date.date} onChange={(date) => setDeath({ ...death, date })} /></Row>
      <Row label="Место"><Picker label="Место смерти" value={death.place} options={options(T.Place)} canCreate onChange={(p) => setDeath({ ...death, place: p })} /></Row>
      <Row label="Причина"><Text value={death.reason} onChange={(reason) => setDeath({ ...death, reason })} /></Row>
    </>}
    <h4>Сведения</h4>
    {PERSON_MAIN.map(byId)}
    {more || filledRest || setting('allFields', false) ? rest.map(show) : <Btn kind="ghost" icon="down" onClick={() => setMore(true)}>Другие поля</Btn>}
  </>;
  else if (table === T.Event) body = <>
    <Row label="Тип" {...(id !== null ? { hint: 'Чтобы сменить тип, создайте новое событие' } : {})}>{id === null
      ? <Select label="Тип события" value={etype} options={eventTypeOptions(m)} onChange={(t) => { setType(t); setParts(retype(m, t, parts)); }} />
      : <strong>{m.eventTypeName(etype)}</strong>}</Row>
    {fields.filter((f) => f.type !== 'comment' && !f.user).map(show)}
    <h4>Участники</h4>
    <div className="parts">{parts.map((p, i) => <div className="part" key={p.key}>
      <Select label="Роль" value={p.role} options={m.rolesOf(etype).map((r) => [r.ref.recId, m.roleName(r.ref.recId, p.person && 'id' in p.person ? (m.persons.get(p.person.id)?.sex ?? null) : null)] as const)} onChange={(role) => setParts(parts.map((x, j) => (j === i ? { ...x, role } : x)))} />
      <Picker label={`Участник ${i + 1}`} value={p.person} options={options(T.Person, m.roleKind(p.role) === 'husband' ? 1 : m.roleKind(p.role) === 'wife' ? 2 : undefined)} canCreate placeholder="Фамилия Имя Отчество" onChange={(person) => setParts(parts.map((x, j) => (j === i ? { ...x, person } : x)))} />
      <input className="part-text" aria-label="Комментарий к участию" placeholder="комментарий" value={p.text} onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
      <Btn icon="close" kind="ghost" title="Убрать участника" onClick={() => setParts(parts.filter((_, j) => j !== i))} />
    </div>)}
      <Btn icon="plus" kind="ghost" onClick={() => setParts([...parts, { key: -Date.now(), role: nextRole(m, etype, parts), person: null, guid: null, text: '' }])}>Добавить участника</Btn></div>
    {fields.filter((f) => f.type === 'comment' || f.user).map(show)}
  </>;
  else if (table === T.Place) body = <>
    {byId(F.PlaceName)}
    <Row label="Входит в"><Picker label="Входит в" value={parentPlace} options={options(T.Place).filter((o) => o.id !== id)} canCreate onChange={setParentPlace} /></Row>
    {id !== null && <MaskRow m={m} id={id} mask={mask} onChange={setMask} />}
    <Row label="То же место" hint="Другое название того же места, например до переименования"><Picker label="То же место" value={sameAs} options={options(T.Place).filter((o) => o.id !== id)} onChange={setSameAs} /></Row>
    {fields.filter((f) => f.id !== F.PlaceName).map(show)}
  </>;
  else body = <>
    {table === T.Source && <Row label="Вид"><Segmented label="Вид источника" value={stype} options={[[0, 'Книга, дело'], [1, 'Устный'], [2, 'Сайт']]} onChange={setStype} /></Row>}
    {fields.map(show)}
    {table === T.Clan && <Row label="Цвет"><span className="inline"><input type="color" value={argbToHex(color) ?? '#8a6d3b'} onChange={(e) => setColor(hexToArgb(e.target.value))} />{color !== null && <Btn kind="ghost" onClick={() => setColor(null)}>Без цвета</Btn>}</span></Row>}
  </>;

  return <Dialog title={id === null ? TITLES[table]![0] : TITLES[table]![1]} onClose={leave} unsaved={dirty} onSubmit={() => void save()} wide
    footer={<><span className="error">{tried ? errors[0] : ''}</span><span className="grow" /><Btn onClick={leave}>Отмена</Btn><Btn kind="primary" type="submit" disabled={busy}>Сохранить</Btn></>}>
    {body}
    <details className="levels"><summary>Достоверность и конфиденциальность</summary>
      <Row label="Достоверность" hint="10 — сведения точные, 0 — сомнительные"><Select value={trust} options={LEVELS} onChange={setTrust} /></Row>
      <Row label="Конфиденциальность" hint="0 — можно показывать всем; экспорт умеет пропускать записи с большим числом"><Select value={conf} options={LEVELS} onChange={setConf} /></Row>
    </details>
    {id !== null && meta && <p className="muted small">Создано {stamp(meta.created)}{meta.edited ? `, изменено ${stamp(meta.edited)}` : ''}{table === T.Person ? <> · <button type="button" className="linkish" onClick={() => { onClose(); select(T.Person, id, 'tree'); }}>показать на древе</button></> : null}</p>}
  </Dialog>;
}
export const stamp = (s: string): string => { const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/.exec(s); return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}` : s; };
export const argbToHex = (c: number | null): string | null => (c === null ? null : `#${((c >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`);
export const hexToArgb = (h: string): number => (0xff000000 | parseInt(h.slice(1), 16)) | 0;

export function eventTypeOptions(m: Model): (readonly [number, string])[] {
  // row 200 is Genery's stub that makes user types start at 201, not a type
  return m.layer.eventTypes.filter((t) => t.ref.recId !== FIRST_USER_ID - 1).sort((a, b) => a.order - b.order || a.ref.recId - b.ref.recId).map((t) => [t.ref.recId, m.eventTypeName(t.ref.recId)] as const);
}
function blankParts(m: Model, type: number, pre: CardPrefill): Part[] {
  const own = m.rolesOf(type).filter((r) => r.eventTypeId === type).slice(0, 3);
  const roles = own.length ? own.map((r) => r.ref.recId) : [26];
  const p = pre.person ? (m.meta(pre.person)?.recId ?? null) : null;
  const list: Part[] = roles.map((role, i) => ({ key: -1 - i, role, person: null, guid: null, text: '' }));
  if (p !== null) {
    const sex = m.persons.get(p)?.sex;
    const fits = (role: number) => { const k = m.roleKind(role); return k === 'husband' ? sex !== 2 : k === 'wife' ? sex !== 1 : true; };
    const at = pre.role !== undefined ? list.findIndex((x) => x.role === pre.role) : list.findIndex((x) => fits(x.role));
    if (at >= 0) list[at]!.person = { id: p }; else list.push({ key: -99, role: pre.role ?? 26, person: { id: p }, guid: null, text: '' });
  }
  return list;
}
/** Keeps the people already chosen when the type of a new event changes. */
function retype(m: Model, type: number, parts: Part[]): Part[] {
  const list = blankParts(m, type, {});
  for (const p of parts) {
    if (!p.person && !p.text.trim()) continue;
    const sex = p.person && 'id' in p.person ? m.persons.get(p.person.id)?.sex : null;
    const free = list.find((x) => { const k = m.roleKind(x.role); return !x.person && !x.text && (k === 'husband' ? sex !== 2 : k === 'wife' ? sex !== 1 : true); });
    if (free) { free.person = p.person; free.text = p.text; } else list.push({ key: -Date.now() - list.length, role: 26, person: p.person, guid: null, text: p.text });
  }
  return list;
}
const nextRole = (m: Model, type: number, parts: Part[]): number => m.rolesOf(type).find((r) => r.maxCount !== 1 || !parts.some((p) => p.role === r.ref.recId))?.ref.recId ?? 26;

function MaskRow({ m, id, mask, onChange }: { m: Model; id: number; mask: number | null; onChange: (n: number) => void }) {
  const chain: number[] = [];
  for (let p: number | null = id; p !== null && chain.length < 20; p = m.layer.places.find((x) => x.meta.recId === p)?.parentId ?? null) chain.push(p);
  if (chain.length < 2) return null;
  return <Row label="В полном названии" hint="Какие уровни показывать"><span className="checks">{chain.map((p, i) => <Check key={p} value={!!(((mask ?? 1) >> i) & 1)} onChange={(v) => onChange(v ? (mask ?? 1) | (1 << i) : (mask ?? 1) & ~(1 << i))}>{m.str(T.Place, p, F.PlaceName)}</Check>)}</span></Row>;
}

/** Adds files to the files folder and makes documents of them, linked to an object if asked. */
export function DocumentAddDialog({ linkTo, onClose }: { linkTo?: Sel | undefined; onClose: () => void }) {
  const { doc, m, run, attempt, select, toast, setting, setSetting } = useDoc();
  const [folder, setFolder] = useState(setting('docFolder', ''));
  const [folders, setFolders] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  useEffect(() => { void attempt(() => bridge.subfolders()).then((f) => setFolders(f ?? [])); }, []); // eslint-disable-line
  const add = async (get: () => Promise<string[]>) => {
    const paths = [...new Set(await attempt(get))];
    if (!paths.length) return;
    setSetting('docFolder', folder);
    const hasPhoto = linkTo?.table === T.Person && m.mainPhoto(T.Person, m.meta(linkTo.guid)!.recId) !== null;
    // main hands back the stored path of a document that is already here instead of copying its file again
    const here = new Map(m.layer.documents.map((d) => [d.path, d.meta] as const));
    const old = paths.flatMap((p) => here.get(p) ?? []);
    const fresh = paths.filter((p) => !here.has(p));
    const isMain = (path: string) => linkTo?.table === T.Person && !hasPhoto && paths.length === 1 && /\.(jpe?g|png|gif|webp|bmp|tiff?|heic)$/i.test(path);
    const linked = new Set(linkTo ? m.documentsOf(linkTo.table, m.meta(linkTo.guid)!.recId).map((l) => l.documentId) : []);
    const edits = fresh.flatMap((path, i): Edit[] => {
      const ref = `d${i}`;
      return [{ op: 'create', ref, table: 'document', cols: { path } }, { op: 'set', target: `$${ref}`, field: F.DocTitle, value: { kind: 'str', text: path.split('/').at(-1)!.replace(/\.[^.]+$/, '') } },
        ...(linkTo ? [{ op: 'link', kind: 'document', from: `$${ref}`, to: linkTo.guid, main: isMain(path) } as Edit] : [])];
    });
    if (linkTo) for (const d of old) if (!linked.has(d.recId)) edits.push({ op: 'link', kind: 'document', from: d.guid!, to: linkTo.guid, main: isMain(m.layer.documents.find((x) => x.meta === d)!.path) });
    const refs = edits.length ? await run(fresh.length === 0 ? 'Прикреплён документ' : fresh.length === 1 ? 'Добавлен документ' : `Добавлены документы: ${fresh.length}`, edits) : {};
    if (!refs) return;
    onClose();
    if (old.length) toast(`Уже есть в древе, вторая копия не нужна: ${old.map((d) => `«${m.documentTitle(d.recId)}»`).join(', ')}.${linkTo && edits.length ? ' Прикреплён имеющийся документ.' : ''}`);
    if (linkTo) return;
    if (refs.d0) setSetting('lastNew', { table: T.Document, guid: refs.d0 }); else if (old[0]) select(T.Document, old[0].recId);
  };
  return <Dialog title="Добавить документы" onClose={onClose}>
    <p className="muted">{doc.rich ? 'Файлы копируются внутрь файла древа при сохранении.' : 'Файлы копируются в папку документов рядом с файлом древа.'} Исходные файлы не меняются.</p>
    <Row label="Подпапка" hint="Можно оставить пустой"><Text value={folder} onChange={setFolder} list="folders" placeholder="например, ГАВО/метрики" /><datalist id="folders">{folders.map((f) => <option key={f} value={f} />)}</datalist></Row>
    <div className={`drop ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const files = [...e.dataTransfer.files]; void add(() => bridge.importDropped(files, folder)); }}>
      <Icon name="documents" size={30} /><span>Перетащите файлы сюда</span><Btn kind="primary" onClick={() => void add(() => bridge.pickDocuments(folder))}>Выбрать файлы…</Btn></div>
  </Dialog>;
}

/** Attaches an existing or new source, document or task to an object. */
export function LinkDialog({ link, to, onClose }: { link: 'source' | 'document' | 'task'; to: Sel; onClose: () => void }) {
  const { m, run, show } = useDoc();
  const options = useOptions(m);
  const [pick, setPick] = useState<Pick>(null);
  const [position, setPosition] = useState('');
  const [quote, setQuote] = useState('');
  const table = link === 'source' ? T.Source : link === 'document' ? T.Document : T.Task;
  const linked = link === 'document' ? new Set(m.documentsOf(to.table, m.meta(to.guid)?.recId ?? -1).map((l) => l.documentId)) : null;
  const free = linked ? options(table).filter((o) => !linked.has(o.id as number)) : options(table);
  const save = async () => {
    if (!pick) return;
    const d = new Draft(m);
    const from = d.target(table, pick)!;
    d.edits.push({ op: 'link', ref: 'link', kind: link, from, to: to.guid });
    if (link === 'source') { if (position.trim()) d.text('$link', F.CitePosition, position); if (quote.trim()) d.text('$link', F.CiteQuote, quote); }
    else if (position.trim()) d.text('$link', link === 'document' ? F.LinkText : F.TaskLinkText, position);
    if (await run(link === 'source' ? 'Добавлена ссылка на источник' : link === 'document' ? 'Привязан документ' : 'Привязана задача', d.edits)) onClose();
  };
  const title = { source: 'Добавить источник', document: 'Привязать документ', task: 'Добавить задачу' }[link];
  return <Dialog title={title} onClose={onClose} onSubmit={() => void save()} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" type="submit" disabled={!pick}>Добавить</Btn></>}>
    {/* above the list, which opens at once and would cover it */}
    {link === 'document' && <Row label=""><Btn icon="plus" onClick={() => { onClose(); show({ kind: 'card', table: T.Document, guid: null, prefill: { linkTo: to } }); }}>Загрузить новые файлы…</Btn></Row>}
    <Row label={{ source: 'Источник', document: 'Документ', task: 'Задача' }[link]}><Picker autoFocus label={title} value={pick} options={free} canCreate={link !== 'document'} onChange={setPick} placeholder={link === 'document' ? 'Название из списка' : 'Название: из списка или новое'} /></Row>
    <Row label={link === 'source' ? 'Где в источнике' : 'Подпись'} {...(link === 'source' ? { hint: 'Лист, страница, номер записи' } : {})}><Text value={position} onChange={setPosition} /></Row>
    {link === 'source' && <Row label="Цитата"><Area value={quote} onChange={setQuote} /></Row>}
  </Dialog>;
}
