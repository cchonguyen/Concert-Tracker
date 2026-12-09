// Tour CSV parser (docs/specs/tour-ingestion-v1.md, "File format"). Pure: no I/O, no model calls.
// Columns are read by header name, so a 13, 14 or 15 column file all parse. Nothing is ever parsed out of notes,
// and nothing is inferred: a bad or missing value is a row error, not a guess.

import { parseCsv } from '../../services/listImport.ts';
import { normalizeName } from '../lineup/normalizeName';
import {
  STOP_TYPES,
  findRecycledLinks,
  normalizeCountry,
  normalizeStatus,
  splitLineup,
  splitSets,
  stripSetModifiers,
  type StopType,
  type TourStatus,
} from './normalize.ts';

export const CANONICAL_HEADER = [
  'tour_name',
  'leg_name',
  'headliner',
  'date',
  'end_date',
  'event_name',
  'venue',
  'city',
  'region',
  'country',
  'stop_type',
  'lineup',
  'status',
  'source_url',
  'notes',
] as const;

// Always present. end_date and event_name are optional, as the benchmark files show.
const BASE_COLUMNS = [
  'tour_name',
  'leg_name',
  'headliner',
  'date',
  'venue',
  'city',
  'region',
  'country',
  'stop_type',
  'lineup',
  'status',
  'source_url',
  'notes',
] as const;
const OPTIONAL_COLUMNS = ['end_date', 'event_name'] as const;

// Festival upload only (docs/specs/festivals-import.md, "What a row means"). Only tour_name and date must be
// present as columns; every other column may be left out of the file, and a blank cell stays blank.
const FESTIVAL_REQUIRED_COLUMNS = ['tour_name', 'date'] as const;
const FESTIVAL_EXTRA_COLUMNS = ['brand', 'organizer'] as const;

// Stop types that must name a venue. A festival slot may leave it blank (its event name is the place).
const VENUE_REQUIRED: StopType[] = ['headline_stop', 'residency', 'support_slot'];

export type TourRow = {
  line: number;
  tourName: string;
  legName: string;
  headlinerSets: string[][];
  date: string;
  endDate: string | null;
  eventName: string | null;
  venue: string;
  city: string;
  region: string;
  country: string;
  countryKnown: boolean;
  stopType: StopType;
  lineupActs: string[];
  // The lineup cell's sets (B2B acts together). Absent on rows built before B2B splitting: each act is its own set.
  lineupSets?: string[][];
  status: TourStatus;
  sourceUrl: string;
  notes: string;
  setModifiers: string[];
  needsLocationReview: boolean;
  // Festival upload only: "Weekend 2" in leg_name. Nothing else in leg_name is read.
  weekend?: number;
  // Festival upload only: trimmed text, or null when blank.
  brand?: string | null;
  organizer?: string | null;
};

// A tour upload (one row per night) or a festival upload (one row per edition or weekend,
// docs/specs/festival-import-v1.md). Same columns; a festival file may say festival_name and may leave out stop_type.
export type ImportKind = 'tour' | 'festival';

export type TourRowError = { line: number; reason: string };

export type TourWarning =
  | { kind: 'recycled_link'; url: string; lines: number[] }
  | { kind: 'missing_city'; line: number }
  | { kind: 'unknown_country'; line: number; value: string };

export type ParsedTour = {
  columns: { hasEndDate: boolean; hasEventName: boolean };
  rows: TourRow[];
  errors: TourRowError[];
  warnings: TourWarning[];
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// A real calendar date in YYYY-MM-DD, or null. Dates are never inferred from other formats.
export function readIsoDate(text: string): string | null {
  const m = ISO_DATE.exec(text);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return text;
}

// A row's tour name fits the picked series when, ignoring case, accents and punctuation, one holds the other.
export function tourNameFits(typed: string, picked: string): boolean {
  const a = normalizeName(typed);
  const b = normalizeName(picked);
  if (a === '' || b === '') return a === b;
  return a === b || ` ${b} `.includes(` ${a} `) || ` ${a} `.includes(` ${b} `);
}

export function parseTourCsv(text: string, expectedTourName?: string, kind: ImportKind = 'tour'): ParsedTour {
  const table = parseCsv(text).filter((cells) => cells.some((c) => c.trim() !== ''));
  if (table.length === 0) throw new Error('The file is empty.');

  const festival = kind === 'festival';
  const header = table[0]
    .map((h) => h.trim().toLowerCase())
    .map((h) => (festival && h === 'festival_name' ? 'tour_name' : h));
  // A tour file may leave tour_name out: the series picked for the upload names the tour.
  const required: readonly string[] = festival ? FESTIVAL_REQUIRED_COLUMNS : BASE_COLUMNS.filter((c) => c !== 'tour_name');
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length > 0) throw new Error(`Missing columns: ${missing.join(', ')}.`);
  const known: readonly string[] = [
    ...BASE_COLUMNS,
    ...OPTIONAL_COLUMNS,
    ...(festival ? FESTIVAL_EXTRA_COLUMNS : []),
  ];
  const unknown = header.filter((h) => !known.includes(h));
  if (unknown.length > 0) throw new Error(`Unknown columns: ${unknown.join(', ')}.`);
  const dupes = header.filter((h, i) => header.indexOf(h) !== i);
  if (dupes.length > 0) throw new Error(`Repeated columns: ${[...new Set(dupes)].join(', ')}.`);

  const columns = {
    hasEndDate: header.includes('end_date'),
    hasEventName: header.includes('event_name'),
  };

  const rows: TourRow[] = [];
  const errors: TourRowError[] = [];

  for (let i = 1; i < table.length; i++) {
    const line = i + 1;
    const cells = table[i];
    const get = (name: string): string => {
      const at = header.indexOf(name);
      return at >= 0 ? (cells[at] ?? '').trim() : '';
    };
    const fail = (reason: string) => errors.push({ line, reason });

    const typedTourName = get('tour_name');
    // The series picked for the upload names the tour. A blank tour_name, a different spelling or case, or a
    // shorter or longer form of the same name ("2026 World Tour" for "Max Styler 2026 World Tour") all fit it.
    const tourName = expectedTourName !== undefined && !festival && typedTourName === '' ? expectedTourName : typedTourName;
    if (expectedTourName !== undefined && !tourNameFits(tourName, expectedTourName)) {
      fail(`${festival ? 'festival_name' : 'tour_name'} "${tourName}" does not match the series picked for this upload.`);
      continue;
    }

    // A festival row is one edition, so stop_type is ignored there.
    const stopRaw = festival ? 'festival_slot' : get('stop_type');
    if (!(STOP_TYPES as readonly string[]).includes(stopRaw)) {
      fail(`stop_type "${stopRaw}" is not one of ${STOP_TYPES.join(', ')}.`);
      continue;
    }
    const stopType = stopRaw as StopType;

    const date = readIsoDate(get('date'));
    if (!date) {
      fail('date must be a real date in YYYY-MM-DD form.');
      continue;
    }

    let endDate: string | null = null;
    const endRaw = get('end_date');
    if (endRaw !== '') {
      endDate = readIsoDate(endRaw);
      if (!endDate || endDate < date) {
        fail('end_date must be a real date in YYYY-MM-DD form, on or after date.');
        continue;
      }
    }

    // Festival rows: with no event_name column, venue is the event name and the venue stays empty.
    let eventName: string | null = null;
    let venue = get('venue');
    if (columns.hasEventName) {
      eventName = get('event_name') || null;
    } else if (stopType === 'festival_slot' && !festival) {
      eventName = venue || null;
      venue = '';
    }

    if (VENUE_REQUIRED.includes(stopType) && venue === '') {
      fail(`venue is required for ${stopType}.`);
      continue;
    }

    const statusResult = normalizeStatus(get('status'));
    if (!statusResult.value) {
      fail('status must be scheduled, postponed or cancelled (blank means scheduled).');
      continue;
    }

    const sourceUrl = get('source_url');
    if (sourceUrl !== '' && sourceUrl.toLowerCase() !== 'poster' && !/^https?:\/\/\S+$/i.test(sourceUrl)) {
      fail('source_url must be a web address or the word poster.');
      continue;
    }

    const headlinerCell = get('headliner');
    const headlinerSets: string[][] = [];
    const setModifiers: string[] = [];
    for (const set of splitSets(headlinerCell)) {
      const acts = set.map((act) => {
        const parsed = stripSetModifiers(act);
        setModifiers.push(...parsed.modifiers.map((m) => `${parsed.name} (${m})`));
        return parsed.name;
      });
      headlinerSets.push(acts.filter((a) => a !== ''));
    }
    const headlinerFlat = headlinerSets.flat();
    // A festival row may have no headliner. The edition is then saved with no acts, never guessed.
    if (headlinerFlat.length === 0 && !festival) {
      fail('headliner is required.');
      continue;
    }

    // Each lineup set is split into its B2B acts, so every artist is checked and linked on its own.
    const lineupSets = splitLineup(get('lineup'))
      .map((set) =>
        set
          .map((act) => {
            const parsed = stripSetModifiers(act);
            setModifiers.push(...parsed.modifiers.map((m) => `${parsed.name} (${m})`));
            return parsed.name;
          })
          .filter((a) => a !== ''),
      )
      .filter((set) => set.length > 0);
    const lineupActs = lineupSets.flat();

    const country = normalizeCountry(get('country'));
    const city = get('city');
    // Festival uploads never keep the notes column on the row (preview only). Tour mode is unchanged.
    const notesParts = [festival ? '' : get('notes'), ...setModifiers].filter((p) => p !== '');

    rows.push({
      line,
      tourName,
      legName: get('leg_name'),
      headlinerSets,
      date,
      endDate,
      eventName,
      venue,
      city,
      region: get('region'),
      country: country.value,
      countryKnown: country.known,
      stopType,
      lineupActs,
      lineupSets,
      status: statusResult.value,
      sourceUrl,
      notes: notesParts.join('; '),
      setModifiers,
      needsLocationReview: city === '',
      ...(festival && /^weekend\s*\d+$/i.test(get('leg_name')) ? { weekend: Number(/\d+/.exec(get('leg_name'))![0]) } : {}),
      ...(festival ? { brand: get('brand') || null, organizer: get('organizer') || null } : {}),
    });
  }

  const warnings: TourWarning[] = [];
  for (const row of rows) {
    if (row.needsLocationReview) warnings.push({ kind: 'missing_city', line: row.line });
    if (!row.countryKnown && row.country !== '') {
      warnings.push({ kind: 'unknown_country', line: row.line, value: row.country });
    }
  }
  // Recycled link: one single-event link on rows in different cities or venues. Shown, never blocked.
  for (const r of findRecycledLinks(
    rows.map((row) => ({
      line: row.line,
      sourceUrl: row.sourceUrl,
      place: { city: row.city, venue: row.venue },
    })),
  )) {
    warnings.push({ kind: 'recycled_link', url: r.url, lines: r.lines });
  }

  return { columns, rows, errors, warnings };
}
