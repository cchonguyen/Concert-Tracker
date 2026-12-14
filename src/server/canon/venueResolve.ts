// One shared venue per place (plan 73.1, .spec/plans/data-hygiene.md). Venue ids are built from the name, city and
// country as written, so "Los Angeles, CA", "Los Angeles" + "US" and "Los Angeles" + "United States" used to make three
// rows for one venue. Before a venue is created, the venues already holding the same name are read and one whose
// place agrees is reused. A new venue is stored with its city split from its state and one country form. Ids of
// existing venues never change, so nothing that points at them moves.
import type { CanonicalVenue } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import { canonicalCountry, normalizeCountryDisplay, regionCode, splitCity } from '../events/regions';

export interface VenueInput {
  name: string;
  city?: string;
  region?: string;
  country?: string;
}

const blank = (s?: string | null) => !s || !s.trim();
const cityKey = (s?: string) => normalizeName(s ?? '');

// The place as one form: "City, ST" split into city and state, the state as its postal code where it has one, the
// country as its display name ("US" and "USA" become "United States").
export function cleanVenuePlace(v: VenueInput): VenueInput {
  const split = splitCity({ city: v.city?.trim() || undefined, region: v.region?.trim() || undefined, country: v.country?.trim() || undefined });
  const region = split.region ? (regionCode(split.region) ?? split.region) : undefined;
  const country = normalizeCountryDisplay(split.country);
  const out: VenueInput = { name: v.name.trim() };
  if (split.city) out.city = split.city;
  if (region) out.region = region;
  if (country) out.country = country;
  return out;
}

const countriesAgree = (a?: string, b?: string) => blank(a) || blank(b) || canonicalCountry(a) === canonicalCountry(b);

// The stored venue to reuse for this input, or null to create one. A venue with the same city (after cleaning) and
// a country that agrees is reused. When either side has no city, a venue is reused only if it is the only one with
// that name, so two same-named venues in different cities never fold together.
export function pickVenue(input: VenueInput, candidates: CanonicalVenue[]): CanonicalVenue | null {
  if (!candidates.length) return null;
  const want = cleanVenuePlace(input);
  const cleaned = candidates.map((c) => ({ venue: c, place: cleanVenuePlace({ name: c.name, city: c.city, region: c.region, country: c.country }) }));
  if (want.city) {
    const same = cleaned.filter((c) => c.place.city && cityKey(c.place.city) === cityKey(want.city) && countriesAgree(c.place.country, want.country));
    if (same.length) {
      // The fullest stored record wins: a bare city with a state and a country over "City, ST" or blanks.
      const fullness = (v: CanonicalVenue) => Number(!blank(v.region)) + Number(!blank(v.country)) + Number(!!v.city && !v.city.includes(','));
      same.sort((a, b) => fullness(b.venue) - fullness(a.venue));
      return same[0].venue;
    }
  }
  if (candidates.length !== 1) return null;
  const only = cleaned[0];
  if (!want.city || !only.place.city) return countriesAgree(only.place.country, want.country) ? only.venue : null;
  return null;
}

export async function resolveVenue(store: LineupStore, input: VenueInput): Promise<CanonicalVenue> {
  const name = input.name.trim();
  const existing = pickVenue(input, await store.listVenuesByAlias(normalizeName(name)));
  if (existing) return existing;
  return store.upsertVenue(cleanVenuePlace({ ...input, name }));
}
