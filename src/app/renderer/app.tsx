import { AskMany } from './ask-many.tsx';
import { Component, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { T } from '../../model/fields.ts';
import type { DocState } from '../bridge.ts';
import { bridge } from '../bridge-client.ts';
import { CardDialog, DocumentAddDialog, LinkDialog } from './cards.tsx';
import { NewsDialog, UpdateCard, useUpdates } from './updates.tsx';
import { HistoryDialog, KinshipDialog, Palette, SchemaDialog, SettingsDialog } from './dialogs.tsx';
import type { Command } from './dialogs.tsx';
import { Inspector } from './inspector.tsx';
import { ListSection } from './lists.tsx';
import { ChangesDialog, OutsideDialog } from './authors.tsx';
import { MergeFilesDialog } from './merge.tsx';
import { CalendarSection, ChecksSection, DuplicatesSection, MergeDialog, StatsSection } from './analysis.tsx';
import { GedcomExportDialog, GedcomImportDialog, ReportsSection, SaveFilteredDialog } from './reports.tsx';
import { useApp } from './store.tsx';
import type { Section } from './store.tsx';
import { fileName, folderName, isMac, keys } from './os.ts';
import { TreeSection } from './tree.tsx';
import { Btn, Dialog, Icon } from './ui.tsx';
import { Viewer } from './viewer.tsx';

const NAV: readonly (readonly [Section, string])[] = [['people', 'Люди'], ['tree', 'Древо'], ['events', 'События'], ['documents', 'Документы'], ['places', 'Места'], ['sources', 'Источники'], ['clans', 'Роды'], ['tasks', 'Задачи']];
const NAV2: readonly (readonly [Section, string])[] = [['reports', 'Отчёты'], ['calendar', 'Памятные даты'], ['stats', 'Статистика'], ['checks', 'Замечания'], ['duplicates', 'Дубли']];
const COMMANDS: Command[] = [
  ...[...NAV, ...NAV2].map(([s, l]) => ({ id: `go:${s}`, label: `Раздел: ${l}` })), { id: 'addPerson', label: 'Добавить человека', keys: keys('⌘N') }, { id: 'addEvent', label: 'Добавить событие', keys: keys('⌘E') }, { id: 'addDocument', label: 'Добавить документ', keys: keys('⌘D') },
  { id: 'addPlace', label: 'Добавить место' }, { id: 'addSource', label: 'Добавить источник' }, { id: 'addClan', label: 'Добавить род' }, { id: 'addTask', label: 'Добавить задачу' },
  { id: 'save', label: 'Сохранить', keys: keys('⌘S') }, { id: 'saveAs', label: 'Сохранить как…', keys: keys('⇧⌘S') }, { id: 'toRodo', label: 'Сохранить вместе с документами в одном файле .rodo' }, { id: 'exportAtdb', label: 'Экспорт в .atdb' }, { id: 'mergeFiles', label: 'Объединить с другим файлом' }, { id: 'history', label: 'История изменений' }, { id: 'kinship', label: 'Степень родства' }, { id: 'schema', label: 'Типы событий и поля' },
  { id: 'exportGedcom', label: 'Экспорт GEDCOM' }, { id: 'importGedcom', label: 'Импорт GEDCOM' }, { id: 'addFrom', label: 'Добавить данные из файла' }, { id: 'archive', label: 'Создать архив' }, { id: 'treeFold', label: 'Свернуть всё древо до прямой линии' }, { id: 'treeUnfold', label: 'Развернуть всё древо' }, { id: 'print', label: 'Печать и PDF', keys: keys('⌘P') }, { id: 'settings', label: 'Настройки', keys: keys('⌘,') },
];

/** One broken screen must not take unsaved work with it. */
class Guard extends Component<{ children: ReactNode; name: string; dialog?: () => void }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidUpdate(p: { name: string }) { if (p.name !== this.props.name && this.state.error) this.setState({ error: null }); }
  override render() {
    if (this.state.error && this.props.dialog) return <Dialog title="Окно не открылось" onClose={this.props.dialog}><p>Данные не пострадали. Подробности: {this.state.error.message}</p></Dialog>;
    return this.state.error ? <main className="section"><div className="blank"><h3>Этот экран не открылся</h3><p className="muted">Данные не пострадали, другие разделы работают. Подробности: {this.state.error.message}</p><Btn onClick={() => this.setState({ error: null })}>Попробовать снова</Btn></div></main> : this.props.children;
  }
}

export function App({ recent, problem }: { recent: string[]; problem: string | null }) {
  const a = useApp();
  const { doc, m, section, go, show, hide, dialogs, attempt, setDoc, toast } = a;
  useEffect(() => { if (problem) toast(problem, true); }, []); // eslint-disable-line
  const theme = a.setting('theme', 'auto');
  const zoom = a.setting('zoom', 100);
  useEffect(() => { document.documentElement.dataset.theme = theme; document.documentElement.style.fontSize = `${zoom}%`; }, [theme, zoom]);

  const updates = useUpdates();
  const load = (fn: () => Promise<DocState | null>) => void attempt(fn).then((s) => { if (s) setDoc(s); });
  const exec = (id: string) => {
    if (id.startsWith('go:')) { if (doc) go(id.slice(3) as Section); return; }
    if (id === 'open') return load(() => bridge.open());
    if (id === 'new') return load(() => bridge.create());
    if (id === 'restore') return load(() => bridge.restore());
    if (id === 'settings') return show({ kind: 'settings' });
    if (id === 'checkUpdates') { if (dialogs.length) toast('Сначала закройте открытое окошко.'); else updates.act('check'); return; }
    if (id === 'undo' || id === 'redo') {
      // while typing, Cmd+Z belongs to the text; inside a card it must not undo older edits
      const el = document.activeElement;
      if ((el instanceof HTMLInputElement && el.type !== 'checkbox') || el instanceof HTMLTextAreaElement || dialogs.some((d) => d.kind !== 'history')) { void bridge.nativeEdit(id); return; }
      if (!doc || doc[id] === null) return;
      const what = doc[id];
      return load(() => bridge[id]().then((s) => { toast(`${id === 'undo' ? 'Отменено' : 'Повторено'}: ${what}`); return s; }));
    }
    if (id === 'mergeFiles') { if (!dialogs.length) show({ kind: 'mergeFiles' }); return; }
    if (!doc) return;
    // menu commands must not replace a card that is being filled in
    if (dialogs.length && id !== 'save') return;
    switch (id) {
      case 'save': if (dialogs.length) { toast('Сначала закончите карточку.'); return; } return load(() => bridge.save().then((s) => { toast('Сохранено'); return s; }));
      case 'saveAs': return load(() => bridge.saveAs());
      case 'toRodo': return load(() => bridge.toRodo().then((s) => { if (s) toast('Древо и документы теперь в одном файле'); return s; }));
      case 'exportAtdb': void attempt(() => bridge.exportAtdb()).then((x) => { if (x) toast(`Записано в «${fileName(x.file)}».${x.missing.length ? ` Документов не хватало и раньше: ${x.missing.length}.` : ''}`); }); return;
      case 'saveFiltered': return show({ kind: 'saveFiltered' });
      case 'closeFile': void attempt(() => bridge.close()).then((ok) => { if (ok) setDoc(null); }); return;
      case 'addFrom': void attempt(() => bridge.addFrom()).then((r) => { if (r) { setDoc(r.state); toast(`Добавлено людей: ${r.added.Persons ?? 0}, событий: ${r.added.Events ?? 0}. Уже были: ${r.skipped}.${r.conflicts ? ` Не перенесено участий, потому что роль здесь занята другим: ${r.conflicts}.` : ''}${r.missingFiles.length ? ` Не найдено файлов: ${r.missingFiles.length}.` : ''}`); } }); return;
      case 'importGedcom': void attempt(() => bridge.pickBytes('gedcom')).then((r) => { if (r) show({ kind: 'gedcomImport', name: r.name, bytes: r.bytes }); }); return;
      case 'exportGedcom': return show({ kind: 'gedcomExport' });
      case 'archive': void attempt(() => bridge.archive()).then(async (f) => { if (f) { toast('Архив создан'); const s = await bridge.current(); if (s) setDoc(s); } }); return;
      case 'print': if (section === 'tree') window.dispatchEvent(new Event('rodoslov:print')); else go('reports'); return;
      // the tree may have to appear first
      case 'treeFold': case 'treeUnfold': if (section !== 'tree') go('tree'); setTimeout(() => window.dispatchEvent(new CustomEvent('rodoslov:fold', { detail: id === 'treeFold' })), section === 'tree' ? 0 : 60); return;
      case 'history': case 'schema': case 'palette': case 'kinship': return show({ kind: id });
      case 'find': window.dispatchEvent(new Event('rodoslov:find')); return;
      case 'back': return a.back();
      case 'forward': return a.forward();
      default: { const t = { addPerson: T.Person, addEvent: T.Event, addDocument: T.Document, addPlace: T.Place, addSource: T.Source, addClan: T.Clan, addTask: T.Task }[id]; if (t) show({ kind: 'card', table: t, guid: null, ...(t === T.Event && a.sel?.table === T.Person ? { prefill: { person: a.sel.guid, eventType: 5 } } : {}) }); }
    }
  };
  const latest = useRef(exec);
  latest.current = exec;
  useEffect(() => bridge.onMenu((id) => latest.current(id)), []);
  // a new object is selected once the fresh snapshot is in
  const made = a.setting<{ table: number; guid: string } | null>('lastNew', null);
  const seen = useRef(made?.guid);
  useEffect(() => { if (made && made.guid !== seen.current && m?.meta(made.guid)) { seen.current = made.guid; a.select(made.table, m.meta(made.guid)!.recId); } }, [made, m]); // eslint-disable-line

  // nothing is asked: the name is the computer account's; said once, because others will see it in the file
  const rich = doc?.rich ?? false;
  useEffect(() => { if (!rich || a.setting('signatureTold', false)) return; a.setSetting('signatureTold', true); void bridge.info().then((i) => toast(`Ваши правки подписываются именем «${a.setting('signature', '').trim() || i.account || 'человек'}». Сменить его можно в настройках.`)); }, [rich, doc?.file]); // eslint-disable-line
  const [pack, setPack] = useState<{ done: number; all: number } | null>(null);
  useEffect(() => bridge.onProgress((p) => setPack(p.done < p.all ? p : null)), []);
  const away = doc?.outside && (doc.outside.facts.length > 0 || doc.outside.forged > 0 || doc.outside.lost > 0);
  const undoBtn = doc && <><Btn icon="undo" kind="ghost" title={doc.undo === null ? 'Нечего отменять' : `Отменить: ${doc.undo} (${keys('⌘Z')})`} disabled={doc.undo === null} onClick={() => exec('undo')} /><Btn icon="redo" kind="ghost" title={doc.redo === null ? 'Нечего повторять' : `Повторить: ${doc.redo} (${isMac ? '⇧⌘Z' : 'Ctrl+Y'})`} disabled={doc.redo === null} onClick={() => exec('redo')} /></>;
  return <>
    {!doc || !m ? <Welcome recent={recent} exec={exec} open={(f) => load(() => bridge.open(f))} /> : <div className="shell">
      <nav className="sidebar" aria-label="Разделы">
        <div className="drag" />
        <div className="file"><strong title={doc.file}>{doc.name}</strong><small>{doc.dirty ? 'есть несохранённые правки' : 'сохранено'}</small>{away && <button className="linkish small" onClick={() => show({ kind: 'outside' })}>Меняли вне Родослова</button>}</div>
        <button className="nav-search" onClick={() => exec('palette')}><Icon name="search" size={15} />Найти<kbd>{keys('⌘K')}</kbd></button>
        {NAV.map(([s, l]) => <button key={s} className={s === section ? 'on' : ''} aria-current={s === section ? 'page' : undefined} onClick={() => go(s)}><Icon name={s} />{l}</button>)}
        <hr />{NAV2.map(([s, l]) => <button key={s} className={s === section ? 'on' : ''} aria-current={s === section ? 'page' : undefined} onClick={() => go(s)}><Icon name={s} />{l}</button>)}
        <span className="grow" /><div className="side-foot">{undoBtn}<span className="grow" /><Btn icon="save" kind={doc.dirty ? 'primary' : 'ghost'} title={`Сохранить (${keys('⌘S')})`} disabled={!doc.dirty} onClick={() => exec('save')} /></div>
      </nav>
      <Guard name={section}>{section === 'people' ? <ListSection key="people" table={T.Person} title="Люди" /> : section === 'events' ? <ListSection key="events" table={T.Event} title="События" /> : section === 'documents' ? <ListSection key="documents" table={T.Document} title="Документы" />
        : section === 'places' ? <ListSection key="places" table={T.Place} title="Места" /> : section === 'sources' ? <ListSection key="sources" table={T.Source} title="Источники" /> : section === 'clans' ? <ListSection key="clans" table={T.Clan} title="Роды" /> : section === 'tasks' ? <ListSection key="tasks" table={T.Task} title="Задачи" />
          : section === 'tree' ? <TreeSection /> : section === 'reports' ? <ReportsSection /> : section === 'calendar' ? <CalendarSection /> : section === 'stats' ? <StatsSection /> : section === 'checks' ? <ChecksSection /> : <DuplicatesSection />}</Guard>
      <Guard name={a.sel?.guid ?? ''}><Inspector /></Guard>
    </div>}
    <AskMany />
    {dialogs.map((d, i) => <Guard key={`${i}-${d.kind}`} name={d.kind} dialog={hide}>{((): ReactNode => { const k = `${i}-${d.kind}`; const close = hide; switch (d.kind) {
      case 'settings': return <SettingsDialog key={k} onClose={close} check={() => { close(); updates.act('check'); }} />;
      case 'news': return <NewsDialog key={k} u={updates} onClose={close} />;
      case 'palette': return <Palette key={k} commands={COMMANDS} exec={(c) => setTimeout(() => latest.current(c))} onClose={close} />;
      case 'mergeFiles': return <MergeFilesDialog key={k} onClose={close} />;
      case 'confirm': return <Confirm key={k} {...d} onClose={close} />;
      default: if (!m) return null; }
      switch (d.kind) {
        case 'card': return d.table === T.Document && d.guid === null ? <DocumentAddDialog key={k} linkTo={d.prefill?.linkTo} onClose={close} /> : <CardDialog key={k} table={d.table} guid={d.guid} {...(d.prefill ? { prefill: d.prefill } : {})} onClose={close} />;
        case 'viewer': return <Viewer key={`${k}-${d.doc}`} docId={d.doc} link={d.link} onClose={close} />;
        case 'link': return <LinkDialog key={k} link={d.link} to={d.to} onClose={close} />;
        case 'history': return <HistoryDialog key={k} onClose={close} />;
        case 'schema': return <SchemaDialog key={k} onClose={close} />;
        case 'kinship': return <KinshipDialog key={k} a={d.a} onClose={close} />;
        case 'merge': return <MergeDialog key={k} a={d.a} b={d.b} onClose={close} />;
        case 'changes': return <ChangesDialog key={k} guid={d.guid} onClose={close} />;
        case 'outside': return <OutsideDialog key={k} onClose={close} />;
        case 'gedcomExport': return <GedcomExportDialog key={k} onClose={close} />;
        case 'gedcomImport': return <GedcomImportDialog key={k} name={d.name} bytes={d.bytes} onClose={close} />;
        case 'saveFiltered': return <SaveFilteredDialog key={k} onClose={close} />;
        default: return null;
      } })()}</Guard>)}
    {dialogs.length === 0 && <UpdateCard u={updates} news={() => show({ kind: 'news' })} />}
    {pack && <div className="packing" role="status">Упаковываю документы: {pack.done} из {pack.all}<progress value={pack.done} max={pack.all} /></div>}
    <div className="toasts" role="status" popover="manual" ref={(el) => { if (!el) return; if (el.matches(':popover-open')) el.hidePopover(); if (a.toasts.length) el.showPopover(); }}>{a.toasts.map((t) => <div key={t.id} className={t.error ? 'bad' : ''}>{t.text}</div>)}</div>
  </>;
}
function Confirm({ title, text, ok, danger, run, onClose }: { title: string; text: string; ok: string; danger?: boolean; run: () => void; onClose: () => void }) {
  return <Dialog title={title} onClose={onClose} onSubmit={() => { onClose(); run(); }} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn type="submit" kind={danger ? 'danger' : 'primary'}>{ok}</Btn></>}><p>{text}</p></Dialog>;
}
function Welcome({ recent, exec, open }: { recent: string[]; exec: (id: string) => void; open: (f: string) => void }) {
  const [list, setList] = useState(recent);
  // files opened since the start count too
  useEffect(() => { void bridge.info().then((i) => setList(i.recent)); }, []);
  return <main className="welcome"><div className="drag" /><div><h1>Родослов</h1><p>Открывает файлы .atdb и .rodo, правит и сохраняет их обратно. Интернет не нужен.</p>
    <div className="welcome-actions"><Btn kind="primary" onClick={() => exec('open')}>Открыть файл…</Btn><Btn onClick={() => exec('new')}>Новое древо…</Btn><Btn kind="ghost" onClick={() => exec('restore')}>Из архива…</Btn><Btn kind="ghost" onClick={() => exec('mergeFiles')}>Объединить два файла…</Btn></div>
    {list.length > 0 && <><h2>Недавние</h2>{list.map((f) => <button key={f} className="recent" onClick={() => open(f)}><strong>{fileName(f)}</strong><small>{folderName(f)}</small></button>)}</>}</div></main>;
}
