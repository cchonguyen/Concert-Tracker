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
  if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

// Reads the file and returns groups, matches, conflicts and row outcomes. Changes nothing.
export function dryRunFestivalsImport(body: { csv: string; filename: string }): Promise<FestivalDryRunResult> {
  return call<FestivalDryRunResult>(`${BASE}/dry-run`, post(body));
}

// Writes one chunk of up to 10 lines under the batch id. The server re-reads the file and re-runs the dry run.
export function commitFestivalsImport(body: FestivalsCommitBody): Promise<FestivalsCommitSummary> {
  return call<FestivalsCommitSummary>(`${BASE}/commit`, post(body));
}

export function listFestivalsImportBatches(): Promise<FestivalsImportBatchList> {
  return call<FestivalsImportBatchList>(`${BASE}/batches`);
}

export function undoFestivalsImportBatch(id: string, after: string | null = null): Promise<FestivalsUndoResult> {
  return call<FestivalsUndoResult>(`${BASE}/batches/${encodeURIComponent(id)}/undo`, post({ after }));
}
