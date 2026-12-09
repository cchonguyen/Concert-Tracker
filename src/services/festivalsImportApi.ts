// Owner-only calls for the Import festivals upload (docs/specs/festivals-import.md, "Routes (owner only)").
// Paths match the routes the server will mount under /api/manage/festivals-import. Errors come back as thrown
// Error messages from the server's `error` field, the same way brandsApi.ts reports them.

import type { FestivalDryRunResult } from '../server/festivals/dryRun';

// The server's commit decisions. Provisional: the commit route defines the exact shape in a later slice.
export type FestivalsCommitDecisions = {
  ticks: Record<string, unknown>;
  picks: Record<string, unknown>;
  sameEvent: Record<string, unknown>;
};

export type FestivalsCommitBody = {
  csv: string;
  filename: string;
  batchId: string;
  // File line numbers in this chunk. The server takes at most 10 a request.
  lines: number[];
  decisions: FestivalsCommitDecisions;
};

// Provisional response shape for one chunk. Replaced when the commit route lands.
export type FestivalsCommitSummary = Record<string, unknown>;

// One import batch with its counts. Provisional: camelCase like the other client responses.
export interface FestivalsImportBatch {
  id: string;
  actor: string;
  filename: string | null;
  rowCount: number;
  summary: Record<string, number>;
  createdAt: string;
  undoneAt: string | null;
}

export interface FestivalsImportBatchList {
  batches: FestivalsImportBatch[];
}

// Undo reports how many changes are left in the batch after this call (up to 10 are undone per call).
export interface FestivalsUndoResult {
  remaining: number;
}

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

export function undoFestivalsImportBatch(id: string): Promise<FestivalsUndoResult> {
  return call<FestivalsUndoResult>(`${BASE}/batches/${encodeURIComponent(id)}/undo`, post({}));
}
