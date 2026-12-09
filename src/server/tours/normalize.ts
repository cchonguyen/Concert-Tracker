// Tour CSV normalizers (docs/specs/tour-ingestion-v1.md). Pure functions, no I/O, no model calls.
// Nothing here guesses: an unknown value is returned as typed and flagged by the caller.
import { splitB2bSet } from '../lineup/actName';


export const STOP_TYPES = ['headline_stop', 'festival_slot', 'residency', 'support_slot'] as const;
export type StopType = (typeof STOP_TYPES)[number];

export const TOUR_STATUSES = ['scheduled', 'postponed', 'cancelled'] as const;
export type TourStatus = (typeof TOUR_STATUSES)[number];

// Full country names to ISO-3166-1 alpha-2. Extend here when a real tour needs another country.
const COUNTRY_NAMES: Record<string, string> = {
  'argentina': 'AR',
  'australia': 'AU',
  'austria': 'AT',
  'belgium': 'BE',
  'brazil': 'BR',
  'canada': 'CA',
  'chile': 'CL',
  'china': 'CN',
  'colombia': 'CO',
  'czech republic': 'CZ',
  'denmark': 'DK',
  'dominican republic': 'DO',
  'egypt': 'EG',
  'france': 'FR',
  'germany': 'DE',
  'greece': 'GR',
  'hong kong': 'HK',
  'india': 'IN',
  'indonesia': 'ID',
  'ireland': 'IE',
  'israel': 'IL',
  'italy': 'IT',
  'japan': 'JP',
  'mexico': 'MX',
  'netherlands': 'NL',
  'new zealand': 'NZ',
  'norway': 'NO',
  'peru': 'PE',
  'philippines': 'PH',
  'poland': 'PL',
  'portugal': 'PT',
  'puerto rico': 'PR',
  'romania': 'RO',
  'south africa': 'ZA',
  'south korea': 'KR',
  'korea': 'KR',
  'spain': 'ES',
  'sweden': 'SE',
  'switzerland': 'CH',
  'taiwan': 'TW',
  'thailand': 'TH',
  'turkey': 'TR',
  'uae': 'AE',
  'united arab emirates': 'AE',
  'uk': 'GB',
  'united kingdom': 'GB',
  'great britain': 'GB',
  'england': 'GB',
  'uruguay': 'UY',
  'usa': 'US',
  'united states': 'US',
  'united states of america': 'US',
  'us': 'US',
  'vietnam': 'VN',
};

export type CountryResult = { value: string; known: boolean };

// Returns the alpha-2 code for a known country name or code. Unknown values stay as typed, with known false.
export function normalizeCountry(raw: string): CountryResult {
  const text = raw.trim();
  if (!text) return { value: '', known: true };
  const key = text.toLowerCase().replace(/\s+/g, ' ');
  const mapped = COUNTRY_NAMES[key];
  if (mapped) return { value: mapped, known: true };
  if (/^[A-Z]{2}$/.test(text)) return { value: text, known: true };
  return { value: text, known: false };
}

// Set modifiers in parentheses come off the artist name and go to notes.
const SET_MODIFIERS = ['extended set', 'dj set', 'live', 'open to close', 'sunset set'];

export type ActName = { name: string; modifiers: string[] };

export function stripSetModifiers(raw: string): ActName {
  let name = raw.trim();
  const modifiers: string[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    const m = /\s*\(([^()]*)\)\s*$/.exec(name);
    if (m && SET_MODIFIERS.includes(m[1].trim().toLowerCase())) {
      modifiers.unshift(m[1].trim());
      name = name.slice(0, m.index).trim();
      changed = true;
    }
  }
  return { name, modifiers };
}

// A headliner or lineup cell: "|" separates sets, a B2B mark ("b2b", "b3b", "back to back", "vs") joins acts
// inside one set (D5), read by the same code as every other lineup (lineup/actName.ts).
// Returns one entry per set; each set is the list of acts in it.
export function splitSets(cell: string): string[][] {
  return cell
    .split('|')
    .map((set) => set.trim())
    .filter((set) => set !== '')
    .map((set) => splitB2bSet(set))
    .filter((acts) => acts.length > 0);
}

// Lineup cell for "other acts": pipe-separated sets, each split into its B2B acts like the headliner cell.
export function splitLineup(cell: string): string[][] {
  return splitSets(cell);
}

export type StatusResult = { value: TourStatus | null };

// Blank means scheduled. "completed" reads as scheduled. Anything else is not valid (null).
export function normalizeStatus(raw: string): StatusResult {
  const s = raw.trim().toLowerCase();
  if (s === '' || s === 'completed' || s === 'scheduled') return { value: 'scheduled' };
  if (s === 'postponed') return { value: 'postponed' };
  if (s === 'cancelled' || s === 'canceled') return { value: 'cancelled' };
  return { value: null };
}

// A single-event ticket or listing link. The same link on several nights of one event in one city is fine.
// The same link across different cities or venues is a recycled link (warned, never blocked).
const SINGLE_EVENT_URL = /^https?:\/\/(music\.apple\.com\/[^\s]*\/concerts\/ce\.|ra\.co\/events\/|(www\.)?ticketmaster\.com\/event\/|(www\.)?axs\.com\/events\/)/i;

export function isSingleEventUrl(url: string): boolean {
  return SINGLE_EVENT_URL.test(url.trim());
}

export type PlaceKey = { city: string; venue: string };

// Given rows with a source URL and a place, return each URL that points at more than one place.
export function findRecycledLinks<T extends { line: number; sourceUrl: string; place: PlaceKey }>(
  rows: T[],
): { url: string; lines: number[]; places: PlaceKey[] }[] {
  const byUrl = new Map<string, T[]>();
  for (const row of rows) {
    if (!isSingleEventUrl(row.sourceUrl)) continue;
    const list = byUrl.get(row.sourceUrl) ?? [];
    list.push(row);
    byUrl.set(row.sourceUrl, list);
  }
  const out: { url: string; lines: number[]; places: PlaceKey[] }[] = [];
  for (const [url, list] of byUrl) {
    const places = new Map<string, PlaceKey>();
    for (const row of list) {
      places.set(`${row.place.city.toLowerCase()}|${row.place.venue.toLowerCase()}`, row.place);
    }
    if (places.size > 1) {
      out.push({ url, lines: list.map((r) => r.line), places: [...places.values()] });
    }
  }
  return out;
}
