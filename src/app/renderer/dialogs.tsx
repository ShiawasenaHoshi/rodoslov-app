import { useEffect, useMemo, useState } from 'react';
import type { Edit } from '../../model/edits.ts';
import { F, FIRST_USER_ID, T, USER_TYPE_LABELS } from '../../model/fields.ts';
import { relationship } from '../../model/kinship.ts';
import { makeSearch } from '../../model/search.ts';
import type { HistoryItem } from '../bridge.ts';
import { bridge } from '../bridge-client.ts';
import { SignatureRow } from './authors.tsx';
import { eventTypeOptions, stamp, useOptions } from './cards.tsx';
import { PersonLink } from './inspector.tsx';
import { isMac } from './os.ts';
import { useApp, useDoc } from './store.tsx';
import { Btn, Check, Dialog, Icon, Picker, Row, Segmented, Select, Text } from './ui.tsx';
import type { Pick } from './ui.tsx';

export interface Command { id: string; label: string; keys?: string }
export function Palette({ commands, exec, onClose }: { commands: Command[]; exec: (id: string) => void; onClose: () => void }) {
  const { m, select } = useApp();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const search = useMemo(() => (m ? makeSearch(m) : null), [m]);
  const icon: Record<number, string> = { [T.Person]: 'people', [T.Event]: 'events', [T.Place]: 'places', [T.Source]: 'sources', [T.Document]: 'documents', [T.Clan]: 'clans', [T.Task]: 'tasks' };
  const items = useMemo(() => {
    const cmds = commands.filter((c) => c.label.toLowerCase().includes(q.trim().toLowerCase())).map((c) => ({ key: c.id, icon: 'right', title: c.label, sub: c.keys ?? '', run: () => exec(c.id) }));
    const hits = q.trim() && search ? search(q, 40).map((h) => ({ key: `${h.table}-${h.id}`, icon: icon[h.table] ?? 'right', title: h.title, sub: h.subtitle, run: () => select(h.table, h.id) })) : [];
    return [...hits, ...(q.trim() ? cmds.slice(0, 8) : cmds)];
  }, [q, search, commands]); // eslint-disable-line
  const go = (i: number) => { const it = items[i]; if (it) { onClose(); it.run(); } };
  return <Dialog title="Поиск и команды" onClose={onClose}><div className="palette" onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(items.length - 1, at + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, at - 1)); } if (e.key === 'Enter') { e.preventDefault(); go(at); } }}>
    <input autoFocus value={q} aria-label="Поиск" placeholder="Человек, место, источник, событие или команда" onChange={(e) => { setQ(e.target.value); setAt(0); }} />
    <div role="listbox" className="results">{items.map((it, i) => <button key={it.key} role="option" aria-selected={i === at} className={i === at ? 'at' : ''} ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseMove={() => { if (i !== at) setAt(i); }} onClick={() => go(i)}><Icon name={it.icon} size={16} /><span>{it.title}</span><small>{it.sub}</small></button>)}
      {items.length === 0 && <p className="muted">Ничего не нашлось.</p>}</div></div></Dialog>;
}

export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const { attempt, doc, setDoc } = useDoc();
  const [list, setList] = useState<HistoryItem[]>([]);
  useEffect(() => { void attempt(() => bridge.history()).then((h) => setList(h ?? [])); }, [doc]); // eslint-disable-line
  const act = async (fn: () => ReturnType<typeof bridge.undo>) => { const s = await attempt(fn); if (s) setDoc(s); };
  return <Dialog title="История изменений" onClose={onClose} footer={<><Btn icon="undo" disabled={doc.undo === null} onClick={() => void act(bridge.undo)}>Отменить</Btn><Btn icon="redo" disabled={doc.redo === null} onClick={() => void act(bridge.redo)}>Повторить</Btn><span className="grow" /><Btn onClick={onClose}>Закрыть</Btn></>}>
    {list.length === 0 ? <p className="muted">Правок пока не было.</p> : <ol className="history">{list.map((h) => <li key={h.id} className={h.kind === 'undo' ? 'undone' : ''}><span>{h.kind === 'undo' ? 'Отмена: ' : h.kind === 'redo' ? 'Повтор: ' : ''}{h.summary}</span><small>{stamp(h.at)}</small></li>)}</ol>}
  </Dialog>;
}

export function KinshipDialog({ a, onClose }: { a?: string | undefined; onClose: () => void }) {
  const { m, root, selId, sel } = useDoc();
  const options = useOptions(m)(T.Person);
  const start = a ? (m.meta(a)?.recId ?? null) : sel?.table === T.Person ? selId : null;
  const [x, setX] = useState<Pick>(start === null ? null : { id: start });
  const [y, setY] = useState<Pick>(root !== null && root !== start ? { id: root } : null);
  const [ida, idb] = [x && 'id' in x ? x.id : null, y && 'id' in y ? y.id : null];
  const r = useMemo(() => (ida !== null && idb !== null && ida !== idb ? relationship(m, idb, ida) : null), [m, ida, idb]);
  return <Dialog title="Степень родства" onClose={onClose} footer={<><Btn onClick={() => { setX(y); setY(x); }}>Поменять местами</Btn><span className="grow" /><Btn onClick={onClose}>Закрыть</Btn></>}>
    <Row label="Кем приходится"><Picker label="Первый человек" value={x} options={options} onChange={setX} /></Row><Row label="Кому"><Picker label="Второй человек" value={y} options={options} onChange={setY} /></Row>
    {ida !== null && idb !== null && (r ? <div className="kinship"><strong>{r.term}</strong><p className="muted">{r.description}</p><div>{r.path.map((p) => <PersonLink key={p} id={p} />)}</div></div> : <p className="muted">{ida === idb ? 'Это один и тот же человек.' : 'Связь между этими людьми не найдена.'}</p>)}
  </Dialog>;
}

export function SettingsDialog({ onClose, check }: { onClose: () => void; check: () => void }) {
  const [updates, setUpdates] = useState(false);
  useEffect(() => { void bridge.info().then((i) => setUpdates(i.updates !== null)); }, []);
  const { setting, setSetting, attempt } = useApp();
  const access = setting<'off' | 'read' | 'edit'>('assistant', 'off');
  const [connected, setConnected] = useState<{ client: 'claude' | 'gemini'; command: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const connect = (client: 'claude' | 'gemini'): void => {
    setConnected(null);
    setBusy(true);
    void attempt(async () => ({ client, command: (await bridge.connectAssistant(client)) ?? '' })).then((done) => {
      setBusy(false);
      if (done === null) return;
      if (access === 'off') setSetting('assistant', 'edit');
      setConnected(done);
    });
  };
  return <Dialog title="Настройки" wide onClose={onClose} footer={<><span className="grow" /><Btn kind="primary" onClick={onClose}>Готово</Btn></>}>
    <Row label="Оформление"><Segmented label="Оформление" value={setting('theme', 'auto')} options={[['auto', 'Как в системе'], ['light', 'Светлое'], ['dark', 'Тёмное']]} onChange={(v) => setSetting('theme', v)} /></Row>
    <Row label="Размер текста"><Segmented label="Размер текста" value={setting('zoom', 100)} options={[[90, 'Мелкий'], [100, 'Обычный'], [115, 'Крупный'], [130, 'Очень крупный']]} onChange={(v) => setSetting('zoom', v)} /></Row>
    <SignatureRow />
    <Row label="Карточка"><Check value={setting('allFields', false)} onChange={(v) => setSetting('allFields', v)}>Всегда показывать все поля человека</Check></Row>
    <Row label="При запуске"><Check value={setting('reopen', true)} onChange={(v) => setSetting('reopen', v)}>Открывать последний файл</Check></Row>
    {updates && <Row label="Новые версии"><div className="assistant">
      <Check value={setting('updates', false)} onChange={(v) => setSetting('updates', v)}>Сообщать, когда выйдет новая версия</Check>
      <p className="muted small">Раз в день Родослов спрашивает у GitHub, вышла ли новая версия. О вас, ваших древах и файлах он ничего не сообщает. GitHub, как любой сайт, видит адрес вашего подключения к интернету.</p>
      <div className="buttons"><Btn onClick={check}>Проверить обновления</Btn></div>
    </div></Row>}
    <Row label="Помощник"><Segmented label="Помощник" value={access} options={[['off', 'Выключен'], ['read', 'Отвечает'], ['edit', 'Отвечает и правит']]} onChange={(v) => setSetting('assistant', v)} /></Row>
    <Row label=""><div className="assistant">
      <p className="muted small">Помощник отвечает на вопросы об открытом древе{access === 'read' ? '' : ' и вносит правки по вашей просьбе. Перед каждой правкой Родослов покажет, что изменится, и спросит вас. Внесённое можно отменить, в файл оно попадает после сохранения'}. Всё, что помощник прочитает, в том числе о живых людях, уходит в интернет на серверы его разработчика.</p>
      <div className="buttons">{isMac && <Btn disabled={busy} onClick={() => connect('gemini')}>Подключить Gemini</Btn>}<Btn disabled={busy} onClick={() => connect('claude')}>Подключить Claude</Btn></div>
      {busy && <p role="status" className="muted small">Готовлю подключение, это займёт несколько секунд…</p>}
      {connected?.client === 'claude' && <div role="status"><strong>Claude подключён. Осталось два шага:</strong><ol>
        <li>Закройте Claude полностью{isMac ? ' (⌘Q)' : ''} и откройте снова.</li>
        <li>Начните новый чат и спросите: «Кто есть в моём древе?»</li>
      </ol><p className="muted small">Родослов в это время должен быть открыт.</p></div>}
      {connected?.client === 'gemini' && <GeminiSteps command={connected.command} />}
    </div></Row>
  </Dialog>;
}

/** Gemini lets nobody add a server from outside, so the user does it once; labels are those of its Russian window. */
export function GeminiSteps({ command }: { command: string }) {
  const { attempt } = useApp();
  const [copied, setCopied] = useState('');
  const copy = (what: string, text: string) => <Btn onClick={() => void attempt(async () => { await bridge.copyText(text); return true; }).then((ok) => { if (ok) setCopied(what); })}>{copied === what ? `${what}: скопировано` : `Скопировать ${what === 'Название' ? 'название' : 'команду'}`}</Btn>;
  return <div role="status"><strong>Родослов готов. Теперь один раз добавьте его в Gemini:</strong><ol>
    <li><Btn onClick={() => void attempt(() => bridge.openGemini())}>Открыть Gemini</Btn> Откроется страница «Коннекторы». Нажмите там «+ Пользовательское» и выберите «Локальный MCP-сервер».</li>
    <li>{copy('Название', 'rodoslov')} и вставьте в поле «Название» (⌘V).</li>
    <li>{copy('Команда', command)} и вставьте в поле «Команда». Остальное не трогайте, нажмите «Далее».</li>
    <li>Прокрутите текст до конца, поставьте галочку «Я понимаю и принимаю риски» и нажмите «Подключить».</li>
    <li>В Gemini начните новый чат, наберите @rodoslov, выберите его в подсказке и спросите: «Кто есть в моём древе?»</li>
  </ol><p className="muted small">Добавлять нужно только один раз. Когда спрашиваете Gemini, Родослов должен быть открыт.</p></div>;
}

const FIELD_TABLES = [[T.Person, 'Человек'], [T.Event, 'Событие'], [T.Place, 'Место'], [T.Source, 'Источник'], [T.Document, 'Документ'], [T.Clan, 'Род'], [T.Task, 'Задача']] as const;
/** Own event types with roles, and own fields. */
export function SchemaDialog({ onClose }: { onClose: () => void }) {
  const { m, run } = useDoc();
  const [tab, setTab] = useState<'types' | 'fields'>('types');
  const [name, setName] = useState('');
  const [table, setTable] = useState<number>(T.Person);
  const [kind, setKind] = useState(12);
  const [openType, setOpenType] = useState<number | null>(null);
  const [role, setRole] = useState({ m: '', f: '', type: 0 as 0 | 1 | 2 | 3 });
  const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: text.trim() ? { kind: 'str', text } : null });
  const uses = (id: number) => m.layer.values.filter((v) => v.fieldId === id).length;
  const own = eventTypeOptions(m).filter(([id]) => id >= FIRST_USER_ID);
  return <Dialog title="Типы событий и поля" onClose={onClose} wide unsaved={[name, role.m, role.f].some((s) => s.trim() !== '')}>
    <Segmented label="Раздел" value={tab} options={[['types', 'Типы событий'], ['fields', 'Свои поля']]} onChange={setTab} />
    {tab === 'types' ? <>
      <p className="muted small">Встроенных типов {eventTypeOptions(m).length - own.length}, их список менять нельзя. Здесь можно завести свои, например «Раскулачивание».</p>
      {own.map(([id, title]) => { const g = m.guidOf(T.EventType, id)!; const n = m.layer.events.filter((e) => e.eventTypeId === id).length; return <div className="schema" key={id}>
        <div className="schema-row"><Editable text={title} onSave={(t) => void run('Переименован тип события', [str(g, F.EventTypeName, t)])} /><small>событий: {n}</small><Btn kind="ghost" icon={openType === id ? 'up' : 'down'} onClick={() => setOpenType(openType === id ? null : id)}>Роли</Btn><Btn kind="ghost" icon="trash" title={n ? 'Сначала удалите события этого типа' : 'Удалить тип'} disabled={n > 0} onClick={() => void run('Удалён тип события', [{ op: 'delete', target: g }])} /></div>
        {openType === id && <div className="roles">{m.layer.eventRoles.filter((r) => r.eventTypeId === id).map((r) => { const used = m.layer.participations.some((p) => p.roleId === r.ref.recId); return <div className="schema-row" key={r.ref.recId}><span>{m.roleName(r.ref.recId, 1)}{m.roleName(r.ref.recId, 2) !== m.roleName(r.ref.recId, 1) ? ` / ${m.roleName(r.ref.recId, 2)}` : ''}</span><Btn kind="ghost" icon="trash" title={used ? 'Роль используется в событиях' : 'Удалить роль'} disabled={used} onClick={() => void run('Удалена роль', [{ op: 'delete', target: r.meta!.guid }])} /></div>; })}
          <div className="schema-row"><Text value={role.m} onChange={(v) => setRole({ ...role, m: v })} placeholder="Мужское название роли" /><Text value={role.f} onChange={(v) => setRole({ ...role, f: v })} placeholder="Женское" /><Btn icon="plus" disabled={!role.m.trim() && !role.f.trim()} onClick={() => void run('Добавлена роль', [{ op: 'create', ref: 'r', table: 'eventRole', cols: { eventType: id, roleType: role.type, isMain: true } }, str('$r', F.RoleMale, role.m), str('$r', F.RoleFemale, role.f)]).then((r) => { if (r) setRole({ m: '', f: '', type: 0 }); })}>Роль</Btn></div></div>}</div>; })}
      <div className="schema-row"><Text value={name} onChange={setName} placeholder="Название нового типа" /><Btn icon="plus" disabled={!name.trim()} onClick={() => void run('Добавлен тип события', [{ op: 'create', ref: 't', table: 'eventType' }, str('$t', F.EventTypeName, name)]).then((r) => { if (r) setName(''); })}>Тип события</Btn></div>
    </> : <>
      <p className="muted small">Свои поля видны и в других программах, которые открывают .atdb.</p>
      {m.fields.filter((f) => f.user).map((f) => { const g = m.guidOf(T.Field, f.id)!; const n = uses(f.id); return <div className="schema-row" key={f.id}><Editable text={f.label} onSave={(t) => void run('Переименовано поле', [str(g, F.FieldName, t)])} /><small>{FIELD_TABLES.find(([t]) => t === f.table)?.[1]} · заполнено: {n}</small><Btn kind="ghost" icon="trash" title={n ? 'Поле заполнено у записей; сначала очистите его' : 'Удалить поле'} disabled={n > 0} onClick={() => void run('Удалено поле', [{ op: 'delete', target: g }])} /></div>; })}
      <div className="schema-row"><Text value={name} onChange={setName} placeholder="Название нового поля" /><Select label="Где" value={table} options={FIELD_TABLES} onChange={setTable} /><Select label="Вид" value={kind} options={USER_TYPE_LABELS} onChange={setKind} /><Btn icon="plus" disabled={!name.trim()} onClick={() => void run('Добавлено поле', [{ op: 'create', ref: 'f', table: 'field', cols: { tableCode: table, dataType: kind, ...(table === T.Person ? { area: 'MF' } : {}) } }, str('$f', F.FieldName, name)]).then((r) => { if (r) setName(''); })}>Поле</Btn></div>
    </>}
  </Dialog>;
}
function Editable({ text, onSave }: { text: string; onSave: (t: string) => void }) {
  const [v, setV] = useState(text);
  useEffect(() => setV(text), [text]);
  return <input value={v} aria-label="Название" onChange={(e) => setV(e.target.value)} onBlur={() => { if (v.trim() && v !== text) onSave(v); else setV(text); }} />;
}
