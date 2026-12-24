import { useEffect, useMemo, useState } from 'react';
import type { ChangeRow } from '../../core/rodo/sign.ts';
import { authorText, dayText, guidTitle, HIDDEN, homeOf, slotLabel, toConfirm, valueText } from '../../model/fact-text.ts';
import { T } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { bridge } from '../bridge-client.ts';
import { useApp, useDoc } from './store.tsx';
import { Btn, Dialog, Row, Text } from './ui.tsx';

const HOW: Readonly<Record<string, string>> = { confirm: 'подтверждено', merge: 'при объединении файлов', import: 'добавлено из файла', outside: 'правка вне Родослова' };
const said = (r: Parameters<typeof authorText>[0] & { at: string; how: string }, me: string): string => [authorText(r, me), dayText(r.at), HOW[r.how]].filter(Boolean).join(', ');

/** «ИИ» beside a value an AI has set and no human has confirmed. */
export function AiMark({ guid, slot }: { guid: string | null; slot: string }) {
  const { doc, setting } = useDoc();
  const a = guid ? doc.authors[guid]?.[slot] : undefined;
  return a?.kind === 'ai' ? <span className="ai-mark" title={`${said(a, setting('signatureId', ''))}. Человек ещё не подтвердил.`}>ИИ</span> : null;
}

/** The record itself and, for a person, the events and roles it lives by. */
function records(m: Model, table: number, id: number, guid: string): { guid: string; title: string }[] {
  if (table !== T.Person) return [{ guid, title: '' }];
  return [{ guid, title: '' }, ...m.eventsOf(id).flatMap((p) => { const e = m.guidOf(T.Event, p.eventId)!; const title = m.eventTitle(p.eventId); return [{ guid: e, title }, { guid: p.meta.guid, title: `${title}, участие` }]; })];
}

export function Authors({ table, id, guid }: { table: number; id: number; guid: string }) {
  const { doc, m, attempt, setDoc, show, setting } = useDoc();
  const me = setting('signatureId', '');
  const own = useMemo(() => records(m, table, id, guid), [m, table, id, guid]);
  if (!doc.rich) return null;
  const lines = own.flatMap((o) => Object.entries(doc.authors[o.guid] ?? {}).filter(([s, a]) => (!HIDDEN.has(s) || toConfirm(doc.authors[o.guid]!).includes(s)) && (s !== 'x' || o.title === '' || a.kind === 'ai')).map(([slot, a]) => ({ ...o, slot, a, label: [o.title, slot === 'x' ? 'запись заведена' : slotLabel([m], slot)].filter(Boolean).join(': ') })));
  const ai = lines.filter((l) => l.a.kind === 'ai');
  const confirm = async (list: typeof lines) => {
    const by = new Map<string, string[]>();
    for (const l of list) by.set(l.guid, [...(by.get(l.guid) ?? []), l.slot]);
    for (const [g, slots] of by) { const s = await attempt(() => bridge.confirm(g, slots)); if (!s) return; setDoc(s); }
  };
  return <section className="insp authors"><header><h3>Кто вносил</h3><button className="linkish" onClick={() => show({ kind: 'changes', guid })}>Все правки</button></header>
    {lines.length === 0 ? <p className="none">Всё пришло вместе с файлом, автор неизвестен.</p> : <>
      {ai.length > 0 && <div className="ai-note"><span>Поставил ИИ и никто не подтвердил: {ai.length}</span><Btn onClick={() => void confirm(ai)}>Подтвердить всё</Btn></div>}
      <details open={ai.length > 0}><summary>По значениям ({lines.length})</summary><dl className="facts">{lines.map((l) => <div key={`${l.guid} ${l.slot}`}><dt>{l.label}</dt><dd title={l.a.note ?? undefined}>{said(l.a, me)}{l.a.kind === 'ai' && <button className="linkish" title="Поставить под значением свою подпись" onClick={() => void confirm([l])}>Подтвердить</button>}</dd></div>)}</dl></details></>}
  </section>;
}

export function ChangesDialog({ guid, onClose }: { guid: string; onClose: () => void }) {
  const { m, attempt, setting } = useDoc();
  const [list, setList] = useState<(ChangeRow & { title: string })[] | null>(null);
  const meta = m.meta(guid);
  useEffect(() => {
    const own = meta ? records(m, meta.recTable, meta.recId, guid) : [{ guid, title: '' }];
    void attempt(() => Promise.all(own.map(async (o) => (await bridge.changesOf(o.guid)).map((r) => ({ ...r, title: o.title }))))).then((all) => setList((all ?? []).flat().filter((r) => !HIDDEN.has(r.slot)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))));
  }, [guid]); // eslint-disable-line
  const text = (slot: string, v: string | null): string => (v === null ? 'пусто' : valueText([m], slot, v) || 'пусто');
  return <Dialog title={`Правки: ${guidTitle([m], guid)}`} wide onClose={onClose}>
    {list?.length === 0 && <p className="muted">Правок не было: всё пришло вместе с файлом.</p>}
    <ol className="history changes">{list?.map((r) => <li key={r.id}><span><strong>{[r.title, r.slot === 'x' ? (r.new === null ? 'запись удалена' : 'запись заведена') : slotLabel([m], r.slot)].filter(Boolean).join(': ')}</strong>
      {r.slot !== 'x' && (r.how === 'confirm' ? <span>{text(r.slot, r.new)}</span> : <span><s>{text(r.slot, r.old)}</s> → {text(r.slot, r.new)}</span>)}{r.note && <em className="muted">{r.note}</em>}</span><small>{said(r, setting('signatureId', ''))}</small></li>)}</ol></Dialog>;
}

/** What something else than Rodoslov has done to the file since the last save. */
export function OutsideDialog({ onClose }: { onClose: () => void }) {
  const { doc, m, select } = useDoc();
  const o = doc.outside;
  if (!o) return null;
  const by = new Map<string, string[]>();
  for (const f of o.facts) if (!HIDDEN.has(f.slot)) { const home = homeOf([m], f.guid)?.guid ?? f.guid; by.set(home, [...(by.get(home) ?? []), slotLabel([m], f.slot)]); }
  return <Dialog title="Файл меняли вне Родослова" wide onClose={onClose}>
    <p>{o.declared.length ? `О себе сообщили: ${o.declared.map((d) => `${authorText(d)}${d.note ? ` (${d.note})` : ''}`).join(', ')}.` : 'Кто это сделал, в файле не сказано.'} Эти правки не считаются решением человека, пока вы их не подтвердите.</p>
    {o.forged > 0 && <p className="note bad">Подписано именем человека, но не в Родослове: {o.forged}. Такие подписи заменены на «автор неизвестен».</p>}
    {o.lost > 0 && <p className="note bad">Пропало или изменено подписей: {o.lost}.</p>}
    <div className="outside">{[...by].slice(0, 200).map(([g, slots]) => { const x = m.meta(g); return <div key={g}>{x ? <button className="linkish" onClick={() => { onClose(); select(x.recTable, x.recId); }}>{guidTitle([m], g)}</button> : <span>{guidTitle([m], g)}</span>}<small className="muted">{[...new Set(slots)].join(', ')}</small></div>; })}</div>
    {by.size > 200 && <p className="muted">И ещё записей: {by.size - 200}.</p>}
  </Dialog>;
}

export function SignatureRow() {
  const { setting, setSetting } = useApp();
  const [account, setAccount] = useState('');
  useEffect(() => { void bridge.info().then((i) => setAccount(i.account)); }, []);
  return <Row label="Ваша подпись" hint="Ставится сама под каждой вашей правкой в файлах .rodo, её увидит тот, кому вы отдадите файл. Пустое поле — имя из учётной записи компьютера. Правки помощника всегда подписываются как ИИ."><Text value={setting('signature', '')} placeholder={account || 'Имя'} onChange={(v) => setSetting('signature', v)} /></Row>;
}
