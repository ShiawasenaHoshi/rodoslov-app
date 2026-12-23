// Writes assets/empty.atdb: a new, empty tree in the «Древо Жизни 6» data format (version 8).
// Table and column names, the codes of built-in types, roles and fields are what the format consists of; both programs
// must agree on them. Run: node scripts/make-empty-atdb.ts [out]
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const out = process.argv[2] ?? join(import.meta.dirname, '../assets/empty.atdb');

const ID = 'id INTEGER PRIMARY KEY';
const ref = (col: string, table: string, extra = ' NOT NULL'): string =>
  `${col} INTEGER${extra} REFERENCES ${table}(id) ON DELETE CASCADE ON UPDATE CASCADE`;
/** A pointer to any object: table code + row id, both kept in Recs. */
const object = (table: string, id: string): string =>
  `FOREIGN KEY(${table}, ${id}) REFERENCES Recs(rec_table, rec_id) ON DELETE CASCADE ON UPDATE CASCADE`;
const OWNER = ['rec_table INTEGER NOT NULL', 'rec_id INTEGER NOT NULL'];
const TRUST = ['lconf INTEGER', 'ltrust INTEGER'];
const ints = (names: string): string[] => names.split(' ').map((n) => `${n} INTEGER`);
/** A typed value of a field of some object. */
const value = (...cols: string[]): string[] => [ID, ref('f_id', 'Fields'), ...OWNER, ...cols, ...TRUST, object('rec_table', 'rec_id')];
/** A link «source/document/task ↔ object» with an order on both sides. */
const link = (col: string, table: string, ...cols: string[]): string[] =>
  [ID, ref(col, table), ...OWNER, ...ints(`${col[0]!}_ord rec_ord`), ...cols, object('rec_table', 'rec_id')];

const TABLES: Record<string, string[]> = {
  Global: [ID, 'version INTEGER', 'guid TEXT', 'srcguid TEXT', 'mainlang TEXT', 'params TEXT'],
  Recs: [ID, ...OWNER, 'guid BLOB NOT NULL DEFAULT (RANDOMBLOB(16))', 'di DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP',
    'de DATETIME', ...TRUST, 'fav INTEGER'],
  Log: [ID, ...OWNER, 'action INTEGER', 'moment DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP', 'name TEXT'],
  EventTypes: [ID, 'ord INTEGER NOT NULL'],
  EventRoles: [ID, ref('et_id', 'EventTypes', ''), ...ints('maxcount ord roletype ismain')],
  Fields: [ID, 'tablecode INTEGER NOT NULL', 'datatype INTEGER', 'area TEXT', ...ints('defval noautofill'), 'icon BLOB',
    ref('et_id', 'EventTypes', ''), 'et_ord INTEGER'],
  Persons: [ID, 'sex INTEGER'],
  Families: [ID, 'color INTEGER'],
  Sources: [ID, 'stype INTEGER'],
  Tasks: [ID],
  Places: [ID, ref('parent_id', 'Places', ''), ...ints('group_id maskfull maskshort'), 'global_id BLOB'],
  Documents: [ID, 'path TEXT NOT NULL', 'preview BLOB', 'previewdate DATETIME', 'previewprop REAL'],
  Events: [ID, ref('et_id', 'EventTypes')],
  EventDetails: [ID, ref('p_id', 'Persons'), ref('e_id', 'Events'), ref('er_id', 'EventRoles'), ...ints('e_ord p_ord')],
  SourceDetails: link('s_id', 'Sources'),
  TaskDetails: link('t_id', 'Tasks'),
  DocumentDetails: link('d_id', 'Documents', 'ismain INTEGER', 'x1 REAL', 'y1 REAL', 'x2 REAL', 'y2 REAL', 'preview BLOB', 'previewdate DATETIME'),
  ValuesStr: value('lang TEXT', 'vstr TEXT'),
  ValuesNum: value('vnum REAL', 'vnum2 REAL'),
  ValuesDates: value(...ints('d m y d2 m2 y2 calendar calendar2 type sort sort2 sort3 sort4')),
  ValuesLinks: [ID, ref('f_id', 'Fields'), ...OWNER, 'vlink_table INTEGER NOT NULL', 'vlink_id INTEGER NOT NULL', ...TRUST,
    object('rec_table', 'rec_id'), object('vlink_table', 'vlink_id')],
};

/** name: [table, columns, unique] */
const INDEXES: Record<string, [string, string, true?]> = {
  iDD_doc: ['DocumentDetails', 'd_id, rec_ord'],
  iDD_rec: ['DocumentDetails', 'rec_table, rec_id, d_ord'],
  iDD_recmain: ['DocumentDetails', 'rec_table, rec_id, ismain'],
  iDD_search: ['DocumentDetails', 'd_id, rec_table, rec_id', true],
  iED_E: ['EventDetails', 'e_id, er_id'],
  iED_E2: ['EventDetails', 'e_id, p_ord'],
  iED_ER: ['EventDetails', 'er_id'],
  iED_P: ['EventDetails', 'p_id, er_id'],
  iED_P2: ['EventDetails', 'p_id, e_ord'],
  iED_PE: ['EventDetails', 'p_id, e_id', true],
  iER_ET: ['EventRoles', 'et_id, ord'],
  iE_ET: ['Events', 'et_id'],
  iF_et_id: ['Fields', 'et_id'],
  iF_tablecode: ['Fields', 'tablecode'],
  iLog: ['Log', 'rec_table, rec_id'],
  iPl_group: ['Places', 'group_id'],
  iPl_parent: ['Places', 'parent_id'],
  iRecs: ['Recs', 'rec_table, rec_id', true],
  iSD_R: ['SourceDetails', 'rec_table, rec_id, s_ord'],
  iSD_S: ['SourceDetails', 's_id, rec_ord'],
  iTD_R: ['TaskDetails', 'rec_table, rec_id, t_ord'],
  iTD_S: ['TaskDetails', 't_id, rec_ord'],
  iVD_F: ['ValuesDates', 'f_id, rec_id'],
  iVD_R: ['ValuesDates', 'rec_table, rec_id'],
  iVL_F: ['ValuesLinks', 'f_id, rec_id'],
  iVL_R: ['ValuesLinks', 'rec_table, rec_id'],
  iVL_R2: ['ValuesLinks', 'vlink_table, vlink_id'],
  iVN_F: ['ValuesNum', 'f_id, rec_id'],
  iVN_R: ['ValuesNum', 'rec_table, rec_id'],
  iVS_F: ['ValuesStr', 'f_id, rec_id, lang'],
  iVS_R: ['ValuesStr', 'rec_table, rec_id'],
};

/** Tables whose rows are objects with a guid and dates in Recs, by table code. */
const OBJECTS: Record<string, number> = {
  DocumentDetails: 3, Documents: 4, EventDetails: 5, EventRoles: 6, Events: 7, EventTypes: 8, Families: 9,
  Fields: 10, Persons: 13, Places: 14, SourceDetails: 15, Sources: 16, Tasks: 18, TaskDetails: 21,
};

/** Order groups of event types; every other built-in type is in group 300. */
const TYPE_ORD: Record<number, number> = { 1: 200, 2: 400, 34: 500, 35: 500 };
const LAST_TYPE = 37;
/** id, event type, max count, order, kind, main. */
const ROLES: (number | null)[][] = [
  [1, 1, null, 1, 1, 1], [2, 1, 1, 2, 2, 0], [3, 1, 1, 3, 2, 0], [4, 2, null, 1, 0, 1], [5, 3, 1, 1, 2, 1],
  [6, 3, 1, 2, 2, 1], [7, 4, 1, 1, 3, 1], [8, 4, 1, 2, 3, 1], [9, 8, null, 1, 1, 1], [10, 8, 1, 2, 2, 0],
  [11, 8, 1, 3, 2, 0], [12, 24, 1, 1, 3, 1], [13, 24, 1, 2, 3, 1], [14, 25, 1, 1, 2, 1], [15, 25, 1, 2, 2, 1],
  [16, 26, 1, 1, 2, 1], [17, 26, 1, 2, 2, 1], [18, 27, 1, 1, 2, 1], [19, 27, 1, 2, 2, 1], [20, 28, 1, 1, 2, 1],
  [21, 28, 1, 2, 2, 1], [22, 29, 1, 1, 2, 1], [23, 29, 1, 2, 2, 1], [24, 30, 1, 1, 2, 1], [25, 30, 1, 2, 2, 1],
  [26, null, null, null, 0, 0], [27, null, null, null, 0, 0], [28, 31, 1, 1, 2, 1], [29, 31, 1, 2, 2, 1],
  [30, 7, null, 1, 0, 1], [31, 7, null, 2, 0, 0], [32, 7, null, 3, 0, 0], [36, 34, null, 1, 0, 1],
  [37, 35, null, 1, 0, 1], [38, 36, 1, 1, 3, 1], [39, 36, 1, 2, 3, 1], [40, 37, 1, 1, 2, 1], [41, 37, 1, 2, 2, 1],
];
/** id, table code, grammatical hint, not suggested while typing, event type, order in it. */
const FIELDS: (number | string | null)[][] = [
  [3, 3], [4, 3], [5, 3], [6, 4], [7, 4], [8, 4, null, null, null, 3], [9, 4, null, 1, null, 1],
  [10, 4, null, null, null, 2], [11, 4, null, null, null, 5], [12, 4], [13, 4], [14, 4], [15, 4], [16, 4], [17, 5],
  [18, 5], [19, 5], [20, 6], [21, 6], [22, 6], [23, 7], [24, 7], [25, 7, null, null, 19, 1], [26, 7], [27, 7],
  [28, 7, null, null, null, 2], [29, 7, null, null, null, 1], [30, 7], [31, 7], [32, 7], [33, 7], [34, 7], [35, 7],
  [36, 7], [37, 7], [38, 7, null, null, 2, 1], [39, 7, null, null, 33, 1], [40, 7, null, null, 33, 2],
  [41, 7, null, null, 6, 1], [42, 7, null, null, 6, 2], [43, 7, null, null, 22, 1], [44, 7, null, null, 22, 2],
  [45, 7, null, null, 22, 3], [46, 7, null, null, 18, 1], [47, 8], [48, 9, null, 1, null, 2],
  [49, 9, null, 1, null, 3], [50, 9, null, 1, null, 1], [51, 9], [52, 9], [54, 18, null, 1, null, 1], [55, 18],
  [56, 18], [57, 18], [58, 13], [59, 13], [60, 13], [61, 13], [62, 13], [63, 13, null, null, null, 2],
  [64, 13, 'MF'], [65, 13, 'mF'], [66, 13, 'MF'], [67, 13, 'MF'], [68, 13], [69, 13, 'mf'], [70, 13, 'mf'],
  [71, 13], [72, 13], [73, 13, 'MF', null, null, 3], [74, 13], [75, 13], [76, 13], [77, 13], [78, 13], [79, 13],
  [80, 13], [81, 13], [82, 13], [83, 13, null, null, null, 1], [84, 13], [85, 13, 'mf', 1, null, 4],
  [86, 13, 'mf', 1, null, 5], [87, 13], [88, 13], [89, 13], [90, 14], [91, 14], [92, 14, null, null, null, 3],
  [93, 14, null, 1, null, 1], [94, 14, null, 1, null, 2], [95, 14, null, null, null, 5], [96, 14],
  [97, 14, null, null, null, 4], [98, 14], [99, 14, null, 1, null, 6], [100, 14], [101, 14], [102, 14], [103, 14],
  [104, 14], [105, 15, null, 1], [106, 15], [107, 15], [108, 15], [109, 16, null, null, null, 3],
  [110, 16, null, 1, null, 1], [111, 16], [112, 16], [113, 16], [114, 16], [115, 16], [116, 16],
  [117, 7, null, null, 32, 1], [118, 7, null, null, 32, 2], [119, 7, null, null, 32, 3],
  [120, 7, null, null, null, 3], [124, 9], [125, 9], [126, 9], [128, 4, null, null, null, 4], [129, 4], [130, 9],
  [131, 16], [132, 6], [133, 6], [134, 8], [135, 10], [136, 13], [137, 18], [138, 16, null, null, null, 5],
  [139, 18], [140, 18], [141, 16, null, null, null, 2], [142, 16, null, null, null, 4],
  [145, 18, null, null, null, 3], [146, 18, null, null, null, 2], [147, 18, null, null, null, 4], [148, 21],
  [149, 21], [150, 21], [151, 18, null, null, null, 5], [152, 18], [153, 13, 'mf', 1, null, 8],
  [154, 13, 'mf', null, null, 6], [155, 13, 'mf', null, null, 7],
];
/** Built-in fields added by later versions of the format: these do have a Recs row. */
const LATE_FIELDS = new Set([25, 92, 117, 118, 119, 120, 138, 152, 153, 154, 155]);
/** Ids up to this one are reserved for built-in rows; a placeholder keeps the user's own ids above it. */
const RESERVED = 200;

rmSync(out, { force: true });
const db = new DatabaseSync(out);
db.exec('BEGIN');
for (const [table, cols] of Object.entries(TABLES)) db.exec(`CREATE TABLE ${table} (${cols.join(', ')})`);
for (const [name, [table, cols, unique]] of Object.entries(INDEXES)) {
  db.exec(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${table} (${cols})`);
}

const addField = db.prepare('INSERT INTO Fields (id, tablecode, area, noautofill, et_id, et_ord) VALUES (?, ?, ?, ?, ?, ?)');
const addFields = (late: boolean): void => {
  for (const f of FIELDS) if (LATE_FIELDS.has(f[0] as number) === late) addField.run(...Array.from({ length: 6 }, (_, i) => f[i] ?? null));
};
db.prepare('INSERT INTO Global (id, version, mainlang) VALUES (1, 8, ?)').run('ru');
for (let id = 1; id <= LAST_TYPE; id++) db.prepare('INSERT INTO EventTypes (id, ord) VALUES (?, ?)').run(id, TYPE_ORD[id] ?? 300);
const addRole = db.prepare('INSERT INTO EventRoles (id, et_id, maxcount, ord, roletype, ismain) VALUES (?, ?, ?, ?, ?, ?)');
for (const r of ROLES) addRole.run(...Array.from({ length: 6 }, (_, i) => r[i] ?? null));
addFields(false);

// a later version of the format may look for them by name
const TRIGGER_NAMES: Record<string, string> = {
  DocumentDetails: 'DD', Documents: 'D', EventDetails: 'ED', EventRoles: 'ER', EventTypes: 'ET', Events: 'E', Families: 'Fam',
  Fields: 'F', Persons: 'P', Places: 'Pl', SourceDetails: 'SD', Sources: 'S', TaskDetails: 'TD', Tasks: 'T',
};
// from here on every new object gets its Recs row, and loses it when deleted
for (const [table, code] of Object.entries(OBJECTS)) {
  const t = TRIGGER_NAMES[table]!;
  db.exec(`CREATE TRIGGER t${t}_ai AFTER INSERT ON ${table} BEGIN INSERT INTO Recs (rec_table, rec_id) VALUES (${code}, new.id); END`);
  db.exec(`CREATE TRIGGER t${t}_ad AFTER DELETE ON ${table} BEGIN DELETE FROM Recs WHERE rec_table = ${code} AND rec_id = old.id; END`);
}
addFields(true);
db.exec(`INSERT INTO EventTypes (id, ord) VALUES (${RESERVED}, 0); INSERT INTO EventRoles (id) VALUES (${RESERVED});
  INSERT INTO Fields (id, tablecode) VALUES (${RESERVED}, 0)`);
db.exec('COMMIT; VACUUM');
db.close();
