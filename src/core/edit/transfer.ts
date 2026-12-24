import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { openAtdb } from '../atdb/open.ts';
import { RecTable } from '../atdb/rec-tables.ts';
import { runOperation } from '../workspace/workspace.ts';
import type { Workspace } from '../workspace/workspace.ts';
import { isRodo } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { takeTree, writeTreeAs } from '../rodo/file.ts';
import { isRich } from '../rodo/schema.ts';
import { allChanges, headsOf, insertChange } from '../rodo/sign.ts';
import { storeFor } from '../rodo/store.ts';
import type { ScanStore } from '../rodo/store.ts';
import { sameFile } from '../workspace/export.ts';
import { eOrdFor, pOrdFor, repositionEvent } from '../workspace/event-order.ts';
import { checkParticipation } from '../workspace/ops-event.ts';
import { WorkspaceError } from '../workspace/errors.ts';
import { pathKey } from '../../model/paths.ts';
import { saveCopyAs } from './files.ts';

type Row = Record<string, SQLInputValue>;

/**
 * «Сохранить с учётом фильтров как…»: a new file with only the given people. Events stay when
 * at least one kept person takes part; documents, sources, places and clans nothing refers to go.
 * The new file gets its own Global.guid and srcguid = the source's guid, as Genery's export does.
 */
export async function saveFiltered(ws: Workspace, currentFile: string, target: string, personGuids: readonly string[], opts: { replace?: boolean } = {}): Promise<{ persons: number; events: number; missing: string[] }> {
  let result = { persons: 0, events: 0 };
  let missing: string[] = [];
  const prepare = (tmp: string): void => { result = filterPersons(tmp, personGuids); };
  if (isRodo(currentFile) || isRodo(target)) {
    if (await sameFile(target, currentFile)) throw new ProjectError('the target is the open file; use save');
    const store = await storeFor(currentFile);
    try { missing = (await writeTreeAs(ws.workFile, store, target, { ...opts, prepare })).missing; } finally { await store.close(); }
  } else await saveCopyAs(ws, currentFile, target, { ...opts, prepare });
  return { ...result, missing };
}

function filterPersons(file: string, personGuids: readonly string[]): { persons: number; events: number } {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON; BEGIN IMMEDIATE');
    db.exec('CREATE TEMP TABLE keep (guid BLOB PRIMARY KEY)');
    const ins = db.prepare('INSERT OR IGNORE INTO keep VALUES (?)');
    for (const g of personGuids) ins.run(Buffer.from(g, 'hex'));
    db.exec(`DELETE FROM Persons WHERE id IN (SELECT rec_id FROM Recs WHERE rec_table = ${RecTable.Person} AND guid NOT IN (SELECT guid FROM keep));
      DELETE FROM Events WHERE id NOT IN (SELECT e_id FROM EventDetails);`);
    // What stays is what the kept people lead to. Asking «does anything refer to it?» is not enough:
    // a scan and a source may hang on each other.
    const loose = [['Places', RecTable.Place], ['Families', RecTable.Clan], ['Sources', RecTable.Source], ['Documents', RecTable.Document], ['Tasks', RecTable.Task]] as const;
    db.exec(`CREATE TEMP TABLE live (t INTEGER, id INTEGER, PRIMARY KEY (t, id));
      INSERT INTO live SELECT rec_table, rec_id FROM Recs WHERE rec_table NOT IN (${[...loose.map(([, t]) => t), RecTable.Citation, RecTable.DocumentLink, RecTable.TaskLink].join()})`);
    const reach = [
      ...([['SourceDetails', RecTable.Citation, 's_id', RecTable.Source], ['DocumentDetails', RecTable.DocumentLink, 'd_id', RecTable.Document], ['TaskDetails', RecTable.TaskLink, 't_id', RecTable.Task]] as const).flatMap(([table, link, col, object]) => [
        `SELECT ${link}, x.id FROM ${table} x JOIN live l ON l.t = x.rec_table AND l.id = x.rec_id`,
        `SELECT ${object}, x.${col} FROM ${table} x JOIN live l ON l.t = x.rec_table AND l.id = x.rec_id`,
      ]),
      'SELECT v.vlink_table, v.vlink_id FROM ValuesLinks v JOIN live l ON l.t = v.rec_table AND l.id = v.rec_id WHERE v.vlink_table IS NOT NULL AND v.vlink_id IS NOT NULL',
      `SELECT ${RecTable.Place}, p.parent_id FROM Places p JOIN live l ON l.t = ${RecTable.Place} AND l.id = p.id WHERE p.parent_id IS NOT NULL`,
    ].map((sql) => db.prepare(`INSERT OR IGNORE INTO live ${sql}`));
    while (reach.reduce((n, s) => n + Number(s.run().changes), 0) > 0);
    for (const [table, t] of loose) db.exec(`DELETE FROM ${table} WHERE id NOT IN (SELECT id FROM live WHERE t = ${t})`);
    db.exec('DELETE FROM Log');
    if (isRich(db)) forgetHistory(db);
    db.prepare('UPDATE Global SET srcguid = guid, guid = ?').run(randomUUID());
    db.exec('COMMIT; VACUUM');
    const count = (t: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
    return { persons: count('Persons'), events: count('Events') };
  } finally {
    db.close();
  }
}

/** Who set each value stays; earlier values and everything about those left out goes. */
function forgetHistory(db: DatabaseSync): void {
  const here = new Set((db.prepare('SELECT lower(hex(guid)) AS g FROM Recs').all() as { g: string }[]).map((r) => r.g));
  const heads = headsOf(allChanges(db));
  db.exec('DELETE FROM rodoslov_changes; DELETE FROM rodoslov_outside');
  for (const [guid, slots] of heads) if (here.has(guid)) for (const r of slots.values()) insertChange(db, { ...r, parent: null, parent2: null, old: null, note: null });
}

export interface AddFromResult { opId: number | null; added: Record<string, number>; skipped: number; /** Participations left out because the role is taken here by someone else. */ conflicts: number; missingFiles: string[] }

const OBJECTS: readonly (readonly [string, number])[] = [
  ['EventTypes', RecTable.EventType], ['EventRoles', RecTable.EventRole], ['Fields', RecTable.Field],
  ['Places', RecTable.Place], ['Families', RecTable.Clan], ['Persons', RecTable.Person], ['Events', RecTable.Event],
  ['Sources', RecTable.Source], ['Documents', RecTable.Document], ['Tasks', RecTable.Task],
  ['EventDetails', RecTable.Participation], ['SourceDetails', RecTable.Citation], ['DocumentDetails', RecTable.DocumentLink], ['TaskDetails', RecTable.TaskLink],
];
const FK: Record<string, number> = {
  et_id: RecTable.EventType, er_id: RecTable.EventRole, p_id: RecTable.Person, e_id: RecTable.Event, parent_id: RecTable.Place,
  s_id: RecTable.Source, d_id: RecTable.Document, t_id: RecTable.Task,
};
const BUILTIN_MAX = 200;

/**
 * «Добавить данные из…»: adds the objects of another Genery file. Like Genery, only adds: an
 * object whose guid is already here is left as it is. Guids, dates and levels come along.
 */
export async function addFromFile(ws: Workspace, currentFile: string, otherFile: string, sign?: Signer): Promise<AddFromResult> {
  const [ours, theirs] = [await storeFor(currentFile), await storeFor(otherFile)];
  try {
    if (!isRodo(otherFile)) return await addFromTree(ws, ours, otherFile, theirs, sign);
    return (await takeTree(otherFile, new Date(), (tree) => addFromTree(ws, ours, tree, theirs, sign))).result;
  } finally {
    await ours.close();
    await theirs.close();
  }
}
/** Wraps an operation that changes a tree to sign what it does. */
export type Signer = <R>(db: DatabaseSync, fn: () => R) => R;

async function addFromTree(ws: Workspace, ours: ScanStore, otherFile: string, theirs: ScanStore, sign?: Signer): Promise<AddFromResult> {
  const src = openAtdb(otherFile);
  const added: Record<string, number> = {};
  const newDocs: { from: string; to: string }[] = [];
  let skipped = 0;
  let conflicts = 0;
  try {
    const all = (sql: string) => src.db.prepare(sql).all() as Row[];
    const recs = new Map(all('SELECT * FROM Recs').map((r) => [`${r.rec_table}:${r.rec_id}`, r]));
    const stored = await freeNames(ws, src.db, ours, theirs);
    const { op } = runOperation(ws, { actor: 'owner', kind: 'add-from', summary: 'Добавлены данные из файла' }, (db) => (sign ?? ((_db, fn) => fn()))(db, () => {
      const ids = new Map<string, number>();
      // Recs has no index on guid
      const mine = new Map((db.prepare('SELECT rec_table, rec_id, hex(guid) AS guid FROM Recs').all() as { rec_table: number; rec_id: number; guid: string }[]).map((r) => [`${r.rec_table}:${r.guid}`, r.rec_id]));
      const fresh = new Set<string>();
      const placed = new Set<number>();
      const mapped = (table: number, id: SQLInputValue): number | undefined => {
        const n = Number(id);
        const schema = table === RecTable.EventType || table === RecTable.EventRole || table === RecTable.Field;
        return schema && n <= BUILTIN_MAX ? n : ids.get(`${table}:${n}`);
      };
      const insert = (table: string, row: Row): number => {
        const names = Object.keys(row);
        const sql = names.length ? `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})` : `INSERT INTO ${table} DEFAULT VALUES`;
        return Number(db.prepare(sql).run(...names.map((n) => row[n]!)).lastInsertRowid);
      };
      const groupBase = Number((db.prepare('SELECT COALESCE(MAX(group_id), 0) AS n FROM Places').get() as { n: number }).n);
      // «the same place» groups: one that has a place here already goes on under its number here
      const groups = new Map<number, number>();
      for (const p of all('SELECT id, group_id FROM Places WHERE group_id IS NOT NULL ORDER BY id')) {
        const rec = recs.get(`${RecTable.Place}:${p.id}`);
        const have = rec && mine.get(`${RecTable.Place}:${Buffer.from(rec.guid as Uint8Array).toString('hex').toUpperCase()}`);
        const here = have === undefined ? null : (db.prepare('SELECT group_id FROM Places WHERE id = ?').get(have) as { group_id: number | null }).group_id;
        if (here !== null && !groups.has(Number(p.group_id))) groups.set(Number(p.group_id), here);
      }
      for (const [table, code] of OBJECTS) {
        let pending = all(`SELECT * FROM ${table} ORDER BY id`);
        while (pending.length > 0) {
          const later: Row[] = [];
          for (const { id, ...row } of pending) {
            const key = `${code}:${id}`;
            if ((code === RecTable.EventType || code === RecTable.EventRole || code === RecTable.Field) && Number(id) <= BUILTIN_MAX) continue;
            const rec = recs.get(key);
            if (!rec) continue;
            const have = mine.get(`${code}:${Buffer.from(rec.guid as Uint8Array).toString('hex').toUpperCase()}`);
            if (have !== undefined) { ids.set(key, have); skipped++; continue; }
            const newPerson = fresh.has(`${RecTable.Person}:${row.p_id}`);
            const newEvent = fresh.has(`${RecTable.Event}:${row.e_id}`);
            let ok = true;
            for (const [col, t] of Object.entries(FK)) {
              if (!(col in row) || row[col] === null) continue;
              const m = mapped(t, row[col]!);
              if (m === undefined) { ok = false; break; }
              row[col] = m;
            }
            if (!ok) {
              if (table === 'Places') later.push({ id: id!, ...row, parent_id: src.db.prepare('SELECT parent_id FROM Places WHERE id = ?').get(id!)!.parent_id as SQLInputValue });
              continue;
            }
            if ('rec_table' in row) {
              const m = mapped(Number(row.rec_table), row.rec_id!);
              if (m === undefined) continue;
              row.rec_id = m;
            }
            if (row.group_id != null) row.group_id = groups.get(Number(row.group_id)) ?? Number(row.group_id) + groupBase;
            if (table === 'EventDetails' && db.prepare('SELECT 1 AS ok FROM EventDetails WHERE p_id = ? AND e_id = ?').get(row.p_id!, row.e_id!)) continue;
            if (table === 'EventDetails' && !(newPerson && newEvent)) {
              // both trees grew: the row takes its place among ours, and a taken role stays ours
              const [p, e, role] = [Number(row.p_id), Number(row.e_id), Number(row.er_id)];
              try { checkParticipation(db, p, e, role); } catch (x) { if (!(x instanceof WorkspaceError)) throw x; conflicts++; continue; }
              if (!newPerson) row.e_ord = eOrdFor(db, p, e, role, true);
              if (!newEvent) row.p_ord = pOrdFor(db, e, role);
              placed.add(e);
            }
            if (table === 'DocumentDetails' && db.prepare('SELECT 1 AS ok FROM DocumentDetails WHERE d_id = ? AND rec_table = ? AND rec_id = ?').get(row.d_id!, row.rec_table!, row.rec_id!)) { skipped++; continue; }
            if (table === 'Documents') { const from = String(row.path); row.path = stored.get(from) ?? from; newDocs.push({ from, to: row.path }); }
            if (table === 'DocumentDetails' && row.ismain && db.prepare('SELECT 1 AS ok FROM DocumentDetails WHERE rec_table = ? AND rec_id = ? AND ismain = 1').get(row.rec_table!, row.rec_id!)) row.ismain = null;
            const newId = insert(table, row);
            ids.set(key, newId);
            fresh.add(key);
            added[table] = (added[table] ?? 0) + 1;
            db.prepare('UPDATE Recs SET guid = ?, di = ?, de = ?, lconf = ?, ltrust = ?, fav = ? WHERE rec_table = ? AND rec_id = ?').run(rec.guid!, rec.di!, rec.de!, rec.lconf!, rec.ltrust!, rec.fav!, code, newId);
          }
          if (later.length === pending.length) break;
          pending = later;
        }
      }
      for (const table of ['ValuesStr', 'ValuesDates', 'ValuesNum', 'ValuesLinks']) {
        for (const { id: _id, ...row } of all(`SELECT * FROM ${table} ORDER BY id`)) {
          if (!fresh.has(`${row.rec_table}:${row.rec_id}`)) continue;
          const f = mapped(RecTable.Field, row.f_id!);
          if (f === undefined) continue;
          row.f_id = f;
          row.rec_id = mapped(Number(row.rec_table), row.rec_id!)!;
          if ('vlink_id' in row) {
            const v = mapped(Number(row.vlink_table), row.vlink_id!);
            if (v === undefined) continue;
            row.vlink_id = v;
          }
          insert(table, row);
        }
      }
      // the dates came after the rows
      for (const e of placed) repositionEvent(db, e);
    }));
    const missingFiles: string[] = [];
    for (const d of newDocs) {
      if (!theirs.has(d.from)) { missingFiles.push(d.to); continue; }
      if (ours.has(d.to)) { if (!(await sameContent(theirs, d.from, ours, d.to))) missingFiles.push(d.to); continue; }
      // the tree is already changed: one bad scan must not stop the others
      try { await ours.put((await theirs.onDisk(d.from))!, d.to); } catch { missingFiles.push(d.to); }
    }
    return { opId: op?.id ?? null, added, skipped, conflicts, missingFiles };
  } finally {
    src.close();
  }
}

const sameContent = async (a: ScanStore, x: string, b: ScanStore, y: string): Promise<boolean> => { const h = await a.sha256(x); return h !== null && h === (await b.sha256(y)); };

/**
 * New stored names for documents whose name is taken here: by a file, or by a record whose file is
 * lost. A scan must never turn into another one, so only equal contents may share a name.
 */
async function freeNames(ws: Workspace, other: DatabaseSync, mine: ScanStore, their: ScanStore): Promise<Map<string, string>> {
  const docs = (db: DatabaseSync) => db.prepare(`SELECT d.path, hex(r.guid) AS guid FROM Documents d JOIN Recs r ON r.rec_table = ${RecTable.Document} AND r.rec_id = d.id`).all() as { path: string; guid: string }[];
  const own = new DatabaseSync(ws.workFile, { readOnly: true });
  let ours: { path: string; guid: string }[];
  try { ours = docs(own); } finally { own.close(); }
  const known = new Set(ours.map((d) => d.guid));
  const taken = new Set(ours.map((d) => pathKey(d.path)));
  const theirs = docs(other);
  const used = new Set([...taken, ...theirs.map((d) => pathKey(d.path))]);
  const out = new Map<string, string>();
  for (const { path, guid } of theirs) {
    if (known.has(guid) || out.has(path)) continue;
    if (!taken.has(pathKey(path)) && !mine.has(path)) continue;
    if (their.has(path) && mine.has(path) && (await sameContent(their, path, mine, path))) continue;
    const ext = extname(path);
    const stem = path.slice(0, path.length - ext.length);
    let name = '';
    for (let n = 2; name === '' || used.has(pathKey(name)) || mine.has(name); n++) name = `${stem} (${n})${ext}`;
    used.add(pathKey(name));
    out.set(path, name);
  }
  return out;
}
