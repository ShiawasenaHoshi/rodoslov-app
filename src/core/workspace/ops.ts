import type { DatabaseSync } from 'node:sqlite';
import { TEXT_FIELDS, USER_FIELD_MIN_ID, USER_TEXT_DATATYPE } from '../atdb/text-fields.ts';
import { WorkspaceError } from './errors.ts';
import { LOGGED_TABLES, crlf, editObject, guidBlob, owner } from './genery-write.ts';
import { runOperation } from './workspace.ts';
import type { Actor, OpRecord, Workspace } from './workspace.ts';

export { LOGGED_TABLES };
/** Older name of the edit bookkeeping helper. */
export const touchEdited = editObject;

export function setText(
  ws: Workspace,
  args: { guid: string; fieldId: number; lang?: string | null; text: string | null; actor: Actor },
): OpRecord | null {
  const lang = args.lang ?? null;
  const text = args.text === null ? null : crlf(args.text);
  return runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-text',
      summary: `set-text ${args.guid.slice(0, 8)} f${args.fieldId}`,
      params: { guid: args.guid, fieldId: args.fieldId },
    },
    (db) => {
      const o = owner(db, args.guid);
      const f = db.prepare('SELECT id, tablecode, datatype FROM Fields WHERE id = ?').get(args.fieldId) as
        | { id: number; tablecode: number; datatype: number | null }
        | undefined;
      if (!f) throw new WorkspaceError(`unknown field ${args.fieldId}`);
      if (f.tablecode !== o.recTable) throw new WorkspaceError(`field ${f.id} belongs to table ${f.tablecode}, not ${o.recTable}`);
      const textStored =
        f.id > USER_FIELD_MIN_ID ? f.datatype === USER_TEXT_DATATYPE : (TEXT_FIELDS.get(o.recTable)?.has(f.id) ?? false);
      if (!textStored) throw new WorkspaceError(`field ${f.id} is not a text field`);
      const rows = db
        .prepare('SELECT id FROM ValuesStr WHERE rec_table = ? AND rec_id = ? AND f_id = ? AND lang IS ?')
        .all(o.recTable, o.recId, args.fieldId, lang) as { id: number }[];
      if (rows.length > 1) throw new WorkspaceError(`object has ${rows.length} values for field ${args.fieldId}`);
      const existing = rows[0];
      let changes = 0;
      if (text === null) {
        if (existing) changes = Number(db.prepare('DELETE FROM ValuesStr WHERE id = ?').run(existing.id).changes);
      } else if (existing) {
        changes = Number(
          db.prepare('UPDATE ValuesStr SET vstr = ? WHERE id = ? AND vstr IS NOT ?').run(text, existing.id, text).changes,
        );
      } else {
        changes = Number(
          db
            .prepare('INSERT INTO ValuesStr (f_id, rec_table, rec_id, lang, vstr) VALUES (?, ?, ?, ?, ?)')
            .run(args.fieldId, o.recTable, o.recId, lang, text).changes,
        );
      }
      if (changes > 0) touchEdited(db, o.recTable, o.recId);
    },
  ).op;
}

export function setFavorite(ws: Workspace, args: { guid: string; favorite: boolean; actor: Actor }): OpRecord | null {
  return runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-favorite',
      summary: `favorite ${args.guid.slice(0, 8)} ${args.favorite ? 'on' : 'off'}`,
      params: { guid: args.guid, favorite: args.favorite },
    },
    (db) => {
      const o = owner(db, args.guid);
      const value = args.favorite ? 1 : null;
      const res = db.prepare('UPDATE Recs SET fav = ? WHERE guid = ? AND fav IS NOT ?').run(value, guidBlob(args.guid), value);
      if (Number(res.changes) > 0) touchEdited(db, o.recTable, o.recId);
    },
  ).op;
}
