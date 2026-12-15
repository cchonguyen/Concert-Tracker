// Data health for shared editions, owner only (.spec/plans/data-hygiene.md): editions that look like one night
// stored twice. Two editions are listed together when they start on the same day at the same venue (one venue
// record, or close spellings of one venue name). Nothing changes here; each group is offered to the edition merge.
import type { EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { venuesClose } from '../canon/venueResolve';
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
    if (!e.startDate || e.status === 'draft' || (e as { cancelled?: boolean | null }).cancelled) continue;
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
