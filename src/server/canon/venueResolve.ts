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

// How complete a stored record is: a bare city, a state and a country each count one.
export const fullness = (v: Pick<CanonicalVenue, 'city' | 'region' | 'country'>) =>
  Number(!blank(v.region)) + Number(!blank(v.country)) + Number(!!v.city && !blank(v.city) && !v.city.includes(','));

const countriesAgree = (a?: string, b?: string) => blank(a) || blank(b) || canonicalCountry(a) === canonicalCountry(b);

// The stored venue to reuse for this input, or null to create one. A venue with the same city (after cleaning) and
// a country that agrees is reused. When either side has no city, a venue is reused only when the same-named venues
// do not name two different cities, so same-named venues in different cities never fold together.
export function pickVenue(input: VenueInput, candidates: CanonicalVenue[]): CanonicalVenue | null {
  if (!candidates.length) return null;
  const want = cleanVenuePlace(input);
  const cleaned = candidates.map((c) => ({ venue: c, place: cleanVenuePlace({ name: c.name, city: c.city, region: c.region, country: c.country }) }));
  if (want.city) {
    const same = cleaned.filter((c) => c.place.city && cityKey(c.place.city) === cityKey(want.city) && countriesAgree(c.place.country, want.country));
    if (same.length) {
      // The fullest stored record wins: a bare city with a state and a country over "City, ST" or blanks.
      same.sort((a, b) => fullness(b.venue) - fullness(a.venue));
      return same[0].venue;
    }
  }
  // Past this point either side lacks a city. With a city on the input, only city-less venues may take it. With no
  // city on the input, the venues holding the name must not name two different cities (merged-away copies left
  // beside a kept venue then never split it again). The fullest record whose country agrees is reused.
  const cities = new Set(cleaned.map((c) => c.place.city).filter((c): c is string => !!c).map(cityKey));
  if (want.city ? cities.size > 0 : cities.size > 1) return null;
  const agreeing = cleaned.filter((c) => countriesAgree(c.place.country, want.country));
  agreeing.sort((a, b) => fullness(b.venue) - fullness(a.venue));
  return agreeing[0]?.venue ?? null;
}

export async function resolveVenue(store: LineupStore, input: VenueInput): Promise<CanonicalVenue> {
  const name = input.name.trim();
  const existing = pickVenue(input, await store.listVenuesByAlias(normalizeName(name)));
  if (existing) return existing;
  return store.upsertVenue(cleanVenuePlace({ ...input, name }));
}

// One venue name is the other with words added ("Exposition Park" in "Exposition Park South Lawn"), ignoring a
// leading "the". Different places that share one word ("Park", "Hall") are not close.
export function venuesClose(a: string, b: string): boolean {
  const words = (v: string) => normalizeName(v).replace(/^the\s+/, '').split(' ').filter(Boolean);
  const wa = words(a);
  const wb = words(b);
  if (wa.length === 0 || wb.length === 0) return false;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (short.length === 1 && long.length > 1) return long[0] === short[0] && short[0].length >= 5;
  const set = new Set(long);
  return short.every((w) => set.has(w));
}
