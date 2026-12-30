import { useEffect, useState } from 'react';
import type { ManyQuestion } from '../../assistant/assistant.ts';
import { bridge } from './store.tsx';
import { Btn, Check, Dialog } from './ui.tsx';

/** One question of the assistant about many records, with the whole list to look through. */
export function AskMany() {
  const [q, setQ] = useState<(ManyQuestion & { id: number }) | null>(null);
  useEffect(() => bridge.onAsk(setQ), []);
  return q && <Question key={q.id} q={q} />;
}
function Question({ q }: { q: ManyQuestion & { id: number } }) {
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const same = q.rows.every((r) => r.lines.join('\n') === q.rows[0]!.lines.join('\n'));
  const n = q.rows.length - off.size;
  const no = (): void => { void bridge.answerAsk(q.id, null); };
  const lines = (l: readonly string[]) => l.map((x, i) => <span key={i} className={x.startsWith('  •') ? 'sub' : ''}>{x.trim()}</span>);
  return <Dialog title={q.title} onClose={no} wide unsaved={false} footer={<><span className="muted small" role="status">Выбрано: {n} из {q.rows.length}. Отменить можно будет одним действием.</span><span className="grow" /><Btn onClick={no}>Нет</Btn>
    <Btn kind="primary" disabled={n === 0} onClick={() => void bridge.answerAsk(q.id, q.rows.filter((r) => !off.has(r.id)).map((r) => r.id))}>Внести: {n}</Btn></>}>
    {same && <div className="note ask-what">{q.rows.length > 1 && <strong>Всем одинаково</strong>}{lines(q.rows[0]!.lines)}</div>}
    {q.notes.map((t) => <p className="note" key={t}>{t}</p>)}
    <div className="ask-rows">
      <Check value={off.size === 0} onChange={(v) => setOff(v ? new Set() : new Set(q.rows.map((r) => r.id)))}><strong>Все</strong></Check>
      {q.rows.map((r) => <Check key={r.id} value={!off.has(r.id)} onChange={(v) => setOff((s) => { const x = new Set(s); if (v) x.delete(r.id); else x.add(r.id); return x; })}><span className="ask-row">{r.title}{!same && <small>{lines(r.lines)}</small>}</span></Check>)}
    </div>
  </Dialog>;
}
