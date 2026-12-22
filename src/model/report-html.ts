import type { Roster } from './roster.ts';
import { F, T } from './fields.ts';
import type { Model } from './model.ts';

export const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const CSS = `body{font:11pt/1.5 Georgia,"Times New Roman",serif;color:#1d1c1a;margin:0;background:#fff}main{max-width:760px;margin:0 auto;padding:28px}h1{font-size:20pt;margin:0 0 4px}h2{font-size:14pt;margin:26px 0 8px;border-bottom:1px solid #bbb;break-after:avoid}h3{font-size:11.5pt;margin:14px 0 2px;break-after:avoid}p{margin:2px 0}.m{color:#666}article{break-inside:avoid-page;margin-bottom:8px}a{color:inherit;text-decoration:none;border-bottom:1px dotted #888}table{border-collapse:collapse;width:100%;font-size:9.5pt}th,td{border:1px solid #ccc;padding:3px 6px;text-align:left;vertical-align:top}thead{display:table-header-group}tr{break-inside:avoid}.photo{float:right;width:130px;margin:0 0 8px 14px}ol.notes{font-size:9pt}.sheet{break-after:page}.sheet:last-child{break-after:auto}
@page{size:A4;margin:16mm}@media print{main{max-width:none;padding:0}a{border:0}}`;
export const page = (title: string, body: string): string => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

export function rosterHtml(r: Roster): string {
  const notes = (n: readonly number[]) => (n.length ? `<sup>${n.map((x) => `<a href="#n${x}">${x}</a>`).join(', ')}</sup>` : '');
  const id = (n: string) => `p${n.replaceAll(/[^\w.а-яё-]/gi, '_')}`;
  const body = r.generations.map((g) => `<h2>${esc(g.title)}</h2>${g.entries.map((e) => `<article id="${esc(id(e.number))}"><h3>${esc([e.number, e.title].filter(Boolean).join(' '))}${notes(e.titleNotes)}</h3>${e.from ? `<p class="m">${r.direction === 'down' ? 'Родитель' : 'Ребёнок'}: <a href="#${esc(id(e.from.number))}">${esc([e.from.number, e.from.name].filter(Boolean).join(' '))}</a></p>` : ''}${e.repeatOf ? `<p class="m">Описание — под номером <a href="#${esc(id(e.repeatOf))}">${esc(e.repeatOf)}</a></p>` : ''}${e.paragraphs.map((p) => `<p>${esc(p.text)}${notes(p.notes)}</p>`).join('')}${r.direction === 'down' && e.children.length ? `<p>Дети: ${e.children.map((c) => `<a href="#${esc(id(c.number))}">${esc([c.number, c.name].filter(Boolean).join(' '))}</a>`).join('; ')}.</p>` : ''}</article>`).join('')}`).join('');
  const foot = r.footnotes.length ? `<h2>Источники</h2><ol class="notes">${r.footnotes.map((f) => `<li id="n${f.number}" value="${f.number}">${esc(f.text)}</li>`).join('')}</ol>` : '';
  return page(r.title, `<h1>${esc(r.title)}</h1>${body}${foot}`);
}
export function tableHtml(title: string, head: readonly string[], rows: readonly (readonly string[])[]): string {
  return page(title, `<h1>${esc(title)}</h1><p class="m">Записей: ${rows.length}</p><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
}
/** Semicolons and a BOM: Excel and Numbers with Russian settings open it as a table at once. */
export function tableCsv(head: readonly string[], rows: readonly (readonly string[])[]): string {
  // a leading = + - @ would run as a formula in a spreadsheet
  const cell = (s: string) => { const t = /^[=+\-@\t]/.test(s) ? `'${s}` : s; return /[";\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; };
  return `﻿${[head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}
export function personSheets(m: Model, people: readonly number[], photo: (p: number) => string | null): string {
  const row = (k: string, v: string) => (v ? `<p><span class="m">${esc(k)}:</span> ${esc(v)}</p>` : '');
  const sheets = people.map((p) => {
    const img = photo(p);
    const events = m.eventsOf(p).map((x) => { const pl = m.eventPlace(x.eventId); return `<tr><td>${esc(m.dateText(T.Event, x.eventId, F.EventDate))}</td><td>${esc(m.eventTypeName(m.events.get(x.eventId)!.type))}</td><td>${esc(pl === null ? '' : m.placeName(pl))}</td><td>${esc([m.participants(x.eventId).filter((q) => q.personId !== p).map((q) => `${m.roleName(q.roleId, m.persons.get(q.personId)?.sex ?? null).toLowerCase()} — ${m.fullName(q.personId)}`).join('; '), m.str(T.Event, x.eventId, F.EventComment)].filter(Boolean).join('. '))}</td></tr>`; }).join('');
    const names = (ids: readonly number[]) => ids.map((q) => [m.fullName(q), m.lifeYears(q)].filter(Boolean).join(' ')).join('; ');
    const cites = [...new Set([...m.citationsOf(T.Person, p), ...m.eventsOf(p).flatMap((x) => m.citationsOf(T.Event, x.eventId))].map((c) => [m.sourceTitle(c.sourceId), m.str(T.Citation, c.meta.recId, F.CitePosition)].filter(Boolean).join(', ')))];
    return `<section class="sheet">${img ? `<img class="photo" src="${esc(img)}" alt="">` : ''}<h1>${esc(m.fullName(p))}</h1><p class="m">${esc(m.lifeYears(p))}</p>${m.fieldsOf(T.Person).filter((f) => !([F.Surname, F.Name, F.Patronymic, F.BirthSurname] as number[]).includes(f.id)).map((f) => row(f.label, m.fieldText(T.Person, p, f))).join('')}<h2>Семья</h2>${row('Родители', names(m.parents(p)))}${row('Супруги', names(m.spouses(p).map((s) => s.person)))}${row('Дети', names(m.children(p)))}${row('Братья и сёстры', names(m.siblings(p).map((s) => s.person)))}${events ? `<h2>События</h2><table><thead><tr><th>Дата</th><th>Событие</th><th>Место</th><th>Подробности</th></tr></thead><tbody>${events}</tbody></table>` : ''}${cites.length ? `<h2>Источники</h2><ul>${cites.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</section>`;
  });
  return page('Личные листы', sheets.join(''));
}
