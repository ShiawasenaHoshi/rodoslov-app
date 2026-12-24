import { useEffect, useMemo, useRef, useState } from 'react';
import type { MergeAnswers, MergeChoices, MergeRow, MergeSideInfo, MergeView } from '../bridge.ts';
import { bridge } from '../bridge-client.ts';
import { fileName, folderName } from './os.ts';
import { useApp } from './store.tsx';
import { Btn, Dialog, Icon, MenuButton, Row } from './ui.tsx';

type Side = 'left' | 'right';
const PAIRS = 'pairs';
/** «Объединить с другим файлом»: two files, a list of what differs, and a new file. */
export function MergeFilesDialog({ onClose }: { onClose: () => void }) {
  const { doc, attempt, setDoc, busy, show } = useApp();
  const [files, setFiles] = useState<{ left: string | null; right: string | null; base: string | null }>({ left: doc?.file ?? null, right: null, base: null });
  const [view, setView] = useState<MergeView | null>(null);
  const [answers, setAnswers] = useState<MergeAnswers>({});
  const [choices, setChoices] = useState<MergeChoices>({});
  const [done, setDone] = useState<{ file: string; missing: string[]; renamed: { from: string; to: string }[] } | null>(null);
  useEffect(() => () => { void bridge.mergeClose(); }, []);
  const pick = (which: keyof typeof files) => void attempt(() => bridge.mergePick()).then((f) => { if (f) setFiles((x) => ({ ...x, [which]: f })); });
  const compare = async (a: MergeAnswers) => { const v = await attempt(() => bridge.mergeStart(files.left!, files.right!, files.base, a)); if (!v) return;
    // with other pairs a question may keep its name and be about other values
    const said = (r: MergeRow | undefined): string => (r ? JSON.stringify([r.left.text, r.right.text]) : '');
    const [old, now] = [view, v].map((x) => new Map(x?.rows.map((r) => [r.id, r])));
    setChoices((c) => Object.fromEntries(Object.entries(c).filter(([id]) => now!.has(id) && said(old!.get(id)) === said(now!.get(id)))));
    setAnswers(a);
    setView(v);
  };
  const unsaved = doc?.dirty && [files.left, files.right].includes(doc.file);
  const openResult = () => void attempt(() => bridge.open(done!.file)).then((s) => { if (s) { onClose(); setDoc(s); } });

  const decided = Object.keys(choices).length + Object.keys(answers).length;
  const leave = (then: () => void) => { if (decided === 0) then(); else show({ kind: 'confirm', title: 'Бросить объединение?', text: `Решений принято: ${decided}. Они не сохранятся.`, ok: 'Бросить', danger: true, run: then }); };
  if (done) return <Dialog title="Файлы объединены" onClose={onClose} footer={<><span className="grow" /><Btn onClick={onClose}>Закрыть</Btn><Btn kind="primary" onClick={openResult}>Открыть результат</Btn></>}>
    <p>Результат записан в «{fileName(done.file)}». Исходные файлы не изменились.</p>
    {done.renamed.length > 0 && <p className="note">Под одним именем лежали разные документы, поэтому сохранены оба, а один переименован: {done.renamed.map((r) => `«${r.from}» → «${r.to}»`).join(', ')}.</p>}
    {done.missing.length > 0 && <p className="note bad">Этих документов не было ни в одном из файлов: {done.missing.slice(0, 10).join(', ')}{done.missing.length > 10 ? ` и ещё ${done.missing.length - 10}` : ''}.</p>}
  </Dialog>;
  if (view) return <Compare view={view} answers={answers} choices={choices} setChoices={setChoices} busy={busy} onClose={() => leave(onClose)} onBack={() => leave(() => { setView(null); setChoices({}); setAnswers({}); })}
    answer={(a) => void compare(a)} create={() => void attempt(() => bridge.mergeCreate(choices)).then((r) => { if (r) setDone(r); })} />;

  const slot = (which: keyof typeof files, label: string, hint: string) => <Row label={label} hint={hint}><div className="inline"><span className="grow merge-file" title={files[which] ?? ''}>{files[which] ? <><strong>{fileName(files[which])}</strong><small>{folderName(files[which])}</small></> : <span className="muted">не выбран</span>}</span>
    {which === 'base' && files.base && <Btn icon="close" kind="ghost" title="Убрать" onClick={() => setFiles({ ...files, base: null })} />}<Btn onClick={() => pick(which)}>Выбрать…</Btn></div></Row>;
  return <Dialog title="Объединить два файла" wide onClose={onClose} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" disabled={!files.left || !files.right || !!unsaved || busy} onClick={() => void compare({})}>Сравнить</Btn></>}>
    <p className="muted">Две версии одного древа сойдутся в третьем файле. Эти два останутся как есть.</p>
    {slot('left', 'Первый файл', '')}{slot('right', 'Второй файл', '')}
    {slot('base', 'Общая старая версия', 'Не обязательно. С ней программа поймёт, кто что менял, и задаст меньше вопросов.')}
    {unsaved && <p className="note">В открытом файле есть несохранённые правки. <button className="linkish" onClick={() => void attempt(() => bridge.save()).then((s) => { if (s) setDoc(s); })}>Сохранить</button>, чтобы они вошли в объединение.</p>}
  </Dialog>;
}

function Compare({ view, answers, choices, setChoices, busy, onClose, onBack, answer, create }: { view: MergeView; answers: MergeAnswers; choices: MergeChoices; setChoices: (c: MergeChoices) => void; busy: boolean; onClose: () => void; onBack: () => void; answer: (a: MergeAnswers) => void; create: () => void }) {
  const [last, setLast] = useState<{ text: string; before: MergeChoices } | null>(null);
  const byGroup = useMemo(() => { const m = new Map<string, MergeRow[]>(); for (const r of view.rows) { const l = m.get(r.group); if (l) l.push(r); else m.set(r.group, [r]); } return m; }, [view]);
  const ask = view.groups.filter((g) => byGroup.get(g.guid)!.some((r) => r.conflict));
  const auto = view.groups.filter((g) => !ask.includes(g));
  const open = view.rows.filter((r) => r.conflict && !choices[r.id]);
  const isOpen = (guid: string): boolean => byGroup.get(guid)!.some((r) => r.conflict && !choices[r.id]);
  const settledPairs = Object.entries(answers).length;
  const [at, setAt] = useState<string | null>(ask[0]?.guid ?? (view.guesses.length ? PAIRS : auto[0]?.guid ?? null));
  // an answered pair may take a record away or bring another one in
  const shown = at === PAIRS || (at !== null && byGroup.has(at)) ? at : ask[0]?.guid ?? auto[0]?.guid ?? null;
  const rows = shown === null || shown === PAIRS ? [] : byGroup.get(shown)!;
  const group = view.groups.find((g) => g.guid === shown);
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => { pane.current?.scrollTo(0, 0); }, [shown]);
  const choose = (list: readonly MergeRow[], side: (r: MergeRow) => Side | 'both' | null, text?: string) => {
    const next = { ...choices };
    for (const r of list) { const s = side(r); if (s) next[r.id] = s; }
    if (text) setLast({ text: `${text}: решено ${Object.keys(next).length - Object.keys(choices).length}`, before: choices }); else setLast(null);
    setChoices(next);
  };
  const newer = (r: MergeRow): Side | null => (r.left.at && r.right.at && !r.left.odd && !r.right.odd && r.left.at !== r.right.at ? (r.left.at > r.right.at ? 'left' : 'right') : null);
  const human = (r: MergeRow): Side | null => (r.left.human !== r.right.human ? (r.left.human ? 'left' : 'right') : null);
  const nextOpen = () => { const i = ask.findIndex((g) => g.guid === shown); const g = [...ask.slice(i + 1), ...ask].find((x) => isOpen(x.guid)); if (g) setAt(g.guid); };
  const item = (g: { guid: string; title: string }, mark: 'open' | 'done' | 'auto') => <button key={g.guid} className={g.guid === shown ? 'on' : ''} aria-current={g.guid === shown} onClick={() => setAt(g.guid)}>
    <span className={`dot ${mark}`} aria-label={mark === 'open' ? 'не решено' : mark === 'done' ? 'решено' : undefined}>{mark === 'done' ? '✓' : ''}</span><span>{g.title}</span></button>;
  return <Dialog title="Объединение файлов" wide="full" onClose={onClose} unsaved={Object.keys(choices).length + settledPairs > 0} footer={<>
    <Btn icon="back" kind="ghost" onClick={onBack}>Другие файлы</Btn>
    <MenuButton kind="" icon="down" label="Решить оставшиеся" title="Решить все оставшиеся вопросы сразу" items={open.length === 0 ? [{ label: 'Всё уже решено', disabled: true }] : [
      { label: `Везде взять из «${view.left}»`, run: () => choose(open, () => 'left', 'Взято из первого файла') }, { label: `Везде взять из «${view.right}»`, run: () => choose(open, () => 'right', 'Взято из второго файла') },
      { label: 'Где новее', disabled: !open.some(newer), run: () => choose(open, newer, 'Взято более новое') }, { label: 'Где решал человек', disabled: !open.some(human), run: () => choose(open, human, 'Взято решение человека') }]} />
    {last && <span className="muted">{last.text}. <button className="linkish" onClick={() => { setChoices(last.before); setLast(null); }}>Вернуть</button></span>}
    <span className="grow" /><span role="status" className={open.length ? '' : 'muted'}>{open.length ? `Осталось решить: ${open.length}` : 'Вопросов не осталось'}</span>
    {open.length > 0 && <Btn onClick={nextOpen}>Следующий вопрос</Btn>}<Btn kind="primary" disabled={open.length > 0 || busy} onClick={create}>Создать файл…</Btn></>}>
    <div className="mf">
      <nav aria-label="Различия">
        <h3>Нужно решить<small>{open.length ? `${open.length} из ${view.rows.filter((r) => r.conflict).length}` : ask.length ? 'готово' : 'нечего'}</small></h3>{ask.map((g) => item(g, isOpen(g.guid) ? 'open' : 'done'))}
        {(view.guesses.length > 0 || settledPairs > 0) && <><h3>Похоже на одно и то же<small>{view.guesses.length}</small></h3><button className={shown === PAIRS ? 'on' : ''} onClick={() => setAt(PAIRS)}><span className="dot auto" /><span>Возможные пары людей</span></button></>}
        <h3>Изменится само<small>{auto.length}</small></h3>{auto.map((g) => item(g, 'auto'))}
      </nav>
      <div className="mf-pane" ref={pane}>
        {shown === PAIRS ? <Pairs view={view} answers={answers} answer={answer} busy={busy} /> : !group ? <div className="blank">{view.leftOnly > 0 ? <><h3>Решать нечего</h3><p>Всё, что есть во втором файле, есть и в первом. Только в первом записей и правок: {view.leftOnly}, они останутся.</p></> : <><h3>Различий нет</h3><p>Файлы говорят одно и то же.</p></>}</div> : <>
          <h2>{group.title}</h2>
          <div className="mf-row mf-head"><span />{(['left', 'right'] as const).map((s) => <div key={s}><strong title={view[s]}>{view[s]}</strong>{group.edited[s] && <small>запись правили {group.edited[s]}</small>}
            {rows.length > 1 && <button className="linkish" onClick={() => choose(rows, () => s)}>Взять всё отсюда</button>}</div>)}</div>
          {rows.map((r) => <Difference key={r.id} r={r} view={view} choice={choices[r.id] ?? r.side} chosen={choices[r.id] !== undefined} choose={(s) => choose([r], () => s)} />)}
        </>}
      </div>
    </div>
  </Dialog>;
}

function Difference({ r, view, choice, chosen, choose }: { r: MergeRow; view: MergeView; choice: Side | 'both' | null; chosen: boolean; choose: (s: Side | 'both') => void }) {
  const cell = (s: Side, x: MergeSideInfo) => <label className={`mf-cell ${choice === s || choice === 'both' ? 'on' : ''}`}><input type="radio" name={r.id} aria-label={[`${r.label}: ${view[s]}`, x.text || 'пусто', x.by].filter(Boolean).join(', ')} checked={choice === s} onChange={() => choose(s)} />
    <span>{x.text ? <span className="mf-text">{x.text}</span> : <span className="muted">пусто</span>}{x.by && <small>{x.by}{x.odd && <b title="Дата в будущем или раньше предыдущей правки"> · дата странная</b>}</small>}</span></label>;
  return <div className={`mf-row ${r.conflict && !choice ? 'open' : ''}`} role="radiogroup" aria-label={r.label}>
    <div className="mf-label"><strong>{r.label}</strong><small className={r.conflict ? 'why' : ''}>{r.conflict ?? (chosen ? 'Выбрано вами' : 'Изменено только в одном файле')}</small>{r.base !== null && <small>Было: {r.base || 'пусто'}</small>}{r.more > 0 && <small>Вместе с этим связанных записей: {r.more}</small>}</div>
    {cell('left', r.left)}{cell('right', r.right)}
    {r.both && <label className="mf-both"><input type="radio" name={r.id} checked={choice === 'both'} onChange={() => choose('both')} />Оставить оба текста, один под другим</label>}
  </div>;
}

function Pairs({ view, answers, answer, busy }: { view: MergeView; answers: MergeAnswers; answer: (a: MergeAnswers) => void; busy: boolean }) {
  const said = Object.keys(answers).length;
  return <><h2>Возможные пары людей</h2><p className="muted">Имена совпадают, но полной уверенности нет. Без ответа в результате останутся два разных человека.</p>
    {said > 0 && <p className="muted">Отвечено: {said}. <button className="linkish" onClick={() => answer({})}>Начать заново</button></p>}
    {view.guesses.length > 1 && <p><Btn disabled={busy} onClick={() => answer({ ...answers, ...Object.fromEntries(view.guesses.map((g) => [g.right, g.left])) })}>Все пары — одни и те же люди</Btn></p>}
    {view.guesses.map((g) => <div className="mf-pair" key={g.right}><div><strong>{g.leftText}</strong><small>{view.left}</small></div><Icon name="link" /><div><strong>{g.rightText}</strong><small>{view.right}</small></div><small className="muted">{g.why}</small>
      <Btn disabled={busy} onClick={() => answer({ ...answers, [g.right]: g.left })}>Один человек</Btn><Btn disabled={busy} onClick={() => answer({ ...answers, [g.right]: null })}>Разные</Btn></div>)}
    {view.guesses.length === 0 && <p className="muted">Все пары разобраны.</p>}</>;
}
