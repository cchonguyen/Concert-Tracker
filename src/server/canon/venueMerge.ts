// Duplicate shared venues and their merge (plan 73.2-73.3, .spec/plans/data-hygiene.md). Owner only.
// A group is venues whose names match once a leading "The" and spacing are ignored, and whose places agree: one city
// (after "City, ST" is split) or none, and countries that agree. The kept venue is the fullest record, then the one
// with the most editions. Merging moves each edition at a dropped venue to the kept one through writeEdition (logged,
// undoable), fills that edition's empty city, state and country from the kept venue, and gives the kept venue the
// dropped venue's name as a spelling. Dropped venue rows stay (an undo points editions back at them); with their
// editions gone they no longer show as duplicates, and resolveVenue reuses the fullest record.
import type { CanonicalVenue, Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import { currentBudget } from '../lineup/budget';
import { canonicalCountry } from '../events/regions';
import { writeEdition } from './editions';
import { cleanVenuePlace, fullness } from './venueResolve';
import { WRITE_COST } from './venueFill';

export const VENUE_MERGE_ACTOR = 'system:venue-merge';
const SCAN_LIMIT = 5000;

export interface VenueRef {
  id: string;
  name: string;
  city?: string;
  region?: string;
  country?: string;
  editions: number;
}

export interface VenueGroup {
  keep: VenueRef;
  drop: VenueRef[];
}

export interface VenueMergeResult {
  moved: Array<{ editionId: string; changeId: string | null }>;
  aliases: number;
  // Editions still at a dropped venue because the request budget ran out; ask again to finish.
  left: number;
}

const nameKey = (name: string) => normalizeName(name).replace(/^the /, '');
const cityKey = (c?: string) => normalizeName(c ?? '');

const refOf = (v: CanonicalVenue, editions: number): VenueRef => ({
  id: v.id,
  name: v.name,
  ...(v.city ? { city: v.city } : {}),
  ...(v.region ? { region: v.region } : {}),
  ...(v.country ? { country: v.country } : {}),
  editions,
});

// Groups of duplicate venues among those that hold at least one edition. Venues with no edition are left out, so a
// merged-away row never shows again.
export function findVenueGroups(venues: CanonicalVenue[], headers: Pick<EditionHeader, 'venueId'>[]): VenueGroup[] {
  const counts = new Map<string, number>();
  for (const h of headers) if (h.venueId) counts.set(h.venueId, (counts.get(h.venueId) ?? 0) + 1);
  const byName = new Map<string, CanonicalVenue[]>();
  for (const v of venues) {
    if (!counts.get(v.id)) continue;
    const k = nameKey(v.name);
    if (!k) continue;
    byName.set(k, [...(byName.get(k) ?? []), v]);
  }
  const groups: VenueGroup[] = [];
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const places = same.map((v) => ({ v, p: cleanVenuePlace({ name: v.name, city: v.city, region: v.region, country: v.country }) }));
    const cities = new Set(places.map((x) => x.p.city).filter((c): c is string => !!c).map(cityKey));
    const countries = new Set(places.map((x) => x.p.country).filter((c): c is string => !!c).map((c) => canonicalCountry(c)));
    // Two cities or two countries under one name are different venues, or need a person to say otherwise.
    if (cities.size > 1 || countries.size > 1) continue;
    const ranked = [...same].sort((a, b) => fullness(b) - fullness(a) || (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.id.localeCompare(b.id));
    groups.push({ keep: refOf(ranked[0], counts.get(ranked[0].id) ?? 0), drop: ranked.slice(1).map((v) => refOf(v, counts.get(v.id) ?? 0)) });
  }
  return groups.sort((a, b) => a.keep.name.localeCompare(b.keep.name));
}

export async function planVenueMerges(store: LineupStore): Promise<VenueGroup[]> {
  const [venues, headers] = await Promise.all([store.listCanonicalVenues(), store.listEditionHeaders({ limit: SCAN_LIMIT })]);
  return findVenueGroups(venues, headers);
}

function defaultBudgetLeft(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - b.used : Number.POSITIVE_INFINITY;
}

const blank = (s?: string | null) => !s || !s.trim();

// Moves every edition at the dropped venues to the kept venue. Any venues may be named (the owner can merge
// spellings the grouping does not catch, such as "Gorge Amph" into "The Gorge Amphitheatre").
export async function applyVenueMerge(
  store: LineupStore,
  input: { keepId: string; dropIds: string[]; actor?: string; budgetLeft?: () => number },
): Promise<VenueMergeResult> {
  const budgetLeft = input.budgetLeft ?? defaultBudgetLeft;
  const actor = input.actor ?? VENUE_MERGE_ACTOR;
  const dropIds = [...new Set(input.dropIds)].filter((id) => id && id !== input.keepId);
  if (!dropIds.length) throw new VenueMergeError('Pick at least one other venue to merge.');
  const venues = await store.listCanonicalVenues();
  const keep = venues.find((v) => v.id === input.keepId);
  if (!keep) throw new VenueMergeError('The venue to keep was not found.');
  const drops = dropIds.map((id) => venues.find((v) => v.id === id));
  if (drops.some((d) => !d)) throw new VenueMergeError('A venue to merge was not found.');
  const result: VenueMergeResult = { moved: [], aliases: 0, left: 0 };

  for (const d of drops as CanonicalVenue[]) {
    const alias = normalizeName(d.name);
    if (alias && alias !== normalizeName(keep.name)) {
      await store.addVenueAlias(keep.id, alias);
      result.aliases++;
    }
  }

  const place = cleanVenuePlace({ name: keep.name, city: keep.city, region: keep.region, country: keep.country });
  const dropSet = new Set(dropIds);
  const headers = (await store.listEditionHeaders({ limit: SCAN_LIMIT })).filter((h) => h.venueId && dropSet.has(h.venueId));
  for (const h of headers) {
    if (budgetLeft() < WRITE_COST) {
      result.left++;
      continue;
    }
    const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
    const raw = headerOnly ? await store.getEditionHeader!(h.id) : await store.getEdition(h.id);
    const edition: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
    if (!edition || !edition.venueId || !dropSet.has(edition.venueId)) continue;
    const next: Edition = { ...edition, venueId: keep.id, updatedAt: new Date().toISOString() };
    // Only empty place fields are filled; the edition's own city, state and country are never changed.
    if (blank(edition.city) && place.city) next.city = place.city;
    if (blank(edition.region) && place.region) next.region = place.region;
    if (blank(edition.country) && place.country) next.country = place.country;
    const from = drops.find((d) => d!.id === edition.venueId)!;
    const w = await writeEdition(store, {
      edition: next,
      before: edition,
      ...(headerOnly ? { headerOnly: true } : {}),
      actor,
      reason: `Venue merge: "${from.name}" (${from.id}) into "${keep.name}" (${keep.id})`,
    });
    result.moved.push({ editionId: edition.id, changeId: w.change?.id ?? null });
  }
  return result;
}

export class VenueMergeError extends Error {
  status = 400;
}
