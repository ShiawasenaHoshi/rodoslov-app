import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { NoteLine, UpdateAction, UpdateState } from '../bridge.ts';
import { bridge, useApp } from './store.tsx';
import { Btn, Dialog } from './ui.tsx';

export interface Updates { state: UpdateState | null; act: (a: UpdateAction) => void; ask: boolean; answer: (yes: boolean) => void }
export function useUpdates(): Updates {
  const { toast, setSetting } = useApp();
  const [state, setState] = useState<UpdateState | null>(null);
  const [ask, setAsk] = useState(false);
  useEffect(() => bridge.onUpdate(setState), []);
  useEffect(() => { void bridge.info().then((i) => setAsk(i.updates?.ask ?? false)); }, []);
  // not through `attempt`: a slow network must not make the window look busy
  const act = useCallback((a: UpdateAction) => { void bridge.update(a).then((text) => { if (text) toast(text); }, (e: unknown) => toast(e instanceof Error ? e.message : String(e), true)); }, [toast]);
  return { state, act, ask, answer: (yes) => { setAsk(false); setSetting('updates', yes); } };
}

const mb = (bytes: number): number => Math.round(bytes / 1_000_000);
const Card = ({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) => <section className="update-card" aria-label={title}><div role="status"><strong>{title}</strong>{text}</div><div className="buttons">{children}</div></section>;

/** Quiet: takes no focus and stays away while a dialog is open. */
export function UpdateCard({ u, news }: { u: Updates; news: () => void }) {
  const { state: s, act } = u;
  if (s?.shown) {
    const later = <Btn onClick={() => act('later')}>Позже</Btn>;
    switch (s.phase) {
      case 'available': return <Card title={`Вышел Родослов ${s.version}`} text={<>{s.error ? <p className="error" role="alert">{s.error}</p> : s.notes[0] && <p className="muted clamp">{s.notes[0].text}</p>}{s.notes.length > 0 && <button className="linkish" onClick={news}>Что нового</button>}</>}>{later}<Btn kind="primary" onClick={() => act('update')}>{s.way === 'install' ? 'Обновить' : 'Скачать'}</Btn></Card>;
      case 'downloading': return <section className="update-card" aria-label="Загрузка новой версии"><strong>Скачиваю версию {s.version}</strong><progress aria-label="Скачано" value={s.done} max={s.all} /><p className="muted">{mb(s.done)} из {mb(s.all)} МБ. Можно работать дальше.</p><div className="buttons"><Btn onClick={() => act('cancel')}>Отмена</Btn></div></section>;
      case 'ready': return <Card title={`Версия ${s.version} готова`} text={<p className="muted">Родослов закроется и откроется снова. Если есть несохранённые правки, сначала спросит о них.</p>}>{later}<Btn kind="primary" onClick={() => act('install')}>Перезапустить и обновить</Btn></Card>;
      case 'installing': return <Card title={`Проверяю версию ${s.version}`} text={<p className="muted">Это займёт несколько секунд. Потом Родослов перезапустится.</p>}>{null}</Card>;
      case 'onquit': return <Card title={`Версия ${s.version} готова`} text={<p className="muted">Она установится, когда вы закроете Родослов.</p>}><Btn onClick={() => act('later')}>Понятно</Btn><Btn kind="primary" onClick={() => act('install')}>Перезапустить сейчас</Btn></Card>;
      case 'opened': return <Card title={`Версия ${s.version} скачивается в браузере`} text={<p className="muted">{s.steps}</p>}><Btn kind="primary" onClick={() => act('later')}>Понятно</Btn></Card>;
      default: return null;
    }
  }
  if (!u.ask) return null;
  return <Card title="Сообщать о новых версиях?" text={<p className="muted">Раз в день Родослов будет спрашивать у GitHub, вышла ли новая версия. О вас и ваших древах он ничего не сообщает.</p>}><Btn onClick={() => u.answer(false)}>Нет</Btn><Btn kind="primary" onClick={() => u.answer(true)}>Да, сообщать</Btn></Card>;
}

function Notes({ lines }: { lines: NoteLine[] }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const { kind, text } = lines[i]!;
    if (kind !== 'item') { out.push(kind === 'head' ? <h3 key={i}>{text}</h3> : <p key={i}>{text}</p>); continue; }
    const items = [text];
    while (lines[i + 1]?.kind === 'item') items.push(lines[++i]!.text);
    out.push(<ul key={i}>{items.map((t, n) => <li key={n}>{t}</li>)}</ul>);
  }
  return <div className="release-notes">{out}</div>;
}
export function NewsDialog({ u, onClose }: { u: Updates; onClose: () => void }) {
  const s = u.state;
  if (!s) return null;
  const go = (a: UpdateAction) => { onClose(); u.act(a); };
  return <Dialog title={`Что нового в версии ${s.version}`} onClose={onClose} footer={<>{s.phase === 'available' && <Btn kind="ghost" onClick={() => go('skip')}>Пропустить эту версию</Btn>}<span className="grow" />
    {s.phase === 'available' ? <><Btn onClick={() => go('later')}>Позже</Btn><Btn kind="primary" onClick={() => go('update')}>{s.way === 'install' ? 'Обновить' : 'Скачать'}</Btn></> : <Btn onClick={onClose}>Закрыть</Btn>}</>}><Notes lines={s.notes} /></Dialog>;
}
