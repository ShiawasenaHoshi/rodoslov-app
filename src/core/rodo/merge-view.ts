import { basename } from 'node:path';
import type { MergeGroup, MergeRow, MergeSideInfo, MergeView } from '../../app/bridge.ts';
import { authorText, dayText, guidTitle, homeOf, isLongText, slotLabel, valueText } from '../../model/fact-text.ts';
import { T } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { bothTexts } from './merge.ts';
import type { Item, Plan, Reason } from './merge.ts';
import type { MergeSession } from './merge-files.ts';
import type { ChangeRow } from './sign.ts';

const WHY: Readonly<Record<Reason, string>> = {
  both: 'Исправлено в обоих файлах по-разному', unknown: 'Неизвестно, каким значение было раньше', deleted: 'В одном файле удалено, в другом исправлено',
  role: 'Эта роль только для одного человека', ai: 'Правка ИИ против решения человека', cycle: 'Вместе места окажутся внутри друг друга',
};

/** A comparison in the user's words, as plain data for the window. */
export function mergeView(s: MergeSession, plan: Plan, me?: string, now = new Date()): MergeView {
  const [a, b] = [s.sides.left.model, s.sides.right.model];
  const [onLeft, onRight]: [Model[], Model[]] = [[a, b], [b, a]];
  const back = new Map([...plan.map].map(([r, l]) => [l, r]));
  const dated = new Map([...s.sides.left.changes, ...plan.rightChanges].map((r) => [r.id, r.at]));
  const by = (r: ChangeRow | null, text: string): MergeSideInfo => {
    const before = r?.parent ? dated.get(r.parent) : undefined;
    return { text, by: r ? [authorText(r, me), dayText(r.at)].filter(Boolean).join(', ') : '', human: r?.kind === 'human', at: r?.at ?? null, odd: !!r && (Date.parse(r.at) > now.getTime() + 86400000 || (before !== undefined && r.at < before)) };
  };
  const more = new Map<string, number>();
  for (const g of plan.follows.keys()) {
    let root = g;
    for (let n = 0; plan.follows.has(root) && n < 100; n++) root = plan.follows.get(root)!;
    more.set(root, (more.get(root) ?? 0) + 1);
  }
  const groups = new Map<string, MergeGroup>();
  const place = (i: Item): string => {
    let guid = homeOf(onLeft, i.guid)?.guid ?? i.guid;
    if (i.kind === 'role') {
      // a father is a question about the child, not about the father
      const p = a.layer.participations.find((x) => x.meta.guid === i.left);
      const about = p && a.participants(p.eventId).find((x) => a.roles.get(x.roleId)?.isMain && x.meta.guid !== i.left);
      guid = about ? a.guidOf(T.Person, about.personId)! : p ? a.guidOf(T.Event, p.eventId)! : guid;
    }
    guid = plan.map.get(guid) ?? guid;
    const edited = (m: Model, g: string): string => dayText((m.meta(g)?.edited ?? '').replace(' ', 'T'));
    if (!groups.has(guid)) groups.set(guid, { guid, title: guidTitle(onLeft, guid), edited: { left: edited(a, guid), right: edited(b, back.get(guid) ?? guid) } });
    return guid;
  };
  const rows = plan.items.filter((i) => !i.quiet).map((i): MergeRow => {
    const record = (guid: string | null, models: Model[]): string => (guid === null ? '' : guidTitle(models, guid));
    let label = slotLabel(onLeft, i.slot);
    let [left, right] = [valueText(onLeft, i.slot, i.left), valueText(onRight, i.slot, i.right)];
    if (i.kind === 'role') {
      const p = a.layer.participations.find((x) => x.meta.guid === i.left);
      label = p ? `${a.roleName(p.roleId, a.persons.get(p.personId)?.sex ?? null)}, ${a.eventTitle(p.eventId).toLowerCase()}` : 'Роль';
      const who = (m: Model, g: string | null): string => { const x = m.layer.participations.find((q) => q.meta.guid === g); return x ? guidTitle([m], m.guidOf(T.Person, x.personId)!) : ''; };
      [left, right] = [who(a, i.left), who(b, i.right)];
    } else if (i.kind === 'add') { label = 'Новая запись'; [left, right] = ['Не добавлять', record(i.guid, onRight)]; } else if (i.kind === 'delete') {
      label = 'Удаление';
      [left, right] = i.left === null ? ['Удалить', `Оставить: ${record(i.guid, onRight)}`] : [`Оставить: ${record(i.guid, onLeft)}`, 'Удалить'];
    }
    return {
      id: i.id, group: place(i), label, kind: i.kind, conflict: i.conflict && WHY[i.conflict], side: i.side === 'both' ? null : i.side,
      base: i.kind === 'value' && i.base !== null ? valueText(onLeft, i.slot, i.base) : null, left: by(i.leftBy, left), right: by(i.rightBy, right),
      both: i.kind === 'value' && isLongText(onLeft, i.slot) && bothTexts(i.left, i.right) !== null, more: i.kind === 'add' || i.kind === 'delete' ? more.get(i.guid) ?? 0 : 0,
    };
  });
  return {
    left: basename(s.left), right: basename(s.right), base: s.base && basename(s.base), paired: plan.paired, leftOnly: plan.leftOnly, rows, groups: [...groups.values()],
    guesses: plan.guesses.map((g) => ({ left: g.left, right: g.right, leftText: guidTitle([a], g.left), rightText: guidTitle([b], g.right), why: g.why.join(', ') })),
  };
}
