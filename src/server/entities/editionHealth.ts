// Data health for shared editions, owner only (.spec/plans/data-hygiene.md): editions that look like one night
// stored twice, and shows not tied to their venue record. Two editions are listed together when they start on the same day at the same venue (one venue
// record, or close spellings of one venue name). Nothing changes here; each group is offered to the edition merge.
import type { Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { cleanVenuePlace, onlyInUse, pickVenue, venuesClose } from '../canon/venueResolve';
import { writeEdition } from '../canon/editions';
import { WRITE_COST } from '../canon/venueFill';
import { currentBudget } from '../lineup/budget';
import { normalizeName } from '../lineup/text';

export interface EditionDuplicateGroup {
  date: string;
  editions: Array<{ id: string; name: string; venue?: string; status: string; hasLineup: boolean }>;
}

const sameVenue = (a: EditionHeader, b: EditionHeader): boolean => {
  if (a.venueId && b.venueId && a.venueId === b.venueId) return true;
  if (!a.venue || !b.venue) return false;
  return normalizeName(a.venue) === normalizeName(b.venue) || venuesClose(a.venue, b.venue);
};

export function findDuplicateEditions(headers: EditionHeader[]): EditionDuplicateGroup[] {
  const byDate = new Map<string, EditionHeader[]>();
  for (const e of headers) {
    // A cancelled edition (0084) is not a night, so it is never a duplicate.
    if (!e.startDate || e.status === 'draft' || e.cancelled) continue;
    byDate.set(e.startDate, [...(byDate.get(e.startDate) ?? []), e]);
  }
  const groups: EditionDuplicateGroup[] = [];
  for (const [date, list] of byDate) {
    const seen = new Set<string>();
    for (const e of list) {
      if (seen.has(e.id)) continue;
      const group = list.filter((o) => o.id === e.id || (!seen.has(o.id) && sameVenue(e, o)));
      if (group.length < 2) continue;
      for (const g of group) seen.add(g.id);
      groups.push({
        date,
        editions: group.map((g) => ({ id: g.id, name: g.name, venue: g.venue, status: g.status, hasLineup: g.hasLineup === true })),
      });
    }
  }
  return groups.sort((a, b) => b.date.localeCompare(a.date));
}

// One read of the edition headers (the live catalog is well under PostgREST's 1,000-row page).
export async function editionDuplicates(store: LineupStore): Promise<EditionDuplicateGroup[]> {
  return findDuplicateEditions(await store.listEditionHeaders({ limit: 1000 }));
}

// Shows that name a venue but are not tied to its shared venue record, so they do not link to the other shows there.
// New saves tie themselves (writeEdition); these are older rows, or saves that ran out of request budget.
export interface UntiedEdition {
  id: string;
  name: string;
  date?: string;
  venue: string;
  city?: string;
}

export function findUntiedEditions(headers: EditionHeader[]): UntiedEdition[] {
  return headers
    .filter((e) => !e.venueId && Boolean(e.venue?.trim()) && e.status !== 'draft')
    .map((e) => ({ id: e.id, name: e.name, ...(e.startDate ? { date: e.startDate } : {}), venue: e.venue!.trim(), ...(e.city ? { city: e.city } : {}) }))
    .sort((a, b) => a.venue.localeCompare(b.venue) || (b.date ?? '').localeCompare(a.date ?? ''));
}

export async function untiedEditions(store: LineupStore): Promise<UntiedEdition[]> {
  return findUntiedEditions(await store.listEditionHeaders({ limit: 1000 }));
}

export const VENUE_TIE_ACTOR = 'system:venue-tie';
// Per tie: one edition read, the same-show check, and its logged write (WRITE_COST). The venue lookups are done once
// for the whole list up front, so a name with no record costs nothing and never blocks the ones after it.
const TIE_EDITION_COST = 2 + WRITE_COST;
// A new venue record and its spelling.
const NEW_VENUE_COST = 2;

export interface VenueTieResult {
  tied: Array<{ editionId: string; venueId: string; changeId: string | null }>;
  // No stored venue matches by name and place: left for the owner to look at (a new spelling, or a new venue).
  noMatch: UntiedEdition[];
  // Not reached because the request budget ran out; press again.
  left: number;
}

const budgetLeft = () => {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
};

// Ties each untied show to an existing venue record whose name and place match (venueResolve.ts), preferring venues
// that still hold shows over merged-away copies. Never creates a venue: a name with no record is listed for the owner
// instead, since it is often a spelling of one that exists. Each tie goes through writeEdition (logged, undoable).
// A tie that would make the show a second copy of another show on that date and venue is skipped and listed.
// Store calls: headers 1, alias lookup 2, in-use check 1, then TIE_EDITION_COST per tie.
// With create, a show whose venue has no record gets a new one (the owner checked it is a new venue), and later shows
// in the same run with that name join it. With ids, only those shows are handled.
export async function tieUntiedEditions(store: LineupStore, opts: { create?: boolean; ids?: string[] } = {}): Promise<VenueTieResult> {
  const result: VenueTieResult = { tied: [], noMatch: [], left: 0 };
  const headers = await store.listEditionHeaders({ limit: 1000 });
  const only = opts.ids ? new Set(opts.ids) : null;
  const untied = headers.filter((e) => !e.venueId && Boolean(e.venue?.trim()) && e.status !== 'draft' && (!only || only.has(e.id)));
  const listed = new Map(findUntiedEditions(untied).map((u) => [u.id, u]));
  const keys = [...new Set(untied.map((e) => normalizeName(e.venue!.trim())))];
  const byAlias = store.listVenuesByAliases
    ? await store.listVenuesByAliases(keys)
    : new Map(await Promise.all(keys.map(async (k) => [k, await store.listVenuesByAlias(k)] as const)));
  const allIds = [...new Set([...byAlias.values()].flat().map((v) => v.id))];
  const inUse = new Set<string>(store.venueIdsInUse && allIds.length ? await store.venueIdsInUse(allIds) : []);
  for (const header of untied) {
    const item = listed.get(header.id)!;
    const candidates = onlyInUse(byAlias.get(normalizeName(item.venue)) ?? [], inUse);
    const input = { name: item.venue, city: header.city, region: header.region, country: header.country };
    let venue = pickVenue(input, candidates);
    if (!venue && !opts.create) {
      result.noMatch.push(item);
      continue;
    }
    if (budgetLeft() < TIE_EDITION_COST + (venue ? 0 : NEW_VENUE_COST)) {
      result.left++;
      continue;
    }
    if (!venue) {
      venue = await store.upsertVenue(cleanVenuePlace(input));
      const key = normalizeName(item.venue);
      byAlias.set(key, [...(byAlias.get(key) ?? []), venue]);
      inUse.add(venue.id);
    }
    const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
    const raw = headerOnly ? await store.getEditionHeader!(header.id) : await store.getEdition(header.id);
    const full = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
    if (!full || full.venueId) continue;
    if (full.startDate && full.subjectKey && store.findEditionByOccurrence) {
      const clash = await store.findEditionByOccurrence(full.startDate, venue.id, full.subjectKey);
      if (clash && clash.id !== full.id) {
        result.noMatch.push(item);
        continue;
      }
    }
    const w = await writeEdition(store, {
      edition: { ...full, venueId: venue.id, updatedAt: new Date().toISOString() },
      before: full,
      ...(headerOnly ? { headerOnly: true } : {}),
      actor: VENUE_TIE_ACTOR,
      reason: 'tied to its venue record (Data health)',
    });
    result.tied.push({ editionId: full.id, venueId: venue.id, changeId: w.change?.id ?? null });
  }
  result.noMatch.sort((a, b) => a.venue.localeCompare(b.venue));
  return result;
}
