/**
 * Built-in Genery fields stored in ValuesStr, keyed by rec_table code.
 * User-defined fields (id > 200) are text-stored when Fields.datatype = 12.
 */
export const TEXT_FIELDS: ReadonlyMap<number, ReadonlySet<number>> = new Map([
  [13, new Set([64, 65, 66, 67, 69, 70, 73, 85, 86, 89, 153, 154, 155])], // persons
  [14, new Set([93, 94, 99, 104])], // places
  [16, new Set([110, 115, 142])], // sources
  [7, new Set([37])], // events
  [4, new Set([9, 11, 16])], // documents
  [18, new Set([54, 57])], // tasks
  [9, new Set([48, 49, 50, 52])], // clans
  [15, new Set([105, 108])], // citations (SourceDetails)
  [10, new Set([135])], // fields
  [6, new Set([132, 133])], // roles
  [8, new Set([134])], // event types
]);

export const USER_FIELD_MIN_ID = 200;
export const USER_TEXT_DATATYPE = 12;
