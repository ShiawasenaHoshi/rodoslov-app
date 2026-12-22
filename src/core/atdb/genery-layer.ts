export interface RecRef {
  recTable: number;
  recId: number;
}

/** Common metadata from the Recs table. */
export interface RecMeta extends RecRef {
  /** Recs.guid as 32 lowercase hex chars; stable identity across files. */
  guid: string;
  /** Recs.di as stored by Genery. */
  created: string;
  /** Recs.de as stored by Genery. */
  edited: string | null;
  conf: number | null;
  trust: number | null;
  favorite: boolean;
}

export interface Person { meta: RecMeta; sex: number | null }
export interface GEvent { meta: RecMeta; eventTypeId: number }
export interface Participation {
  meta: RecMeta;
  personId: number;
  eventId: number;
  roleId: number;
  orderInPerson: number | null;
  orderInEvent: number | null;
}
/** Schema objects: built-in ones have no Recs row, so meta is null. */
export interface SchemaRecord {
  ref: RecRef;
  meta: RecMeta | null;
  builtIn: boolean;
}
export interface EventType extends SchemaRecord { order: number }
export interface EventRole extends SchemaRecord {
  eventTypeId: number | null;
  maxCount: number | null;
  order: number | null;
  roleType: number | null;
  isMain: boolean;
}
export interface Field extends SchemaRecord {
  tableCode: number;
  dataType: number | null;
  area: string | null;
  defaultValue: number | null;
  noAutofill: boolean;
  eventTypeId: number | null;
  eventTypeOrder: number | null;
}
export interface Place {
  meta: RecMeta;
  parentId: number | null;
  groupId: number | null;
  maskFull: number | null;
  maskShort: number | null;
}
export interface Source { meta: RecMeta; sourceType: number | null }
export interface Citation {
  meta: RecMeta;
  sourceId: number;
  target: RecRef;
  orderInSource: number | null;
  orderInTarget: number | null;
}
export interface GDocument { meta: RecMeta; path: string }
export interface Frame { x1: number; y1: number; x2: number; y2: number }
export interface DocumentLink {
  meta: RecMeta;
  documentId: number;
  target: RecRef;
  orderInDocument: number | null;
  orderInTarget: number | null;
  isMain: boolean;
  /** Fragment rectangle; units not yet confirmed. */
  frame: Frame | null;
}
export interface Clan { meta: RecMeta; color: number | null }
export interface Task { meta: RecMeta }
export interface TaskLink {
  meta: RecMeta;
  taskId: number;
  target: RecRef;
  orderInTask: number | null;
  orderInTarget: number | null;
}

interface ValueBase {
  /** Row id in its Values* table. */
  id: number;
  fieldId: number;
  owner: RecRef;
  conf: number | null;
  trust: number | null;
}
export interface StrValue extends ValueBase { kind: 'str'; lang: string | null; text: string | null }
export interface DateParts { d: number | null; m: number | null; y: number | null }
export interface DateValue extends ValueBase {
  kind: 'date';
  first: DateParts;
  second: DateParts;
  calendar: number | null;
  calendar2: number | null;
  /** Date kind code, see DateType in dates.ts. */
  dateType: number | null;
  sort: [number | null, number | null, number | null, number | null];
}
export interface NumValue extends ValueBase { kind: 'num'; num: number | null; num2: number | null }
export interface LinkValue extends ValueBase { kind: 'link'; link: RecRef }
export type FieldValue = StrValue | DateValue | NumValue | LinkValue;

export interface GeneryLayer {
  persons: Person[];
  events: GEvent[];
  participations: Participation[];
  eventTypes: EventType[];
  eventRoles: EventRole[];
  fields: Field[];
  places: Place[];
  sources: Source[];
  citations: Citation[];
  documents: GDocument[];
  documentLinks: DocumentLink[];
  clans: Clan[];
  tasks: Task[];
  taskLinks: TaskLink[];
  values: FieldValue[];
}
