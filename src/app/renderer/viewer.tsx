import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Frame } from '../../core/atdb/genery-layer.ts';
import { F, T } from '../../model/fields.ts';
import { bridge, docUrl } from '../bridge-client.ts';
import { isImage } from './inspector.tsx';
import { useDoc } from './store.tsx';
import { Btn, Dialog } from './ui.tsx';

/** Scan viewer: wheel zooms at the pointer, drag moves, «Фрагмент» draws a frame for a link. */
export function Viewer({ docId, link, onClose }: { docId: number; link?: string | undefined; onClose: () => void }) {
  const { m, doc, run, attempt, select, sel } = useDoc();
  const links = m.layer.documentLinks.filter((l) => l.documentId === docId);
  const [active, setActive] = useState<string | null>(link ?? null);
  const [box, setBox] = useState({ x: 0, y: 0, k: 1 });
  const [turn, setTurn] = useState(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Frame | null>(null);
  const [frames, setFrames] = useState(true);
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; bx: number; by: number; frame?: { x: number; y: number } } | null>(null);
  const d = m.layer.documents.find((x) => x.meta.recId === docId);
  // the neighbours to page through: documents of the selected object, otherwise all of them
  const id = sel ? m.meta(sel.guid)?.recId : undefined;
  const around = sel && sel.table !== T.Document && id !== undefined && m.documentsOf(sel.table, id).some((l) => l.documentId === docId) ? m.documentsOf(sel.table, id).map((l) => l.documentId) : m.layer.documents.map((x) => x.meta.recId);
  const { show, hide } = useDoc();
  const step = (n: number) => { const next = around[around.indexOf(docId) + n]; if (next !== undefined) { hide(); show({ kind: 'viewer', doc: next }); } };
  const image = d && isImage(d.path) && (!doc.missingFiles.includes(d.path) || doc.previews.includes(d.path));
  const swap = turn % 2 === 1;
  const fit = () => {
    if (!size || !area.current) return;
    const r = area.current.getBoundingClientRect();
    const [w, h] = swap ? [size.h, size.w] : [size.w, size.h];
    const k = Math.min(r.width / w, r.height / h, 2) * 0.97;
    setBox({ k, x: (r.width - size.w * k) / 2, y: (r.height - size.h * k) / 2 });
  };
  useLayoutEffect(fit, [size, turn]); // eslint-disable-line
  const zoom = (f: number, cx?: number, cy?: number) => setBox((b) => {
    const r = area.current!.getBoundingClientRect();
    const k = Math.max(0.02, Math.min(12, b.k * f));
    const [x, y] = turn ? [r.width / 2, r.height / 2] : [cx ?? r.width / 2, cy ?? r.height / 2];
    return { k, x: x - ((x - b.x) / b.k) * k, y: y - ((y - b.y) / b.k) * k };
  });
  useEffect(() => {
    const el = area.current;
    if (!el || !image) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= 100) zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
      else setBox((b) => ({ ...b, x: b.x - e.deltaX, y: b.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1); else if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(0.8); else if (e.key === '0') fit();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  if (!d) return null;
  const at = (e: React.PointerEvent) => { const r = area.current!.getBoundingClientRect(); const c = (v: number) => Math.max(0, Math.min(1, v)); return { x: c((e.clientX - r.left - box.x) / box.k / size!.w), y: c((e.clientY - r.top - box.y) / box.k / size!.h) }; };
  const target = links.find((l) => l.meta.guid === active) ?? (links.length === 1 ? links[0] : undefined);
  const saveFrame = async (frame: Frame | null) => { if (target && (await run(frame ? 'Выделен фрагмент' : 'Фрагмент убран', [{ op: 'frame', target: target.meta.guid, frame }]))) { setDraft(null); setDrawing(false); } };
  const i = around.indexOf(docId);
  return <Dialog wide="full" title={m.documentTitle(docId)} onClose={onClose}>
    <div className="viewer"><div className={`stage ${drawing ? 'drawing' : ''}`} ref={area}
      onPointerDown={(e) => { if (!image || !size || e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, bx: box.x, by: box.y, ...(drawing ? { frame: at(e) } : {}) }; }}
      onPointerMove={(e) => { const g = drag.current; if (!g) return; if (g.frame) { const p = at(e); setDraft({ x1: Math.min(p.x, g.frame.x), y1: Math.min(p.y, g.frame.y), x2: Math.max(p.x, g.frame.x), y2: Math.max(p.y, g.frame.y) }); } else setBox((b) => ({ ...b, x: g.bx + e.clientX - g.x, y: g.by + e.clientY - g.y })); }}
      onPointerUp={() => { drag.current = null; }}>
      {image ? <div className="sheet" style={{ width: (size?.w ?? 0) * box.k, height: (size?.h ?? 0) * box.k, transform: `translate(${box.x}px, ${box.y}px) rotate(${turn * 90}deg)` }}>
        <img src={docUrl(d.path)} alt={m.documentTitle(docId)} draggable={false} onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
        {frames && !draft && links.filter((l) => l.frame).map((l) => <div key={l.meta.guid} className={`frame ${l === target ? 'on' : ''}`} style={frameStyle(l.frame!)}><span>{m.title(l.target.recTable, l.target.recId)}</span></div>)}
        {draft && <div className="frame on" style={frameStyle(draft)} />}
      </div> : doc.missingFiles.includes(d.path) ? <p className="blank">Файл не найден: {d.path}</p> : /\.pdf$/i.test(d.path) ? <iframe title={m.documentTitle(docId)} src={docUrl(d.path)} /> : <p className="blank"><Btn onClick={() => void attempt(() => bridge.openDocument(d.path))}>Открыть в другой программе</Btn></p>}
    </div>
      <aside><div className="tools">
        <Btn icon="left" title="Предыдущий (←)" disabled={i <= 0} onClick={() => step(-1)} /><span className="muted">{i + 1} из {around.length}</span><Btn icon="right" title="Следующий (→)" disabled={i >= around.length - 1} onClick={() => step(1)} />
        {image && <><Btn title="Мельче (−)" onClick={() => zoom(0.8)}>−</Btn><Btn title="Крупнее (+)" onClick={() => zoom(1.25)}>+</Btn><Btn icon="fit" title="Целиком (0)" onClick={fit} /><Btn icon="redo" title="Повернуть вид" onClick={() => { setTurn((turn + 1) % 4); setDrawing(false); }} /></>}</div>
        {doc.missingFiles.includes(d.path) && image && <p className="note bad">Файл не найден, показана маленькая копия из базы.</p>}
        <dl className="facts">{m.fieldsOf(T.Document).map((f) => ({ f, t: m.fieldText(T.Document, docId, f) })).filter((x) => x.t && x.f.id !== F.DocTitle).map(({ f, t }) => <div key={f.id} className={f.type === 'comment' ? 'long' : ''}><dt>{f.label}</dt><dd>{t}</dd></div>)}<div><dt>Файл</dt><dd>{d.path}</dd></div></dl>
        <h4>Кто и что на документе</h4>
        {links.length === 0 && <p className="muted small">Документ пока ни к чему не привязан.</p>}
        {links.map((l) => <button key={l.meta.guid} className={`linked ${l === target ? 'on' : ''}`} onClick={() => { setActive(l.meta.guid); setDraft(null); }} onDoubleClick={() => { onClose(); select(l.target.recTable, l.target.recId); }}>{m.title(l.target.recTable, l.target.recId)}<small>{[l.frame ? 'есть фрагмент' : '', m.str(T.DocumentLink, l.meta.recId, F.LinkText)].filter(Boolean).join(', ')}</small></button>)}
        {image && links.length > 0 && <div className="tools">{draft ? <><Btn kind="primary" disabled={!target || draft.x2 - draft.x1 < 0.005 || draft.y2 - draft.y1 < 0.005} onClick={() => void saveFrame(draft)}>Сохранить фрагмент</Btn><Btn onClick={() => { setDraft(null); setDrawing(false); }}>Отмена</Btn></>
          : <><Btn icon="frame" active={drawing} disabled={!target || turn !== 0} onClick={() => setDrawing(!drawing)}>{drawing ? 'Обведите мышью' : 'Выделить фрагмент'}</Btn>{target?.frame && <Btn onClick={() => void saveFrame(null)}>Убрать фрагмент</Btn>}{links.some((l) => l.frame) && <Btn active={frames} onClick={() => setFrames(!frames)}>Рамки</Btn>}</>}</div>}
        {image && links.length > 1 && !target && <p className="muted small">Чтобы выделить фрагмент, выберите запись в списке.</p>}
        <div className="tools"><Btn icon="edit" onClick={() => { onClose(); show({ kind: 'card', table: T.Document, guid: d.meta.guid }); }}>Описание</Btn><Btn onClick={() => void attempt(() => bridge.revealDocument(d.path))}>Показать в Finder</Btn></div>
      </aside></div>
  </Dialog>;
}
const frameStyle = (f: Frame) => ({ left: `${f.x1 * 100}%`, top: `${f.y1 * 100}%`, width: `${(f.x2 - f.x1) * 100}%`, height: `${(f.y2 - f.y1) * 100}%` });
