// A missing-night report (review kind tour_stop, docs/specs/tour-ingestion-v1.md, Feature 3) turned into an edition.
// Pure: the route writes the result through writeEdition. The report holds no member id, so none is copied here.
import type { Edition } from '../lineup/types';
import { seriesSlugFor } from '../lineup/text';

export interface MissingNightPayload {
  seriesSlug: string;
  date: string;
  venueText: string;
}

export type MissingNightMode = 'tour' | 'own';

export function isMissingNightPayload(v: unknown): v is MissingNightPayload {
  const p = v as Partial<MissingNightPayload> | null;
  return Boolean(p && typeof p.seriesSlug === 'string' && typeof p.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.date) && typeof p.venueText === 'string');
}

// A report with no night yet (made before corrections created the night): added to the tour, or as its own show. Always provisional: the owner verifies it later, like any new edition.
export function missingNightEdition(input: { payload: MissingNightPayload; mode: MissingNightMode; name: string; id: string; now: Date }): Edition {
  const { payload, mode, name, id, now } = input;
  const tour = mode === 'tour';
  const edition: Edition = {
    id,
    key: `${seriesSlugFor(name)}/${payload.date}`,
    year: Number(payload.date.slice(0, 4)),
    name,
    startDate: payload.date,
    status: 'provisional',
    updatedAt: now.toISOString(),
    performances: [],
    ...(payload.venueText.trim() ? { venue: payload.venueText.trim() } : {}),
    ...(tour ? { seriesSlug: payload.seriesSlug, seriesKind: 'tour' as const } : {}),
  };
  return edition;
}

// The night a member's correction already made. "tour" puts it into the reported tour; "own" keeps
// its series. Both take the owner's name. Venue, city and the other facts stay as the member's correction saved them.
export function missingNightUpdate(input: { edition: Edition; payload: MissingNightPayload; mode: MissingNightMode; name: string; now: Date }): Edition {
  const { edition, payload, mode, name, now } = input;
  return {
    ...edition,
    name,
    updatedAt: now.toISOString(),
    ...(mode === 'tour' ? { seriesSlug: payload.seriesSlug, seriesKind: 'tour' as const } : {}),
  };
}
