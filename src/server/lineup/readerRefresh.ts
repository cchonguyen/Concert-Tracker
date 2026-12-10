import { randomUUID } from 'node:crypto';
import type { LookupInput, LookupJob, JobStatus } from './types';

// One-time Muse refresh (docs/specs/muse-free-week.md): re-read the pages the AI reader read before,
// look up lineups for shared editions that have none, and list past Deep searches to redo by hand.

export type RefreshMode = 'reread' | 'empty';

export interface ReaderRefreshSources {
  // Performer claims an earlier model reader made (extractor 'gemini:...').
  readerClaims: Array<{ jobId: string; documentId: string }>;
  // The lookup jobs those claims came from.
  jobs: Array<{ id: string; editionKey: string; input: LookupInput; createdAt: string }>;
  // Shared editions with no acts at all.
  emptyEditions: Array<{ id: string; key: string; name: string; year: number; startDate?: string; endDate?: string; venue?: string; city?: string; country?: string }>;
  // Refresh jobs already queued, from an earlier tap.
  refreshJobs: Array<{ id: string; editionKey: string; status: JobStatus; mode: RefreshMode }>;
  // Records an earlier "Deep search with AI" read (ai_calls, details_extract) that still exist.
  deepSearches: Array<{ kind: 'edition' | 'event'; id: string; name: string }>;
}

export interface RefreshTarget {
  mode: RefreshMode;
  editionKey: string;
  input: LookupInput;
  documentIds: string[]; // reread only: the stored pages to read again
}

export interface RefreshPlan {
  targets: RefreshTarget[]; // not queued yet, re-reads first
  counts: { reread: number; empty: number; pages: number };
  progress: Record<RefreshMode, Partial<Record<JobStatus, number>>>;
  deepSearches: ReaderRefreshSources['deepSearches'];
}

// Pure: what the refresh would queue, given what the store holds.
export function planReaderRefresh(src: ReaderRefreshSources): RefreshPlan {
  const jobsById = new Map(src.jobs.map((j) => [j.id, j]));
  const byEdition = new Map<string, { input: LookupInput; createdAt: string; docs: Set<string> }>();
  for (const c of src.readerClaims) {
    const job = jobsById.get(c.jobId);
    if (!job) continue;
    const slot = byEdition.get(job.editionKey);
    if (!slot) byEdition.set(job.editionKey, { input: job.input, createdAt: job.createdAt, docs: new Set([c.documentId]) });
    else {
      slot.docs.add(c.documentId);
      // The newest lookup's input describes the edition best.
      if (job.createdAt > slot.createdAt) {
        slot.input = job.input;
        slot.createdAt = job.createdAt;
      }
    }
  }
  const reread: RefreshTarget[] = [...byEdition.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([editionKey, s]) => ({ mode: 'reread' as const, editionKey, input: cleanInput(s.input), documentIds: [...s.docs].sort() }));
  const rereadKeys = new Set(reread.map((t) => t.editionKey));
  const empty: RefreshTarget[] = src.emptyEditions
    .filter((e) => !rereadKeys.has(e.key) && e.name.trim() && Number.isInteger(e.year))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((e) => ({
      mode: 'empty' as const,
      editionKey: e.key,
      input: cleanInput({ eventName: e.name, year: e.year, startDate: e.startDate, endDate: e.endDate, venue: e.venue, city: e.city, country: e.country }),
      documentIds: [],
    }));
  const queued = new Set(src.refreshJobs.map((j) => `${j.mode}:${j.editionKey}`));
  const progress: RefreshPlan['progress'] = { reread: {}, empty: {} };
  for (const j of src.refreshJobs) progress[j.mode][j.status] = (progress[j.mode][j.status] ?? 0) + 1;
  return {
    targets: [...reread, ...empty].filter((t) => !queued.has(`${t.mode}:${t.editionKey}`)),
    counts: { reread: reread.length, empty: empty.length, pages: reread.reduce((n, t) => n + t.documentIds.length, 0) },
    progress,
    deepSearches: src.deepSearches,
  };
}

// Only what a lookup needs; a stored paste or old notes never ride along.
function cleanInput(i: LookupInput): LookupInput {
  const out: LookupInput = { eventName: i.eventName, year: i.year };
  for (const k of ['startDate', 'endDate', 'venue', 'city', 'country', 'seriesSlug', 'lineupUrl'] as const) {
    const v = i[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out;
}

// A re-read starts at the extract stage with the stored pages: no fetch, no search.
// An empty edition runs the normal lookup from collect.
export function refreshJob(target: RefreshTarget, now: Date): LookupJob {
  const at = now.toISOString();
  const reread = target.mode === 'reread';
  return {
    id: randomUUID(),
    kind: 'lineup',
    input: { ...target.input, readerRefresh: target.mode },
    editionKey: target.editionKey,
    status: 'queued',
    stage: reread ? 'extract' : 'collect',
    attempts: 0,
    pendingExtraction: reread ? [...target.documentIds] : [],
    discoveryDone: reread,
    facts: {},
    log: [
      {
        at,
        message: reread
          ? `Muse refresh: reading ${target.documentIds.length} stored page(s) again for ${target.editionKey}; nothing is fetched.`
          : `Muse refresh: looking up a lineup for ${target.editionKey}, which has no acts yet.`,
      },
    ],
    createdAt: at,
    updatedAt: at,
  };
}

// At most this many jobs per request: two store writes each keeps a request far under SUBREQUEST_LIMIT.
export const REFRESH_BATCH = 8;
