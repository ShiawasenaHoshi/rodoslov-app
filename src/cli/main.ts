#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readInventory } from '../core/atdb/inventory.ts';
import { openAtdb } from '../core/atdb/open.ts';
import { LAYER_TABLES, readGeneryLayer } from '../core/atdb/read-layer.ts';
import { parseGDate } from '../core/atdb/dates.ts';
import type { GDate } from '../core/atdb/dates.ts';
import { isRodo } from '../core/platform.ts';
import { addParticipant, createEvent, deleteEvent, removeParticipant, setEventDate, setEventPlace, setParent } from '../core/workspace/ops-event.ts';
import { closeFile, openFile, saveFile, workspaceForFile } from '../core/workspace/session.ts';
import type { Workspace } from '../core/workspace/workspace.ts';
import type { Sex } from '../core/workspace/ops-person.ts';
import { createPerson, deletePerson, setSex } from '../core/workspace/ops-person.ts';
import { exportWorkspace } from '../core/workspace/export.ts';
import { setFavorite, setText } from '../core/workspace/ops.ts';
import { createWorkspace, history, openWorkspace, redo, undo } from '../core/workspace/workspace.ts';

class UsageError extends Error {
  override name = 'UsageError';
}

const USAGE = `usage:
  rodoslov open <file.atdb> [--force] [--fresh]
  rodoslov save <file.atdb> [--force]
  rodoslov close <file.atdb>
  rodoslov import-atdb <file> --project <dir>
  rodoslov export-atdb <file> --project <dir> [--force]
  rodoslov inspect --project <dir>
  rodoslov history --project <dir>
  rodoslov undo <opId> --project <dir> --confirm
  rodoslov redo <undoOpId> --project <dir> --confirm
  rodoslov set-text <guid> <fieldId> <text> --project <dir> --confirm [--lang <code>] [--clear]
  rodoslov set-favorite <guid> on|off --project <dir> --confirm
  rodoslov add-person --sex m|f|u --project <dir> --confirm [--surname S] [--name N] [--patronymic P]
  rodoslov set-sex <guid> m|f|u|none --project <dir> --confirm
  rodoslov delete-person <guid> --project <dir> --confirm
  rodoslov add-event <typeId> --project <dir> --confirm [--date D] [--place <placeGuid>]
  rodoslov set-date <eventGuid> <D>|--clear --project <dir> --confirm
  rodoslov set-place <eventGuid> <placeGuid>|--clear --project <dir> --confirm
  rodoslov add-participant <eventGuid> <personGuid> <roleId> --project <dir> --confirm
  rodoslov remove-participant <eventGuid> <personGuid> --project <dir> --confirm
  rodoslov delete-event <guid> --project <dir> --confirm
  rodoslov set-parent <childGuid> <parentGuid> father|mother --project <dir> --confirm

Every command that takes --project <dir> also takes --file <file.atdb> for a file opened with
\`rodoslov open\`; \`save\` writes the edits back to that file (keeping <file.atdb>.bak).
open/save refuse while another program (Genery) holds <file.atdb>.~lock; --force ignores a
stale lock. open --fresh sets aside a sidecar whose file changed on disk since.

date syntax <D>:
  1912-03-05 | 1912-03 | 1912     day, month or year precision
  ju:1877-04-12 | bc:44-03-15     Julian / BC calendar prefix
  ~X  calc:X  est:X  <X  >X        about, calculated, estimated, before, after
  from:X  to:X                     open period
  X..Y   from:X..Y                 range, period
  X|Y                              either of two dates

set-text: an empty <text> ("") clears the value, same as --clear.
A <text> starting with '-' must follow '--', after all options:
  rodoslov set-text --project <dir> --confirm <guid> <fieldId> -- -text`;

function requireConfirm(confirm: boolean, command: string): void {
  if (!confirm) throw new UsageError(`${command} writes the tree; owner must pass --confirm`);
}

const OPTIONS = {
  project: { type: 'string' },
  file: { type: 'string' },
  fresh: { type: 'boolean' },
  force: { type: 'boolean' },
  confirm: { type: 'boolean' },
  lang: { type: 'string' },
  clear: { type: 'boolean' },
  sex: { type: 'string' },
  surname: { type: 'string' },
  name: { type: 'string' },
  patronymic: { type: 'string' },
  date: { type: 'string' },
  place: { type: 'string' },
} as const;

type OptionName = keyof typeof OPTIONS;

const WRITE: readonly OptionName[] = ['project', 'file', 'confirm'];

/** Options each command accepts; anything else is a usage error, so typos are not ignored. */
const COMMAND_OPTIONS: Readonly<Record<string, readonly OptionName[]>> = {
  open: ['force', 'fresh'],
  save: ['force'],
  close: [],
  'import-atdb': ['project'],
  'export-atdb': ['project', 'file', 'force'],
  inspect: ['project', 'file'],
  history: ['project', 'file'],
  undo: WRITE,
  redo: WRITE,
  'set-text': [...WRITE, 'lang', 'clear'],
  'set-favorite': WRITE,
  'add-person': [...WRITE, 'sex', 'surname', 'name', 'patronymic'],
  'set-sex': WRITE,
  'delete-person': WRITE,
  'add-event': [...WRITE, 'date', 'place'],
  'set-date': [...WRITE, 'clear'],
  'set-place': [...WRITE, 'clear'],
  'add-participant': WRITE,
  'remove-participant': WRITE,
  'delete-event': WRITE,
  'set-parent': WRITE,
};

/** Commands that work on a file directly and take no --project/--file. */
const FILE_COMMANDS: ReadonlySet<string> = new Set(['open', 'save', 'close']);

function args(argv: string[], command: string) {
  const parsed = (() => {
    try {
      return parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
    } catch (e) {
      throw new UsageError(`${(e as Error).message}\n${USAGE}`);
    }
  })();
  const { values, positionals } = parsed;
  const allowed = new Set<string>(COMMAND_OPTIONS[command] ?? []);
  for (const key of Object.keys(values)) {
    if (!allowed.has(key)) throw new UsageError(`unknown option --${key} for ${command}\n${USAGE}`);
  }
  const project = values.project ?? '';
  const file = values.file;
  if (!FILE_COMMANDS.has(command)) {
    if (command === 'import-atdb' ? !project : !project === !file) {
      throw new UsageError(`${command === 'import-atdb' ? '--project is' : 'one of --project or --file is'} required\n${USAGE}`);
    }
  }
  return {
    project,
    file,
    fresh: values.fresh ?? false,
    force: values.force ?? false,
    confirm: values.confirm ?? false,
    lang: values.lang,
    clear: values.clear ?? false,
    sex: values.sex,
    surname: values.surname,
    name: values.name,
    patronymic: values.patronymic,
    date: values.date,
    place: values.place,
    positionals,
  };
}

function requireGuid(guid: string | undefined): string {
  if (!guid || !/^[0-9a-fA-F]{32}$/.test(guid)) throw new UsageError(`<guid> must be 32 hex characters\n${USAGE}`);
  return guid;
}

const SEX_FLAGS: Record<string, Sex> = { m: 1, f: 2, u: 3, none: null };

function parseSex(text: string | undefined, allowNone: boolean): Sex {
  if (text === undefined || !(text in SEX_FLAGS) || (!allowNone && text === 'none')) {
    throw new UsageError(`sex must be ${allowNone ? 'm|f|u|none' : 'm|f|u'}\n${USAGE}`);
  }
  return SEX_FLAGS[text]!;
}

function parseDate(text: string): GDate {
  try {
    return parseGDate(text);
  } catch (e) {
    throw new UsageError(`bad date ${JSON.stringify(text)}: ${(e as Error).message}\n${USAGE}`);
  }
}

function positiveInt(text: string | undefined, what: string): number {
  if (text === undefined || !/^[1-9]\d*$/.test(text)) throw new UsageError(`<${what}> must be a positive integer\n${USAGE}`);
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new UsageError(`<${what}> must be a positive integer\n${USAGE}`);
  return n;
}

/** A `.rodo` says who set each value, and a script here has no way to sign: a human's name would stay under its change. */
function refuseRodo(file: string): void {
  if (isRodo(file)) throw new UsageError('the command line edits .atdb files only; open a .rodo in the Rodoslov window or export it to .atdb');
}

/** The workspace named by --project, or the sidecar of a file opened with `rodoslov open`. */
async function wsOf(a: { project: string; file?: string }): Promise<Workspace> {
  if (a.file !== undefined) refuseRodo(a.file);
  return a.file !== undefined ? workspaceForFile(a.file) : openWorkspace(a.project);
}

async function main(argv: string[]): Promise<unknown> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'open': {
      const { force, fresh, positionals } = args(rest, command);
      const file = positionals[0];
      if (!file || positionals.length > 1) throw new UsageError(`usage: open <file.atdb>\n${USAGE}`);
      refuseRodo(file);
      return (await openFile(file, { force, fresh })).result;
    }
    case 'save': {
      const { force, positionals } = args(rest, command);
      const file = positionals[0];
      if (!file || positionals.length > 1) throw new UsageError(`usage: save <file.atdb>\n${USAGE}`);
      refuseRodo(file);
      return saveFile(file, { force });
    }
    case 'close': {
      const { positionals } = args(rest, command);
      const file = positionals[0];
      if (!file || positionals.length > 1) throw new UsageError(`usage: close <file.atdb>\n${USAGE}`);
      refuseRodo(file);
      return closeFile(file);
    }
    case 'import-atdb': {
      const { project, positionals } = args(rest, command);
      const file = positionals[0];
      if (!file) throw new UsageError(`missing <file>\n${USAGE}`);
      const ws = await createWorkspace(file, project);
      return { project: ws.project.dir, base: ws.project.base };
    }
    case 'export-atdb': {
      const a = args(rest, command);
      const out = a.positionals[0];
      if (!out) throw new UsageError(`missing <file>\n${USAGE}`);
      return exportWorkspace(await wsOf(a), out, { force: a.force });
    }
    case 'inspect': {
      const { project, file } = args(rest, command);
      const ws = await wsOf({ project, file });
      const h = openAtdb(ws.workFile);
      try {
        const layer = readGeneryLayer(h);
        const layerCounts: Record<string, number> = { values: layer.values.length };
        for (const key of Object.keys(LAYER_TABLES) as (keyof typeof LAYER_TABLES)[]) {
          layerCounts[key] = layer[key].length;
        }
        return { base: ws.project.base, journalOps: history(ws).length, inventory: readInventory(h), layerCounts };
      } finally {
        h.close();
      }
    }
    case 'history': {
      const { project, file } = args(rest, command);
      return { ops: history(await wsOf({ project, file })) };
    }
    case 'undo':
    case 'redo': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const id = positiveInt(positionals[0], 'opId');
      const ws = await wsOf({ project, file });
      return command === 'undo' ? undo(ws, id, 'owner') : redo(ws, id, 'owner');
    }
    case 'set-text': {
      const { project, file, confirm, lang, clear, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const [guidArg, field, text] = positionals;
      const guid = requireGuid(guidArg);
      const fieldId = positiveInt(field, 'fieldId');
      if (clear ? text !== undefined : text === undefined) {
        throw new UsageError(`usage: set-text <guid> <fieldId> <text>|--clear (not both)\n${USAGE}`);
      }
      const value = clear || text === '' ? null : text!;
      return { op: setText(await wsOf({ project, file }), { guid, fieldId, lang: lang ?? null, text: value, actor: 'owner' }) };
    }
    case 'set-favorite': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const [guidArg, state] = positionals;
      const guid = requireGuid(guidArg);
      if ((state !== 'on' && state !== 'off')) throw new UsageError(`usage: set-favorite <guid> on|off\n${USAGE}`);
      return { op: setFavorite(await wsOf({ project, file }), { guid, favorite: state === 'on', actor: 'owner' }) };
    }
    case 'add-person': {
      const a = args(rest, command);
      requireConfirm(a.confirm, command);
      const sex = parseSex(a.sex, false);
      const ws = await wsOf(a);
      return createPerson(ws, { sex, surname: a.surname, name: a.name, patronymic: a.patronymic, actor: 'owner' });
    }
    case 'set-sex': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const guid = requireGuid(positionals[0]);
      const sex = parseSex(positionals[1], true);
      return { op: setSex(await wsOf({ project, file }), { guid, sex, actor: 'owner' }) };
    }
    case 'delete-person': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const guid = requireGuid(positionals[0]);
      return { op: deletePerson(await wsOf({ project, file }), { guid, actor: 'owner' }) };
    }
    case 'add-event': {
      const a = args(rest, command);
      requireConfirm(a.confirm, command);
      const eventTypeId = positiveInt(a.positionals[0], 'typeId');
      const date = a.date !== undefined ? parseDate(a.date) : undefined;
      const placeGuid = a.place !== undefined ? requireGuid(a.place) : undefined;
      return createEvent(await wsOf(a), { eventTypeId, date, placeGuid, actor: 'owner' });
    }
    case 'set-date': {
      const { project, file, confirm, clear, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const guid = requireGuid(positionals[0]);
      if (clear ? positionals[1] !== undefined : positionals[1] === undefined) {
        throw new UsageError(`usage: set-date <eventGuid> <D>|--clear (not both)\n${USAGE}`);
      }
      const date = clear ? null : parseDate(positionals[1]!);
      return { op: setEventDate(await wsOf({ project, file }), { guid, date, actor: 'owner' }) };
    }
    case 'set-place': {
      const { project, file, confirm, clear, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const guid = requireGuid(positionals[0]);
      if (clear ? positionals[1] !== undefined : positionals[1] === undefined) {
        throw new UsageError(`usage: set-place <eventGuid> <placeGuid>|--clear (not both)\n${USAGE}`);
      }
      const placeGuid = clear ? null : requireGuid(positionals[1]);
      return { op: setEventPlace(await wsOf({ project, file }), { guid, placeGuid, actor: 'owner' }) };
    }
    case 'add-participant': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const eventGuid = requireGuid(positionals[0]);
      const personGuid = requireGuid(positionals[1]);
      const roleId = positiveInt(positionals[2], 'roleId');
      return { op: addParticipant(await wsOf({ project, file }), { eventGuid, personGuid, roleId, actor: 'owner' }) };
    }
    case 'remove-participant': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const eventGuid = requireGuid(positionals[0]);
      const personGuid = requireGuid(positionals[1]);
      return { op: removeParticipant(await wsOf({ project, file }), { eventGuid, personGuid, actor: 'owner' }) };
    }
    case 'delete-event': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const guid = requireGuid(positionals[0]);
      return { op: deleteEvent(await wsOf({ project, file }), { guid, actor: 'owner' }) };
    }
    case 'set-parent': {
      const { project, file, confirm, positionals } = args(rest, command);
      requireConfirm(confirm, command);
      const childGuid = requireGuid(positionals[0]);
      const parentGuid = requireGuid(positionals[1]);
      const which = positionals[2];
      if (which !== 'father' && which !== 'mother') throw new UsageError(`usage: set-parent <childGuid> <parentGuid> father|mother\n${USAGE}`);
      return { op: setParent(await wsOf({ project, file }), { childGuid, parentGuid, parent: which, actor: 'owner' }) };
    }
    default:
      throw new UsageError(`unknown command ${JSON.stringify(command ?? '')}\n${USAGE}`);
  }
}

main(process.argv.slice(2)).then(
  (result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  },
  (e: unknown) => {
    const err = e instanceof Error ? e : new Error(String(e));
    process.stdout.write(`${JSON.stringify({ error: { type: err.name, message: err.message } })}\n`);
    process.exitCode = 1;
  },
);
