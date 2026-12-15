// One shared venue per place (plan 73.1, .spec/plans/data-hygiene.md). Venue ids are built from the name, city and
// country as written, so "Los Angeles, CA", "Los Angeles" + "US" and "Los Angeles" + "United States" used to make three
// rows for one venue. Before a venue is created, the venues already holding the same name are read and one whose
// place agrees is reused. A new venue is stored with its city split from its state and one country form. Ids of
// existing venues never change, so nothing that points at them moves.
import type { CanonicalVenue, Edition } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import { currentBudget } from '../lineup/budget';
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

// Venues that still hold editions win over ones that hold none: a merge leaves the dropped venue rows in place (an
// undo points editions back at them), and a show saved later must join the kept venue, not a merged-away copy.
export function onlyInUse(candidates: CanonicalVenue[], inUse: ReadonlySet<string>): CanonicalVenue[] {
  const held = candidates.filter((c) => inUse.has(c.id));
  return held.length ? held : candidates;
}

async function preferInUse(store: LineupStore, candidates: CanonicalVenue[]): Promise<CanonicalVenue[]> {
  if (candidates.length < 2 || !store.venueIdsInUse) return candidates;
  return onlyInUse(candidates, await store.venueIdsInUse(candidates.map((c) => c.id)));
}

// The stored venue for this input, or null when none matches. Never creates one.
export async function findVenue(store: LineupStore, input: VenueInput): Promise<CanonicalVenue | null> {
  const name = input.name.trim();
  if (!name) return null;
  return pickVenue(input, await preferInUse(store, await store.listVenuesByAlias(normalizeName(name))));
}

export async function resolveVenue(store: LineupStore, input: VenueInput): Promise<CanonicalVenue> {
  const name = input.name.trim();
  const existing = await findVenue(store, { ...input, name });
  if (existing) return existing;
  return store.upsertVenue(cleanVenuePlace({ ...input, name }));
}

// Calls a venue tie may spend: the alias lookup (2), the in-use check (1), a new venue and its spelling (2), and the
// same-show check (1). Below this much room the save goes ahead untied rather than risk the save itself.
export const VENUE_TIE_COST = 6;

// Whether a save should look up the venue record for this edition: it names a venue, and either it is new, it holds
// no venue record and its venue text changed, or its venue text changed while it still carries the old record.
// An edition whose venue text is unchanged keeps whatever record it has (or none), so an undo that clears a tie
// stays undone; the owner's "Tie shows to venues" button fills those.
export function needsVenueTie(edition: Edition, existing: Edition | null | undefined): boolean {
  if (!edition.venue?.trim()) return false;
  if (!existing) return !edition.venueId;
  const textChanged = normalizeName(edition.venue) !== normalizeName(existing.venue ?? '');
  if (!textChanged) return false;
  return !edition.venueId || edition.venueId === existing.venueId;
}

// The edition tied to its venue record: an existing venue that matches by name and place, or a new one when
// create is true. Returns the edition unchanged when nothing fits, when the tie would make it a second copy of
// another show (same date, venue and subject), or when the request budget is too low.
export async function tieVenue(store: LineupStore, edition: Edition, opts: { create: boolean }): Promise<Edition> {
  const name = edition.venue?.trim();
  if (!name) return edition;
  const budget = currentBudget();
  if (budget && budget.limit - budget.reserve - (budget.hold ?? 0) - budget.used < VENUE_TIE_COST) return edition;
  const input = { name, city: edition.city, region: edition.region, country: edition.country };
  const venue = opts.create ? await resolveVenue(store, input) : await findVenue(store, input);
  if (!venue || venue.id === edition.venueId) return edition;
  if (edition.startDate && edition.subjectKey && store.findEditionByOccurrence) {
    const clash = await store.findEditionByOccurrence(edition.startDate, venue.id, edition.subjectKey);
    if (clash && clash.id !== edition.id) return edition;
  }
  return { ...edition, venueId: venue.id };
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
