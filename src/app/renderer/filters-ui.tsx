import { useMemo, useState } from 'react';
import { T } from '../../model/fields.ts';
import { applyFilter, BUILTIN_FILTERS, filterFields, OP_LABELS } from '../../model/filters.ts';
import type { FilterCondition, FilterOp, PersonFilter } from '../../model/filters.ts';
import { useOptions } from './cards.tsx';
import { useDoc } from './store.tsx';
import { Btn, Dialog, MenuButton, Picker, Row, Segmented, Select, Text } from './ui.tsx';

export function FilterButton() {
  const { doc, filter, setFilter, filtered, setting } = useDoc();
  const [edit, setEdit] = useState(false);
  const own = setting<PersonFilter[]>('filters', []);
  const item = (f: PersonFilter) => ({ label: f.name, checked: filter?.name === f.name, run: () => setFilter(filter?.name === f.name ? null : f) });
  return <>
    <MenuButton icon="filter" kind={filter ? 'primary' : ''} title="Фильтр людей" label={filter ? `${filter.name}: ${filtered!.size}` : 'Фильтр'} items={[
      ...(filter ? [{ label: 'Снять фильтр', icon: 'close', run: () => setFilter(null) }, { line: true, label: '' }] : []), ...BUILTIN_FILTERS.filter((f) => doc.rich || f.conditions[0]!.field !== 'ai').map(item), ...(own.length ? [{ line: true, label: '' }, ...own.map(item)] : []),
      { line: true, label: '' }, { label: filter ? 'Изменить условия…' : 'Свой фильтр…', icon: 'edit', run: () => setEdit(true) }]} />
    {edit && <FilterDialog start={filter} onClose={() => setEdit(false)} />}
  </>;
}
const NO_VALUE: readonly FilterOp[] = ['yes', 'no', 'empty', 'notEmpty'];
function FilterDialog({ start, onClose }: { start: PersonFilter | null; onClose: () => void }) {
  const { m, setFilter, setting, setSetting } = useDoc();
  const options = useOptions(m);
  const fields = useMemo(() => filterFields(m), [m]);
  const [f, setF] = useState<PersonFilter>(start ? { ...start, name: BUILTIN_FILTERS.some((b) => b.name === start.name) ? '' : start.name } : { name: '', all: true, conditions: [{ field: 'surname', op: 'contains', value: '' }] });
  const own = setting<PersonFilter[]>('filters', []);
  const put = (i: number, c: FilterCondition) => setF({ ...f, conditions: f.conditions.map((x, j) => (j === i ? c : x)) });
  const ready = { ...f, conditions: f.conditions.filter((c) => NO_VALUE.includes(c.op) || (c.value !== undefined && c.value !== '')) };
  const n = useMemo(() => applyFilter(m, ready).size, [m, f]); // eslint-disable-line
  const use = (save: boolean) => {
    const named = { ...ready, name: f.name.trim() || 'Свой фильтр' };
    if (save) setSetting('filters', [...own.filter((x) => x.name !== named.name), named]);
    setFilter(named);
    onClose();
  };
  return <Dialog title="Фильтр людей" wide onClose={onClose} onSubmit={() => use(false)} footer={<><span className="muted">Подходит людей: {n}</span><span className="grow" />{own.some((x) => x.name === f.name) && <Btn onClick={() => { setSetting('filters', own.filter((x) => x.name !== f.name)); setFilter(null); onClose(); }}>Удалить фильтр</Btn>}<Btn disabled={!f.name.trim()} title="Впишите название, чтобы сохранить" onClick={() => use(true)}>Сохранить и применить</Btn><Btn type="submit" kind="primary">Применить</Btn></>}>
    <Row label="Название"><Text value={f.name} onChange={(name) => setF({ ...f, name })} placeholder="нужно, только чтобы сохранить фильтр" /></Row>
    <Row label="Условия"><Segmented label="Условия" value={f.all ? 'all' : 'any'} options={[['all', 'Все сразу'], ['any', 'Хотя бы одно']]} onChange={(v) => setF({ ...f, all: v === 'all' })} /></Row>
    {f.conditions.map((c, i) => { const d = fields.find((x) => x.id === c.field) ?? fields[0]!; const val = String(c.value ?? ''); return <div className="part" key={i}>
      <Select label="Поле" value={d.id} options={fields.map((x) => [x.id, x.label] as const)} onChange={(id) => { const nd = fields.find((x) => x.id === id)!; put(i, { field: id, op: nd.ops[0]!, ...(nd.value === 'sex' ? { value: 1 } : {}) }); }} />
      <Select label="Сравнение" value={c.op} options={d.ops.map((o) => [o, OP_LABELS[o]] as const)} onChange={(op) => put(i, { ...c, op })} />
      {NO_VALUE.includes(c.op) ? <span className="grow" /> : d.value === 'sex' ? <Select label="Пол" value={Number(c.value ?? 1)} options={[[1, 'Мужской'], [2, 'Женский']]} onChange={(value) => put(i, { ...c, value })} />
        : d.value === 'person' || d.value === 'place' || d.value === 'clan' ? (() => { const t = d.value === 'person' ? T.Person : d.value === 'place' ? T.Place : T.Clan; const id = val ? m.meta(val)?.recId : undefined; return <Picker label="Значение" value={id === undefined ? null : { id }} options={options(t)} onChange={(p) => put(i, p && 'id' in p ? { ...c, value: m.guidOf(t, p.id)! } : { field: c.field, op: c.op })} />; })()
          : <input className="grow" aria-label="Значение" type={d.value === 'number' ? 'number' : d.value === 'date' ? 'date' : 'text'} value={val} onChange={(e) => put(i, { ...c, value: d.value === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value })} />}
      <Btn icon="close" kind="ghost" title="Убрать условие" onClick={() => setF({ ...f, conditions: f.conditions.filter((_, j) => j !== i) })} /></div>; })}
    <Btn icon="plus" kind="ghost" onClick={() => setF({ ...f, conditions: [...f.conditions, { field: 'surname', op: 'contains', value: '' }] })}>Условие</Btn>
  </Dialog>;
}
