import { useEffect, useMemo, useState } from 'react';
import { T } from '../../model/fields.ts';
import { exportGedcom } from '../../model/gedcom-export.ts';
import { decodeGedcom, gedcomToEdits, parseGedcom } from '../../model/gedcom-import.ts';
import type { Numbering } from '../../model/numbering.ts';
import { personSheets, rosterHtml, tableCsv, tableHtml } from '../../model/report-html.ts';
import { buildRoster } from '../../model/roster.ts';
import type { PageSize } from '../bridge.ts';
import { bridge, docUrl } from '../bridge-client.ts';
import { fileName } from './os.ts';
import { useOptions } from './cards.tsx';
import { FilterButton } from './filters-ui.tsx';
import { isImage } from './inspector.tsx';
import { columnsFor, DEFAULT_COLS, Toolbar } from './lists.tsx';
import { useDoc } from './store.tsx';
import { Btn, Check, Dialog, Empty, MenuButton, Picker, Row, Segmented, Select } from './ui.tsx';

export const PAPER: Record<string, PageSize> = { A4: { width: 210, height: 297 }, A3: { width: 297, height: 420 }, A2: { width: 420, height: 594 }, A1: { width: 594, height: 841 }, A0: { width: 841, height: 1189 } };
const PARTS = { spouses: true, notes: true, sources: true };
/** A page saved for a browser: pictures go inside it, since our own address works only in this window. */
async function inlineImages(html: string): Promise<string> {
  const page = new DOMParser().parseFromString(html, 'text/html');
  await Promise.all([...page.images].map(async (img) => {
    try {
      const b = await (await fetch(img.src)).blob();
      img.src = await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = fail; r.readAsDataURL(b); });
    } catch { img.remove(); }
  }));
  return `<!doctype html>\n${page.documentElement.outerHTML}`;
}
type Kind = 'down' | 'up' | 'list' | 'sheets';

export function ReportsSection() {
  const { m, root, sel, selId, filtered, setting, setSetting, attempt, toast } = useDoc();
  const options = useOptions(m)(T.Person);
  const kind = setting<Kind>('report', 'down');
  // by guid: a row number may pass to another person after a delete
  const [whoGuid, setWhoGuid] = useState(() => { const p = sel?.table === T.Person && selId !== null ? selId : root; return p === null ? null : (m.guidOf(T.Person, p) ?? null); });
  const numbering = setting<Numbering>('numbering', 'daboville');
  const [gens, setGens] = useState(0);
  const o = setting('rosterParts', PARTS);
  const everyone = setting('sheetsAll', false);
  const cols = setting(`cols${T.Person}`, DEFAULT_COLS[T.Person]!);
  const table = useMemo(() => {
    if (kind !== 'list') return null;
    const c = columnsFor(m, T.Person).filter((x) => cols.includes(x.key));
    const ids = [...m.persons.keys()].filter((p) => !filtered || filtered.has(p)).sort((a, b) => m.fullName(a).localeCompare(m.fullName(b), 'ru'));
    return { head: c.map((x) => x.title), rows: ids.map((p) => c.map((x) => x.text(p))) };
  }, [m, kind, filtered, cols]);
  const person = whoGuid === null ? null : (m.meta(whoGuid)?.recId ?? null);
  const photo = (p: number) => { const l = m.mainPhoto(T.Person, p); const d = l && m.layer.documents.find((x) => x.meta.recId === l.documentId); return d && isImage(d.path) ? docUrl(d.path) : null; };
  const html = useMemo(() => {
    if (table) return tableHtml('Список людей', table.head, table.rows);
    if (kind === 'sheets') { const ids = everyone ? [...m.persons.keys()].filter((p) => !filtered || filtered.has(p)) : person === null ? [] : [person]; return ids.length ? personSheets(m, ids, photo) : null; }
    if (person === null) return null;
    return rosterHtml(buildRoster(m, person, { direction: kind === 'up' ? 'up' : 'down', numbering: kind === 'up' ? 'sosa' : numbering, ...(gens ? { generations: gens } : {}), includeSpouses: o.spouses, includeNotes: o.notes, includeSources: o.sources, ...(filtered ? { persons: filtered } : {}) }));
  }, [m, kind, person, numbering, gens, o, filtered, table, everyone]); // eslint-disable-line
  const name = kind === 'list' ? 'Список людей' : `${kind === 'sheets' ? 'Личный лист' : kind === 'up' ? 'Роспись предков' : 'Роспись потомков'}${person !== null && !(kind === 'sheets' && everyone) ? ` ${m.fullName(person)}` : ''}`;
  const out = (fn: () => Promise<string | null>) => void attempt(fn).then((f) => { if (f) toast(`Сохранено: ${fileName(f)}`); });
  return <main className="section"><Toolbar title="Отчёты">
    <FilterButton />
    <Btn icon="print" disabled={!html} onClick={() => void attempt(() => bridge.print(html!, PAPER.A4!))}>Печать…</Btn>
    <MenuButton kind="primary" label="Сохранить" icon="save" title="Сохранить отчёт" items={[{ label: 'PDF…', disabled: !html, run: () => out(() => bridge.exportPdf(name, html!, PAPER.A4!)) }, { label: 'Веб-страница (HTML)…', disabled: !html, run: () => out(async () => bridge.exportText(name, 'html', await inlineImages(html!))) }, { label: 'Таблица (CSV)…', disabled: !table, run: () => out(() => bridge.exportText(name, 'csv', tableCsv(table!.head, table!.rows))) }]} />
  </Toolbar>
    <div className="options-bar"><Segmented label="Отчёт" value={kind} options={[['down', 'Потомки'], ['up', 'Предки'], ['sheets', 'Личный лист'], ['list', 'Список людей']]} onChange={(k) => setSetting('report', k)} />
      {kind !== 'list' && !(kind === 'sheets' && everyone) && <span className="wide-pick"><Picker label="Человек" value={person === null ? null : { id: person }} options={options} onChange={(p) => setWhoGuid(p && 'id' in p ? m.guidOf(T.Person, p.id)! : null)} /></span>}
      {kind === 'sheets' && <Check value={everyone} onChange={(v) => setSetting('sheetsAll', v)}>Все люди{filtered ? ' из фильтра' : ''}</Check>}
      {(kind === 'down' || kind === 'up') && <><Select label="Поколений" value={gens} options={[[0, 'Все поколения'], ...[2, 3, 4, 5, 6, 8, 10].map((n) => [n, `Поколений: ${n}`] as const)]} onChange={setGens} />
        {kind === 'down' && <Select label="Нумерация" value={numbering} options={[['daboville', 'По д’Абовиллю'], ['konovalov', 'По Коновалову'], ['sequential', 'Подряд'], ['none', 'Без номеров']]} onChange={(v) => setSetting('numbering', v)} />}
        <Check value={o.spouses} onChange={(v) => setSetting('rosterParts', { ...o, spouses: v })}>Супруги</Check><Check value={o.notes} onChange={(v) => setSetting('rosterParts', { ...o, notes: v })}>Комментарии</Check><Check value={o.sources} onChange={(v) => setSetting('rosterParts', { ...o, sources: v })}>Источники</Check></>}
      {kind === 'list' && <span className="muted small">Колонки такие же, как в разделе «Люди».</span>}</div>
    {html ? <iframe className="report" title={name} sandbox="" srcDoc={html} /> : <Empty title="Выберите человека" />}</main>;
}

export function GedcomExportDialog({ onClose }: { onClose: () => void }) {
  const { m, doc, filtered, attempt, toast } = useDoc();
  const [living, setLiving] = useState(true);
  const [photos, setPhotos] = useState(false);
  const [julian, setJulian] = useState(false);
  const [only, setOnly] = useState(filtered !== null);
  const [conf, setConf] = useState(10);
  const save = async () => {
    const f = await attempt(async () => bridge.exportText(doc.name, 'ged', exportGedcom(m, { includeLiving: living, mainPhotosOnly: photos, julianToGregorian: julian, maxConf: conf, dbGuid: doc.dbGuid, filesDir: `${doc.name}.files`, ...(only && filtered ? { persons: filtered } : {}) })));
    if (f) { toast(`Сохранено: ${fileName(f)}`); onClose(); }
  };
  return <Dialog title="Экспорт GEDCOM" onClose={onClose} onSubmit={() => void save()} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" type="submit">Сохранить…</Btn></>}>
    <p className="muted">GEDCOM понимают почти все программы и сайты о родословных. Полная копия со всеми полями — это файл .atdb.</p>
    <Row label="Люди">{filtered ? <Check value={only} onChange={setOnly}>Только из фильтра ({filtered.size})</Check> : <span className="check">Все ({m.persons.size})</span>}<Check value={!living} onChange={(v) => setLiving(!v)}>Скрыть сведения о живых</Check></Row>
    <Row label="Документы"><Check value={photos} onChange={setPhotos}>Только главные фото</Check></Row>
    <Row label="Даты"><Check value={julian} onChange={setJulian}>Перевести старый стиль в новый</Check></Row>
    <Row label="Конфиденциальность" hint="Записи с большим числом не попадут в файл"><Select label="Предел" value={conf} options={Array.from({ length: 11 }, (_, i) => [i, `до ${i}`] as const)} onChange={setConf} /></Row>
  </Dialog>;
}

export function GedcomImportDialog({ name, bytes, onClose }: { name: string; bytes: Uint8Array; onClose: () => void }) {
  const { m, run, attempt, toast } = useDoc();
  const [onDisk, setOnDisk] = useState<string[] | null>(null);
  useEffect(() => { void attempt(() => bridge.storedFiles()).then((f) => setOnDisk(f ?? [])); }, []); // eslint-disable-line
  const parsed = useMemo(() => { try { const t = parseGedcom(decodeGedcom(bytes)); return { r: gedcomToEdits(t, m, onDisk ?? []), error: null }; } catch (e) { return { r: null, error: e instanceof Error ? e.message : String(e) }; } }, [onDisk]); // eslint-disable-line
  const [busy, setBusy] = useState(false);
  const s = parsed.r?.stats;
  const go = async () => {
    setBusy(true);
    const ok = await run(`Импорт GEDCOM: ${name}`, parsed.r!.edits, true);
    if (ok) {
      const missing = parsed.r!.files.length ? ((await attempt(() => bridge.copyGedcomFiles(parsed.r!.files))) ?? []) : [];
      // the list of missing files is part of the snapshot
      toast(`Добавлено людей: ${s!.persons}, событий: ${s!.events}.${missing.length ? ` Не найдено файлов: ${missing.length}.` : ''}`);
      onClose();
    } else setBusy(false);
  };
  return <Dialog title={`Импорт: ${name}`} onClose={onClose} onSubmit={() => void go()} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" type="submit" disabled={!s || busy || onDisk === null}>{busy ? 'Добавляю…' : 'Добавить в древо'}</Btn></>}>
    {parsed.error && <p className="error">{parsed.error}</p>}
    {s && <><p>В файле людей: {s.persons}, семей: {s.families}, событий: {s.events}, источников: {s.sources}, документов: {s.documents}.</p><p className="muted">Все они добавятся к открытому древу новыми записями. Импорт отменяется одним шагом: ⌘Z.</p></>}
    {parsed.r && parsed.r.warnings.length > 0 && <details open={parsed.r.warnings.length < 6}><summary>Замечания: {parsed.r.warnings.length}</summary><ul className="warnings">{parsed.r.warnings.slice(0, 200).map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
  </Dialog>;
}

export function SaveFilteredDialog({ onClose }: { onClose: () => void }) {
  const { m, filtered, filter, attempt, toast } = useDoc();
  const save = async () => { const r = await attempt(() => bridge.saveFiltered([...filtered!].map((p) => m.guidOf(T.Person, p)!))); if (r) { toast(`Сохранено людей: ${r.persons}, событий: ${r.events}.${r.missing.length ? ` Не удалось взять документы: ${r.missing.length} (${r.missing.slice(0, 3).join(', ')}${r.missing.length > 3 ? '…' : ''}).` : ''}`); onClose(); } };
  return <Dialog title="Сохранить отфильтрованных" onClose={onClose} onSubmit={() => { if (filtered) void save(); }} footer={<><span className="grow" /><Btn onClick={onClose}>Отмена</Btn><Btn kind="primary" type="submit" disabled={!filtered?.size}>Сохранить как…</Btn></>}>
    {filter && filtered ? <p>В новый файл попадут {filtered.size} из {m.persons.size} людей (фильтр «{filter.name}») и их события, документы, источники и места. Открытый файл не изменится.</p> : <p>Сначала включите фильтр в разделе «Люди»: он решает, кто попадёт в новый файл.</p>}<p className="muted small">Из папки документов скопируются только их файлы.</p></Dialog>;
}
