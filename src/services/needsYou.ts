// Counts for the Manage "Needs you" tab. Each count comes from an existing owner list; the tab reads them
// once when Manage opens. A list that fails to load counts as 0 (see loadNeedsYou).
import { canonicalApi, entitiesApi, inboxApi } from './lineupApi';

export interface NeedsYouCounts {
  inbox: number;
  lookups: number;
  sameArtist: number;
  health: number;
  total: number;
}

const length = (list: unknown[] | null | undefined): number => (Array.isArray(list) ? list.length : 0);

// Missing input counts as 0. Only lookups waiting for a look (status needs_review) count.
export function countNeedsYou(input: {
  inbox?: unknown[] | null;
  lookups?: Array<{ status?: string }> | null;
  sameArtist?: unknown[] | null;
  health?: { venuePlaces?: unknown[]; duplicates?: unknown[] } | null;
}): NeedsYouCounts {
  const inbox = length(input.inbox);
  const lookups = Array.isArray(input.lookups) ? input.lookups.filter((j) => j?.status === 'needs_review').length : 0;
  const sameArtist = length(input.sameArtist);
  const health = length(input.health?.venuePlaces) + length(input.health?.duplicates);
  return { inbox, lookups, sameArtist, health, total: inbox + lookups + sameArtist + health };
}

// Reads the four owner lists in parallel. A rejected request becomes null, which counts as 0.
export async function loadNeedsYou(): Promise<NeedsYouCounts> {
  const [inbox, lookups, sameArtist, health] = await Promise.allSettled([
    inboxApi.review(),
    canonicalApi.lookups(),
    canonicalApi.sameArtistChecks().then((r) => r.checks),
    entitiesApi.health(),
  ]);
  const ok = <T>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null);
  return countNeedsYou({
    inbox: ok(inbox),
    lookups: ok(lookups),
    sameArtist: ok(sameArtist),
    health: ok(health),
  });
}
