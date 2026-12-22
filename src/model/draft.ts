import type { Edit, EditCols, EditTable, EditValue, Target } from './edits.ts';
import { F, T } from './fields.ts';
import type { Model } from './model.ts';

/** An object chosen from a list, or the name of one to create. */
export type Pick = { id: number } | { create: string } | null;
export const TABLE_NAME: Record<number, EditTable> = { [T.Person]: 'person', [T.Event]: 'event', [T.Place]: 'place', [T.Source]: 'source', [T.Document]: 'document', [T.Clan]: 'clan', [T.Task]: 'task' };

/** Collects edits; names typed into pickers become new objects once each. */
export class Draft {
  readonly edits: Edit[] = [];
  private n = 0;
  private readonly made = new Map<string, Target>();
  private readonly m: Model;
  constructor(m: Model) { this.m = m; }
  create(table: EditTable, cols?: EditCols): Target {
    const ref = `n${++this.n}`;
    this.edits.push(cols ? { op: 'create', ref, table, cols } : { op: 'create', ref, table });
    return `$${ref}`;
  }
  text(target: Target, field: number, text: string): void { this.edits.push({ op: 'set', target, field, value: text.trim() === '' ? null : { kind: 'str', text } }); }
  value(target: Target, field: number, value: EditValue | null): void { this.edits.push({ op: 'set', target, field, value }); }
  target(table: number, p: Pick, sex?: 1 | 2): Target | null {
    if (p === null) return null;
    if ('id' in p) return this.m.guidOf(table, p.id);
    const key = `${table}:${sex ?? ''}:${p.create.toLowerCase()}`;
    let t = this.made.get(key);
    if (!t) { t = this.make(table, p.create, sex); this.made.set(key, t); }
    return t;
  }
  private make(table: number, name: string, sex?: 1 | 2): Target {
    if (table === T.Place) return this.place(name);
    if (table === T.Person) {
      // «Иванов Иван Петрович»
      const [a = '', b, ...c] = name.split(/\s+/);
      const t = this.create('person', sex ? { sex } : undefined);
      if (b === undefined) this.text(t, F.Name, a);
      else { this.text(t, F.Surname, a); this.text(t, F.Name, b); if (c.length) this.text(t, F.Patronymic, c.join(' ')); }
      return t;
    }
    const t = this.create(TABLE_NAME[table]!);
    this.text(t, table === T.Clan ? F.ClanName : table === T.Source ? F.SourceTitle : F.TaskTitle, name);
    return t;
  }
  /** «Губерния, уезд, село»: existing levels are reused, missing ones are created. */
  private place(name: string): Target {
    const parts = name.split(',').map((s) => s.trim()).filter(Boolean);
    let parent: number | null = null;
    let target: Target | null = null;
    let known = true;
    for (const part of parts) {
      const hit: number | undefined = known ? this.m.layer.places.find((p) => p.parentId === parent && this.m.str(T.Place, p.meta.recId, F.PlaceName).toLowerCase() === part.toLowerCase())?.meta.recId : undefined;
      if (hit !== undefined) { parent = hit; target = this.m.guidOf(T.Place, hit); continue; }
      known = false;
      const t: Target = this.create('place', target ? { parent: target } : undefined);
      this.text(t, F.PlaceName, part);
      target = t;
    }
    return target ?? this.create('place');
  }
}
