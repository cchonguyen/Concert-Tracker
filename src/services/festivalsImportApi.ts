// Owner-only calls for the Import festivals upload (docs/specs/festivals-import.md, "Routes (owner only)").
// Paths match the routes the server will mount under /api/manage/festivals-import. Errors come back as thrown
// Error messages from the server's `error` field, the same way brandsApi.ts reports them.

import type { FestivalDryRunResult } from '../server/festivals/dryRun';

import type { FestivalDecisions, FestivalCommitSummary } from '../server/festivals/commit';
import type { FestivalUndoResult } from '../server/festivals/undo';
import type { ImportBatch } from '../server/festivals/store';

// Ticked conflict keys (conflictKey on the server), edition picks and "Same event?" answers by file line.
export type FestivalsCommitDecisions = FestivalDecisions;

export type FestivalsCommitBody = {
  csv: string;
  filename: string;
  // Null for the first chunk; then the id the first chunk returned.
  batchId: string | null;
  // File line numbers in this chunk. The server takes at most 10 a request.
  lines: number[];
  decisions: FestivalsCommitDecisions;
};

export type FestivalsCommitSummary = FestivalCommitSummary;

// One import batch with its counts.
export type FestivalsImportBatch = ImportBatch;

export interface FestivalsImportBatchList {
  batches: FestivalsImportBatch[];
}

// One undo round (up to 10 changes). Send `next` back as `after` until it is null.
export type FestivalsUndoResult = FestivalUndoResult;

const BASE = '/api/manage/festivals-import';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init, headers: { ...JSON_HEADERS, ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`), { status: res.status });
  }
  return body as T;
}

// Waits before each retry of a save row the server cut off (Workers Free CPU or subrequest limit, 2026-12-09).
// The Free plan allows CPU bursts and then cuts every request off for a while, so a row is tried for about ten
// minutes before the import stops (Charlie's 37-row file was cut off after 16 rows).
export const COMMIT_RETRY_WAITS_MS = [5_000, 15_000, 30_000, 60_000, 60_000, 90_000, 120_000, 180_000];

// The pause between saved rows, so the Free plan's CPU burst allowance refills as the import goes.
export const COMMIT_ROW_PAUSE_MS = 2_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

// Reads the file and returns groups, matches, conflicts and row outcomes. Changes nothing.
export function dryRunFestivalsImport(body: { csv: string; filename: string }): Promise<FestivalDryRunResult> {
  return call<FestivalDryRunResult>(`${BASE}/dry-run`, post(body));
}

// Writes one chunk of up to 10 lines under the batch id. The server re-reads the file and re-runs the dry run.
// A row of an import already under way is tried again when the server fails it (5xx): saving a row twice adds
// nothing, because the second run matches what the first one made. The first row is not retried, so a cut-off
// request cannot leave two batches.
export async function commitFestivalsImport(
  body: FestivalsCommitBody,
  waits: number[] = COMMIT_RETRY_WAITS_MS,
  sleep: (ms: number) => Promise<unknown> = wait,
  onRetry?: (attempt: number, waitMs: number) => void,
): Promise<FestivalsCommitSummary> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call<FestivalsCommitSummary>(`${BASE}/commit`, post(body));
    } catch (err) {
      const status = (err as { status?: number }).status ?? 0;
      if (!body.batchId || status < 500 || attempt >= waits.length) throw err;
      onRetry?.(attempt + 1, waits[attempt]);
      await sleep(waits[attempt]);
    }
  }
}

export function listFestivalsImportBatches(): Promise<FestivalsImportBatchList> {
  return call<FestivalsImportBatchList>(`${BASE}/batches`);
}

export function undoFestivalsImportBatch(id: string, after: string | null = null): Promise<FestivalsUndoResult> {
  return call<FestivalsUndoResult>(`${BASE}/batches/${encodeURIComponent(id)}/undo`, post({ after }));
}
