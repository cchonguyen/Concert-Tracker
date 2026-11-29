// Venue names offered while typing (docs/specs/venue-autocomplete.md). Matches shared venue records only: every word
// typed must start a word of the venue's name, after normalizing. No similarity scoring, no model call. Names are
// returned once each, sorted by name.
import type { CanonicalVenue } from '../lineup/types';
import { normalizeName } from '../lineup/text';

const words = (s: string) => normalizeName(s).split(' ').filter(Boolean);

export function suggestVenueNames(venues: readonly Pick<CanonicalVenue, 'name'>[], query: string, limit = 500): string[] {
  const typed = words(query);
  const seen = new Set<string>();
  const names: string[] = [];
  for (const v of [...venues].sort((a, b) => a.name.localeCompare(b.name))) {
    const name = v.name.trim();
    const key = normalizeName(name);
    if (!name || seen.has(key)) continue;
    const nameWords = words(name);
    if (!typed.every((t) => nameWords.some((w) => w.startsWith(t)))) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= limit) break;
  }
  return names;
}
