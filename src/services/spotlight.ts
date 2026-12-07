import type { LoggedEvent } from '../server/events/types';
import { attendanceOf } from '../server/events/attendance';
import type { ArtistGenres } from '../server/events/genreTypes';
import { genreKey } from '../server/events/genreVocabulary';

// Pure browser-side maths for the Lately card's spotlight panel (docs/specs/spotlight-panel.md).
// Never reads the system clock: `today` (YYYY-MM-DD) is always passed in.

export const COMING_UP_LINE_LIMIT = 3;
export const COMING_UP_GENRE_LIMIT = 3;

const pad = (n: number): string => String(n).padStart(2, '0');

// Same rules as genreInsights.ts (not exported there): sort key and display date.
function eventSortDate(e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>): string | null {
  if (e.startDate) return e.startDate;
  if (e.year && e.month) return `${e.year}-${pad(e.month)}-01`;
  if (e.year) return `${e.year}-01-01`;
  return null;
}

function eventDisplayDate(e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>): string | null {
  if (e.startDate) return e.startDate;
  if (e.year && e.month) return `${e.year}-${pad(e.month)}`;
  if (e.year) return String(e.year);
  return null;
}

export interface ComingUpEventLine {
  eventId: string;
  eventName: string;
  date: string;
  venue?: string;
  acts: string[];
  genres: string[];
  moreGenres: number;
}

export type SpotlightCard = { kind: 'comingUp'; items: ComingUpEventLine[] };

export function comingUpEvents(
  events: LoggedEvent[],
  byArtist: Map<string, ArtistGenres>,
  today: string,
  limit = COMING_UP_LINE_LIMIT,
): ComingUpEventLine[] {
  const upcoming = events
    .filter((e) => attendanceOf(e, today) === 'upcoming')
    .sort((a, b) => (eventSortDate(a) ?? '9999-99-99').localeCompare(eventSortDate(b) ?? '9999-99-99') || a.name.localeCompare(b.name));

  const out: ComingUpEventLine[] = [];
  for (const e of upcoming) {
    if (out.length >= limit) break;
    const acts = e.seen.map((s) => s.name);
    const seenKeys = new Set<string>();
    const genreNames: string[] = [];
    for (const s of e.seen) {
      const g = byArtist.get(s.key);
      if (!g?.genres.length) continue;
      for (const x of g.genres) {
        const k = genreKey(x.style);
        if (!k || seenKeys.has(k)) continue;
        seenKeys.add(k);
        genreNames.push(x.style);
      }
    }
    out.push({
      eventId: e.id,
      eventName: e.name,
      date: eventDisplayDate(e) ?? '',
      venue: e.venue || undefined,
      acts,
      genres: genreNames.slice(0, COMING_UP_GENRE_LIMIT),
      moreGenres: Math.max(0, genreNames.length - COMING_UP_GENRE_LIMIT),
    });
  }
  return out;
}

export function spotlightCards(input: {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  today: string;
}): SpotlightCard[] {
  const cards: SpotlightCard[] = [];
  const comingUp = comingUpEvents(input.events, input.byArtist, input.today);
  if (comingUp.length > 0) cards.push({ kind: 'comingUp', items: comingUp });
  return cards;
}

export function startIndex(count: number, rand: () => number = Math.random): number {
  if (count <= 1) return 0;
  return Math.floor(rand() * count);
}
