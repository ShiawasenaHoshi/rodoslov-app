/**
 * Genery `rec_table` codes (see Recs triggers in the .atdb schema).
 * Confirmed from triggers in schema version 8.
 */
export const RecTable = {
  DocumentLink: 3, // DocumentDetails
  Document: 4, // Documents
  Participation: 5, // EventDetails
  EventRole: 6, // EventRoles
  Event: 7, // Events
  EventType: 8, // EventTypes
  Clan: 9, // Families
  Field: 10, // Fields
  Person: 13, // Persons
  Place: 14, // Places
  Citation: 15, // SourceDetails
  Source: 16, // Sources
  Task: 18, // Tasks
  TaskLink: 21, // TaskDetails
} as const;

export type RecTableCode = (typeof RecTable)[keyof typeof RecTable];
