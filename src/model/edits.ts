import type { Frame } from '../core/atdb/genery-layer.ts';
import type { GDate } from '../core/atdb/dates.ts';

/** Object guid (32 hex chars), or `$name` for an object created earlier in the same list. */
export type Target = string;

export type EditTable = 'person' | 'event' | 'place' | 'source' | 'document' | 'clan' | 'task' | 'eventType' | 'eventRole' | 'field';

export type EditValue =
  | { kind: 'str'; text: string }
  | { kind: 'num'; num: number; num2?: number | null }
  | { kind: 'date'; date: GDate }
  | { kind: 'link'; to: Target };

/** Columns kept in the object tables themselves. `eventType`/`parent` also accept a Target. */
export type EditCols = Partial<{
  sex: 1 | 2 | 3 | null;
  eventType: number;
  parent: Target | null;
  /** Groups historical names: joins the group of that place; null leaves the group. */
  sameAs: Target | null;
  maskFull: number | null;
  maskShort: number | null;
  color: number | null;
  sourceType: 0 | 1 | 2 | null;
  path: string;
  /** Event types */
  order: number;
  /** Fields */
  tableCode: number;
  dataType: number;
  area: string | null;
  noAutofill: boolean;
  /** Roles */
  maxOne: boolean;
  roleType: 0 | 1 | 2 | 3;
  isMain: boolean;
}>;

export type LinkKind = 'source' | 'document' | 'task';

export type Edit =
  | { op: 'create'; ref: string; table: EditTable; cols?: EditCols }
  | { op: 'delete'; target: Target }
  | { op: 'set'; target: Target; field: number; value: EditValue | null }
  | { op: 'cols'; target: Target; cols: EditCols }
  | { op: 'meta'; target: Target; conf?: number; trust?: number; fav?: boolean }
  | { op: 'join'; ref?: string; event: Target; person: Target; role: number }
  | { op: 'leave'; event: Target; person: Target }
  | { op: 'roles'; event: Target; set: { person: Target; role: number }[] }
  /** Father or mother through the child's Birth event, as Genery's person card does; null clears. */
  | { op: 'setParent'; child: Target; which: 'father' | 'mother'; parent: Target | null }
  | { op: 'link'; ref?: string; kind: LinkKind; from: Target; to: Target; frame?: Frame | null; main?: boolean }
  | { op: 'frame'; target: Target; frame: Frame | null }
  | { op: 'mainPhoto'; target: Target; main: boolean }
  | { op: 'unlink'; target: Target }
  /** Moves an event one step in a person's list; refused when dates contradict the new place. */
  | { op: 'moveEvent'; person: Target; event: Target; dir: -1 | 1 }
  /** Everything of `drop` goes to `keep`; `take` lists fields whose value comes from `drop`. */
  | { op: 'mergePersons'; keep: Target; drop: Target; take: number[] };

export interface EditBatch { summary: string; edits: Edit[] }
export interface EditResult { opId: number | null; refs: Record<string, string> }
