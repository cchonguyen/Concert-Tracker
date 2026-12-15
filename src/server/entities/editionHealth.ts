// Data health for shared editions, owner only (.spec/plans/data-hygiene.md): editions that look like one night
// stored twice, and shows not tied to their venue record. Two editions are listed together when they start on the same day at the same venue (one venue
// record, or close spellings of one venue name). Nothing changes here; each group is offered to the edition merge.
import type { EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { tieVenue, VENUE_TIE_COST, venuesClose } from '../canon/venueResolve';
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
// One edition read, the venue lookup and same-show check (VENUE_TIE_COST), and its logged write (WRITE_COST).
const TIE_EDITION_COST = 1 + VENUE_TIE_COST + WRITE_COST;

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

// Ties each untied show to an existing venue record whose name and place match (venueResolve.ts). Never creates a
// venue: a name with no record is listed for the owner instead, since it is often a spelling of one that exists.
// Each tie goes through writeEdition (logged, undoable). A tie that would make the show a second copy of another
// show on that date and venue is skipped and listed.
export async function tieUntiedEditions(store: LineupStore): Promise<VenueTieResult> {
  const result: VenueTieResult = { tied: [], noMatch: [], left: 0 };
  const list = await untiedEditions(store);
  for (const item of list) {
    if (budgetLeft() < TIE_EDITION_COST) {
      result.left++;
      continue;
    }
    const full = await store.getEdition(item.id);
    if (!full || full.venueId || !full.venue?.trim()) continue;
    const next = await tieVenue(store, full, { create: false });
    if (!next.venueId) {
      result.noMatch.push(item);
      continue;
    }
    const w = await writeEdition(store, {
      edition: { ...next, updatedAt: new Date().toISOString() },
      before: full,
      actor: VENUE_TIE_ACTOR,
      reason: 'tied to its venue record (Data health)',
    });
    result.tied.push({ editionId: full.id, venueId: next.venueId, changeId: w.change?.id ?? null });
  }
  return result;
}
