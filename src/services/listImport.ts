import type { EventPatch } from '../server/events/service';
import type { EmailImport } from '../server/events/email/types';
import type { LoggedEvent } from '../server/events/types';
import { toSeenInput } from '../server/events/seen';
import { splitCity } from '../server/events/regions';
import { normalizeName } from '../server/lineup/normalizeName';
import type { NameIndex } from '../server/entities/link';
import { isoDate, monthIndex } from '../server/lineup/months';
import { mapOldNote } from '../shared/formatNotes';

// A list of past events you kept elsewhere (a Notion export, a spreadsheet,
// this app's own CSV export) read into rows you review in the Table view.
// Everything here is your own record, so the fields it fills count as typed
// by you. It only rearranges what the file says: a date it cannot read stays
// unread, and nothing missing is filled in. See ARCHITECTURE.md ("Importing a
// list").

export type ListField =
  | 'name'
  | 'startDate'
  | 'endDate'
  | 'year'
  | 'venue'
  | 'city'
  | 'region'
  | 'country'
  | 'seen'
  | 'companions'
  | 'rating'
  | 'ticketPrice'
  | 'format'
  | 'series'
  | 'weekend'
  | 'notes'
  | 'id';

// Header words each field answers to, compared lowercased.
const HEADERS: Record<ListField, string[]> = {
  name: ['event', 'name', 'title', 'show', 'event name'],
  startDate: ['date', 'dates', 'when', 'start date', 'start'],
  endDate: ['end date', 'end'],
  year: ['year'],
  venue: ['venue', 'location', 'place'],
  city: ['city', 'town'],
  region: ['state', 'region', 'province', 'state/province', 'state / province'],
  country: ['country'],
  seen: ['artist', 'artists', 'saw', 'seen', 'acts', 'acts seen', 'performers'],
  companions: ['attendee', 'attendees', 'went with', 'with', 'companions', 'people', 'friends'],
  rating: ['rating', 'stars', 'score'],
  ticketPrice: ['ticket price', 'price', 'cost', 'paid'],
  format: ['format'],
  series: ['series', 'festival series'],
  weekend: ['weekend'],
  notes: ['notes', 'note', 'comments'],
  // This app's own export: the event the row came from.
  id: ['id'],
};

export interface ListColumn {
  header: string;
  field: ListField | null; // null: not imported
}

export interface ListRow {
  id: string;
  lines: number[]; // file line numbers, header is line 1
  name: string;
  startDate?: string;
  endDate?: string;
  year?: number;
  yearFromName?: boolean; // no date in the row; the year is the one in its name
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
  seen: string[];
  companions: string[];
  rating?: number;
  ticketPrice?: number;
  format?: string;
  series?: string;
  weekend?: number;
  notes?: string;
  eventId?: string; // the ID column of this app's export
  unread: ListField[]; // cells with a value that couldn't be read
  problems: string[]; // things you should look at; none is fixed for you
}

export interface ReadList {
  columns: ListColumn[];
  present: ListField[]; // fields the file has a column for
  rows: ListRow[];
  combined: number; // rows folded into an earlier row of the same file
  error?: string;
}

// RFC 4180: quoted cells, doubled quotes, newlines inside quotes, CRLF.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// The app's one name rule (src/server/lineup/normalizeName.ts, safe in the browser).
export const norm = normalizeName;


// One full date: 2024-05-17, or May 17, 2024 / 17 May 2024. Nothing else:
// 05/06/2024 could be either month first or day first.
export function readDate(text: string): string | undefined {
  const s = text.trim().replace(/\s+/g, ' ');
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
  if (m) return isoDate(Number(m[3]), monthIndex(m[1]), Number(m[2]));
  m = /^(\d{1,2}) ([A-Za-z]+)\.? (\d{4})$/.exec(s);
  if (m) return isoDate(Number(m[3]), monthIndex(m[2]), Number(m[1]));
  return undefined;
}

// "May 17, 2024 → May 19, 2024" (Notion), "2024-05-17 – 2024-05-19", or one date.
export function readDates(text: string): { startDate?: string; endDate?: string; unread?: string } {
  const s = text.trim();
  if (!s) return {};
  const parts = s.split(/\s*[→–—]\s*|\s+(?:-|to)\s+/);
  if (parts.length > 2) return { unread: s };
  const start = readDate(parts[0]);
  const end = parts[1] !== undefined ? readDate(parts[1]) : undefined;
  if (!start || (parts[1] !== undefined && !end)) return { unread: s };
  return { startDate: start, endDate: end && end !== start ? end : undefined };
}

// "Las Vegas NV" is written "Las Vegas, NV" like the rest of the app.
function cityLabel(city: string): string {
  return city.replace(/^(.*\S)\s+([A-Z]{2})$/, (_, c: string, st: string) => (c.endsWith(',') ? `${c} ${st}` : `${c}, ${st}`));
}

// Notion joins a multi-select with commas; this app's export uses semicolons.
function splitList(cell: string): string[] {
  const sep = cell.includes(';') ? ';' : ',';
  return cell
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

function union(a: string[], b: string[]): string[] {
  const out = [...a];
  const keys = new Set(a.map(norm));
  for (const x of b) {
    if (keys.has(norm(x))) continue;
    keys.add(norm(x));
    out.push(x);
  }
  return out;
}

// A "?" between letters is usually a character the export could not write
// (KØD becomes K?D). It is shown, never guessed back.
const LOST = /[\p{L}\p{N}]\?|\?[\p{L}\p{N}]/u;

export function mapColumns(header: string[]): ListColumn[] {
  const used = new Set<ListField>();
  return header.map((h) => {
    const key = h.trim().toLowerCase();
    const field = (Object.keys(HEADERS) as ListField[]).find((f) => !used.has(f) && HEADERS[f].includes(key)) ?? null;
    if (field) used.add(field);
    return { header: h.trim(), field };
  });
}

export function readList(text: string): ReadList {
  return readTable(parseCsv(text));
}

// Rows of cells (a CSV, or a Google Sheet's tab) with a header row first.
export function readTable(cells: string[][]): ReadList {
  const table = cells.filter((r) => r.some((c) => c.trim()));
  if (table.length < 2) return { columns: [], present: [], rows: [], combined: 0, error: 'The file has no rows under its header.' };
  const columns = mapColumns(table[0]);
  const present = columns.flatMap((c) => (c.field ? [c.field] : []));
  if (!present.includes('name')) {
    return { columns, present, rows: [], combined: 0, error: 'No column for the event name (expected a header like "Event" or "Name").' };
  }
  const rows: ListRow[] = [];
  const byKey = new Map<string, ListRow>();
  let combined = 0;
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (f: ListField) => {
      const idx = columns.findIndex((c) => c.field === f);
      return idx >= 0 ? (cells[idx] ?? '').trim() : '';
    };
    const name = get('name').replace(/\s+/g, ' ');
    if (!name) return;
    const row: ListRow = { id: `line-${line}`, lines: [line], name, seen: [], companions: [], unread: [], problems: [] };
    const dates = readDates(get('startDate'));
    if (dates.unread) {
      row.problems.push(`Couldn't read the date "${dates.unread}".`);
      row.unread.push('startDate');
    }
    row.startDate = dates.startDate;
    row.endDate = dates.endDate;
    const end = get('endDate');
    if (end && !row.endDate) {
      const d = readDate(end);
      if (d) row.endDate = d !== row.startDate ? d : undefined;
      else {
        row.problems.push(`Couldn't read the end date "${end}".`);
        row.unread.push('endDate');
      }
    }
    if (row.endDate && (!row.startDate || row.endDate < row.startDate)) {
      row.problems.push('The end date is before the start date, so it was left out.');
      row.endDate = undefined;
    }
    const yearCell = get('year');
    if (row.startDate) row.year = Number(row.startDate.slice(0, 4));
    else if (/^(19|20)\d{2}$/.test(yearCell)) row.year = Number(yearCell);
    const named = /\b((?:19|20)\d{2})\b/.exec(name);
    if (row.year === undefined && named) {
      row.year = Number(named[1]);
      row.yearFromName = true;
    }
    if (named && row.startDate && Number(named[1]) !== row.year) {
      row.problems.push(`The name says ${named[1]} but the date is in ${row.year}.`);
    }
    if (!row.startDate) row.problems.push(row.year ? 'No date, only a year.' : 'No date or year.');
    row.venue = get('venue') || undefined;
    // "Las Vegas, NV" in the city column is split like the app splits it.
    const place = splitCity(
      {
        city: get('city') ? cityLabel(get('city')) : undefined,
        region: get('region') || undefined,
        country: get('country') || undefined,
      },
      false,
      false,
    );
    row.city = place.city;
    row.region = place.region;
    row.country = place.country;
    row.seen = union([], splitList(get('seen')));
    row.companions = union([], splitList(get('companions')));
    const weekend = get('weekend');
    if (weekend) {
      const w = Number(weekend.replace(/^(?:weekend|wknd|w)\s*/i, ''));
      if (Number.isInteger(w) && w >= 1 && w <= 9) row.weekend = w;
      else {
        row.problems.push(`Weekend "${weekend}" isn't a number from 1 to 9, so it was left out.`);
        row.unread.push('weekend');
      }
    }
    const rating = get('rating');
    if (rating) {
      const r = Number(rating);
      if (Number.isInteger(r) && r >= 1 && r <= 5) row.rating = r;
      else {
        row.problems.push(`Rating "${rating}" isn't 1 to 5, so it was left out.`);
        row.unread.push('rating');
      }
    }
    const price = get('ticketPrice').replace(/[$€£,\s]/g, '');
    if (price) {
      const p = Number(price);
      if (Number.isFinite(p) && p >= 0) row.ticketPrice = p;
      else {
        row.problems.push(`Price "${get('ticketPrice')}" isn't a number, so it was left out.`);
        row.unread.push('ticketPrice');
      }
    }
    row.format = get('format') || undefined;
    row.series = get('series') || undefined;
    row.notes = get('notes') || undefined;
    row.eventId = get('id') || undefined;
    const lost = [name, ...row.seen].filter((s) => LOST.test(s));
    if (lost.length) row.problems.push(`${lost.map((s) => `"${s}"`).join(', ')} may have lost a character in the export.`);

    // The same event twice in one file becomes one row. Rows from this app's
    // export are told apart by their ID.
    const key = row.eventId ? `id|${row.eventId}` : `${norm(name)}|${row.startDate ?? row.year ?? ''}`;
    const earlier = byKey.get(key);
    if (!earlier) {
      byKey.set(key, row);
      rows.push(row);
      return;
    }
    combined++;
    earlier.lines.push(line);
    for (const f of ['endDate', 'venue', 'city', 'region', 'country', 'rating', 'ticketPrice', 'format', 'series', 'weekend', 'notes'] as const) {
      if (earlier[f] === undefined && row[f] !== undefined) (earlier as any)[f] = row[f];
    }
    earlier.seen = union(earlier.seen, row.seen);
    earlier.companions = union(earlier.companions, row.companions);
    earlier.unread = [...new Set([...earlier.unread, ...row.unread])];
    earlier.problems = [...new Set([...earlier.problems, ...row.problems])];
  });
  return { columns, present, rows, combined };
}

// What a row can be folded into: a logged event, or a show still waiting in
// the email review.
export type Target = { kind: 'event'; event: LoggedEvent } | { kind: 'email'; row: EmailImport };

interface Facts {
  name?: string;
  startDate?: string;
  endDate?: string;
  year?: number;
}

const factsOf = (t: Target): Facts => (t.kind === 'event' ? t.event : t.row);
export const targetId = (t: Target) => (t.kind === 'event' ? `event:${t.event.id}` : `email:${t.row.id}`);

// The same rule as findLogged for email rows: same date, and the same name
// or one name containing the other ("Robyn" and "Robyn - The Sexistential
// Tour"). Without a date on either side: the same year and the same name.
function sameEvent(row: ListRow, f: Facts): boolean {
  if (!f.name) return false;
  const a = norm(row.name);
  const b = norm(f.name);
  if (row.startDate || f.startDate) {
    if (row.startDate !== f.startDate) return false;
    return a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
  }
  return a === b && row.year !== undefined && row.year === f.year;
}

// Different names on overlapping days: maybe the same show under another
// name ("EDC 2022" and "EDC Las Vegas 2022"). Only you can say.
function sameDays(row: ListRow, f: Facts): boolean {
  if (!row.startDate || !f.startDate) return false;
  const rowEnd = row.endDate ?? row.startDate;
  const end = f.endDate ?? f.startDate;
  return row.startDate <= end && f.startDate <= rowEnd;
}

export interface Matches {
  // The row came from this app's export (its ID column names the event).
  // It is folded into that event like any match: the app is the source of
  // truth, so the row only fills what the event lacks.
  exported?: boolean;
  exact?: Target;
  nearby: Target[];
}

export function findMatches(row: ListRow, events: LoggedEvent[], emails: EmailImport[]): Matches {
  const own = row.eventId ? events.find((e) => e.id === row.eventId) : undefined;
  if (own) return { exported: true, exact: { kind: 'event', event: own }, nearby: [] };
  // An email row already linked to an event is that event.
  const open = emails.filter((r) => (r.status === 'new' || r.status === 'skipped') && !r.eventId);
  const targets: Target[] = [
    ...events.map((event) => ({ kind: 'event' as const, event })),
    ...open.map((r) => ({ kind: 'email' as const, row: r })),
  ];
  const exact = targets.find((t) => sameEvent(row, factsOf(t)));
  const nearby = targets.filter((t) => t !== exact && sameDays(row, factsOf(t)));
  return { exact, nearby };
}

// What the row adds to an event that already has `base`: only empty fields,
// plus acts and people it does not list yet. Nothing already there changes.
// With `names` (the records' names and aliases), an act or person already on
// the event under another of its names is not added again.
export function fillPatch(
  row: ListRow,
  base: Partial<LoggedEvent>,
  leaveOut: Set<string> = new Set(),
  names: NameIndex = {},
): { patch: EventPatch; adds: string[] } {
  const patch: EventPatch = {};
  const adds: string[] = [];
  if (!base.startDate && row.startDate) {
    patch.startDate = row.startDate;
    adds.push('date');
    if (row.endDate && !base.endDate) patch.endDate = row.endDate;
  } else if (base.startDate && base.startDate === row.startDate && !base.endDate && row.endDate) {
    patch.endDate = row.endDate;
    adds.push('end date');
  }
  if (!base.startDate && !patch.startDate && base.year === undefined && row.year !== undefined) {
    patch.year = row.year;
    adds.push('year');
  }
  for (const f of ['venue', 'city', 'region', 'country'] as const) {
    // A state belongs to its city: taken only for the same city, or with it.
    if (f === 'region' && base.city && norm(base.city) !== norm(row.city ?? '')) continue;
    if (!(base as Partial<LoggedEvent>)[f] && row[f]) {
      patch[f] = row[f];
      adds.push(f === 'region' ? 'state' : f);
    }
  }
  // Who a name is: its record when one is known, else the name itself.
  const artist = (name: string) => names.artist?.[norm(name)] ?? `name:${norm(name)}`;
  const person = (name: string) => names.person?.[norm(name)] ?? `name:${norm(name)}`;
  const firstTime = (known: Set<string>, key: string) => !known.has(key) && Boolean(known.add(key));
  const seen = base.seen ?? [];
  const known = new Set(seen.map((s) => s.artistId ?? artist(s.name)));
  const newActs = row.seen.filter((a) => firstTime(known, artist(a)));
  if (newActs.length) {
    patch.seen = [...toSeenInput(seen), ...newActs.map((name) => ({ name, from: 'you' as const }))];
    adds.push(`${newActs.length} act${newActs.length === 1 ? '' : 's'} seen`);
  }
  const people = base.companions ?? [];
  const knownPeople = new Set(people.map((c, i) => base.refs?.companionIds[i] ?? person(c)));
  const newPeople = row.companions.filter((c) => !leaveOut.has(norm(c)) && firstTime(knownPeople, person(c)));
  if (newPeople.length) {
    patch.companions = [...people, ...newPeople];
    adds.push(newPeople.join(', '));
  }
  if (base.rating == null && row.rating !== undefined) {
    patch.rating = row.rating;
    adds.push('rating');
  }
  if (base.ticketPrice == null && row.ticketPrice !== undefined) {
    patch.ticketPrice = row.ticketPrice;
    adds.push('price');
  }
  if (!base.series && row.series) {
    patch.series = row.series;
    adds.push('series');
  }
  if (base.weekend == null && row.weekend !== undefined) {
    patch.weekend = row.weekend;
    adds.push('weekend');
  }
  if (!base.notes && row.notes) {
    patch.notes = row.notes;
    adds.push('notes');
  }
  return { patch, adds };
}

// The whole event, for a row that becomes a new one. Fields the file does
// not give are cleared, because saving goes through the capture route and
// its parse can read a place out of a name ("Zedd in the Park").
export function newEventPatch(row: ListRow, leaveOut: Set<string> = new Set()): EventPatch {
  return {
    name: row.name,
    startDate: row.startDate ?? null,
    endDate: row.endDate ?? null,
    year: row.startDate ? undefined : (row.year ?? null),
    venue: row.venue ?? null,
    city: row.city ?? null,
    region: row.region ?? null,
    country: row.country ?? null,
    seen: row.seen.map((name) => ({ name, from: 'you' as const })),
    companions: row.companions.filter((c) => !leaveOut.has(norm(c))),
    rating: row.rating ?? null,
    ticketPrice: row.ticketPrice ?? null,
    series: row.series ?? null,
    weekend: row.weekend ?? null,
    notes: row.notes ?? null,
  };
}

// Your choice for a row: a new event, folded into a target, or not imported.
export type Choice = { kind: 'new' } | { kind: 'skip' } | { kind: 'into'; target: Target };

export interface ImportApi {
  create(text: string): Promise<LoggedEvent>;
  update(id: string, patch: EventPatch): Promise<LoggedEvent>;
  addEmail(ids: string[]): Promise<{ events: LoggedEvent[]; imports: EmailImport[] }>;
  restoreEmail(ids: string[]): Promise<unknown>;
  // Sets the linked edition's shared Format and house rules (the event's Format route).
  setFormat?(id: string, choice: { format?: string; houseRules?: string[] }): Promise<unknown>;
}

// A Format column goes to the linked edition, never to the event: a listed Format fills an empty edition Format,
// Free, No phones and age limits are added to its house rules. Unlinked events and unknown words are left alone.
export function formatChoiceFor(row: ListRow, event: Partial<LoggedEvent>): { format?: string; houseRules?: string[] } | null {
  if (!row.format || !event.editionId) return null;
  const m = mapOldNote(row.format);
  const current = event.editionHouseRules ?? [];
  const added = m.houseRules.filter((r) => !current.includes(r));
  const format = !event.editionFormat && m.format ? m.format : undefined;
  if (!format && !added.length) return null;
  return { ...(format ? { format } : {}), ...(added.length ? { houseRules: [...new Set([...current, ...added])].sort() } : {}) };
}

export interface ImportResult {
  created: number;
  merged: number;
  unchanged: number;
  failed: Array<{ row: ListRow; error: string }>;
  // Rows whose Format could not be kept: Format lives on the linked edition, and these events have none yet.
  formatNotSaved: ListRow[];
}

// Writes the rows through the existing event routes, one at a time. A failed
// row is reported and the rest go on.
export async function runImport(
  items: Array<{ row: ListRow; choice: Choice }>,
  api: ImportApi,
  leaveOut: Set<string> = new Set(),
  names: NameIndex = {},
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, merged: 0, unchanged: 0, failed: [], formatNotSaved: [] };
  // The event as the next row sees it after a Format write: two rows folding into one event build on each other.
  const withFormat = (e: LoggedEvent, c: { format?: string; houseRules?: string[] }): LoggedEvent => ({
    ...e,
    ...(c.format ? { editionFormat: c.format } : {}),
    ...(c.houseRules ? { editionHouseRules: c.houseRules } : {}),
  });
  // Two rows can fold into one event: the second builds on the first.
  const latest = new Map<string, LoggedEvent>();
  const fromEmail = new Map<string, string>();
  for (const { row, choice } of items) {
    try {
      if (choice.kind === 'skip') continue;
      if (choice.kind === 'new') {
        const event = await api.create(row.name);
        const saved = await api.update(event.id, { ...newEventPatch(row, leaveOut), import: true } as EventPatch);
        const choice = saved ? formatChoiceFor(row, saved) : null;
        if (choice && api.setFormat) await api.setFormat(saved.id, choice);
        else if (row.format && !saved?.editionId) result.formatNotSaved.push(row);
        result.created++;
        continue;
      }
      let event: LoggedEvent | undefined;
      const t = choice.target;
      if (t.kind === 'event') event = latest.get(t.event.id) ?? t.event;
      else if (fromEmail.has(t.row.id)) event = latest.get(fromEmail.get(t.row.id)!);
      else {
        // The show waiting in the email review is added first, so the event
        // keeps the email's own fields and links; your list fills the rest.
        const email = t.row;
        if (email.status === 'skipped') await api.restoreEmail([email.id]);
        const added = await api.addEmail([email.id]);
        event = added.events[0];
        if (!event) throw new Error(`"${email.name}" could not be added from the email review.`);
        fromEmail.set(email.id, event.id);
        latest.set(event.id, event);
      }
      if (!event) throw new Error('The event to merge into is gone.');
      const { patch, adds } = fillPatch(row, event, leaveOut, names);
      const formatChoice = formatChoiceFor(row, event);
      if (formatChoice && api.setFormat) {
        await api.setFormat(event.id, formatChoice);
        event = withFormat(event, formatChoice);
        latest.set(event.id, event);
      } else if (row.format && !event.editionId) result.formatNotSaved.push(row);
      if (!adds.length) {
        if (t.kind === 'email' || formatChoice) result.merged++;
        else result.unchanged++;
        continue;
      }
      const updated = await api.update(event.id, patch);
      latest.set(event.id, formatChoice ? withFormat(updated, formatChoice) : updated);
      result.merged++;
    } catch (err) {
      result.failed.push({ row, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
