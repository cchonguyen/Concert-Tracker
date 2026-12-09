// Owner routes for the festivals import (docs/specs/festivals-import.md, "Routes (owner only)").
// The dry run changes nothing. The commit writes one chunk of at most 10 file lines into one batch; the server
// re-reads the file and re-runs the dry run each time. Undo takes back a batch 10 changes per call.
import { Router, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { LineupStore } from '../lineup/store/types';
import { createSupabaseBrandStore, type BrandStore } from '../brands/store';
import { getSupabaseClient } from '../supabase';
import { currentMember } from '../auth/requestScope';
import { isOwner } from '../entities/canonicalManage';
import { logServerError } from '../lineup/http';
import { parseTourCsv } from '../tours/csv';
import { dryRunFestivals } from './dryRun';
import { commitFestivalsChunk, FestivalCommitError, MAX_FESTIVAL_CHUNK_ROWS, type FestivalDecisions } from './commit';
import { undoFestivalsBatch, FestivalUndoError } from './undo';
import { createSupabaseFestivalImportStore, type FestivalImportStore } from './store';

const MAX_CSV_CHARS = 2_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RouteError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function readCsv(body: Record<string, unknown>): string {
  if (typeof body.csv !== 'string' || body.csv.trim() === '') throw new RouteError('Choose a CSV file.');
  if (body.csv.length > MAX_CSV_CHARS) throw new RouteError('That file is too large.');
  // A file the parser rejects (missing column, bad header) is the owner's input error, not a server fault.
  try {
    parseTourCsv(body.csv, undefined, 'festival');
  } catch (err) {
    throw new RouteError(err instanceof Error ? err.message : String(err));
  }
  return body.csv;
}

const readFilename = (body: Record<string, unknown>) =>
  typeof body.filename === 'string' && body.filename.trim() ? body.filename.trim().slice(0, 200) : null;

function readLines(raw: unknown): number[] {
  if (!Array.isArray(raw)) throw new RouteError('Name the rows to save.');
  const lines = [...new Set(raw.filter((n): n is number => Number.isInteger(n) && n > 0))];
  if (lines.length === 0) throw new RouteError('Name the rows to save.');
  if (lines.length > MAX_FESTIVAL_CHUNK_ROWS) throw new RouteError(`Save at most ${MAX_FESTIVAL_CHUNK_ROWS} rows per request.`);
  return lines;
}

function lineMap<T>(raw: unknown, ok: (v: unknown) => v is T): Record<number, T> {
  const out: Record<number, T> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const line = Number(k);
    if (Number.isInteger(line) && ok(v)) out[line] = v;
  }
  return out;
}

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isMove = (v: unknown): v is 'move' | 'link' => v === 'move' || v === 'link';

export function readFestivalDecisions(raw: unknown): FestivalDecisions {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object') throw new RouteError('Decisions must be an object.');
  const d = raw as Record<string, unknown>;
  const ticks = Array.isArray(d.ticks) ? d.ticks.filter(isString) : [];
  return {
    ticks,
    picks: lineMap(d.picks, isString),
    sameEvent: lineMap(d.sameEvent, isString),
    moves: lineMap(d.moves, isMove),
    names: (d.names && typeof d.names === 'object' ? d.names : {}) as FestivalDecisions['names'],
  };
}

export type FestivalsRouterOptions = {
  store: LineupStore;
  // The shared store, where organizers live (brands point there). Defaults to `store`.
  organizations?: LineupStore;
  // Tests pass memory stores. Without them the Supabase client is used; with no client the routes answer 503.
  brands?: BrandStore;
  log?: FestivalImportStore;
  now?: () => string;
};

export function festivalsImportRouter(opts: FestivalsRouterOptions): Router {
  const router = Router();
  const now = opts.now ?? (() => new Date().toISOString());
  const stores = (): { brands: BrandStore; log: FestivalImportStore } | null => {
    if (opts.brands && opts.log) return { brands: opts.brands, log: opts.log };
    const db = getSupabaseClient();
    if (!db) return null;
    return { brands: opts.brands ?? createSupabaseBrandStore(db), log: opts.log ?? createSupabaseFestivalImportStore(db) };
  };
  const actor = () => `owner:${(currentMember() as { id?: string } | null)?.id ?? 'owner'}`;

  const run = (res: Response, fn: (s: { brands: BrandStore; log: FestivalImportStore }) => Promise<unknown>) => {
    if (!isOwner(currentMember())) {
      res.status(403).json({ error: 'Only the owner can do this.' });
      return;
    }
    const s = stores();
    if (!s) {
      res.status(503).json({ error: 'The festivals import needs the database to be configured.' });
      return;
    }
    fn(s)
      .then((body) => res.json(body))
      .catch((err) => {
        const status =
          err instanceof RouteError || err instanceof FestivalCommitError || err instanceof FestivalUndoError ? err.status : 500;
        if (status === 500) logServerError('festivalsImportRouter', err);
        res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
      });
  };

  // Groups, matches, conflicts and row outcomes. Changes nothing.
  router.post('/manage/festivals-import/dry-run', (req, res) =>
    run(res, async ({ brands }) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      return dryRunFestivals(opts.store, brands, readCsv(body), { organizations: opts.organizations });
    }),
  );

  // One chunk. Send the batchId the first chunk returned with every later chunk of the same file.
  router.post('/manage/festivals-import/commit', (req, res) =>
    run(res, async ({ brands, log }) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const csv = readCsv(body);
      const lines = readLines(body.lines);
      const batchId = typeof body.batchId === 'string' && UUID.test(body.batchId) ? body.batchId : null;
      if (body.batchId && !batchId) throw new RouteError('That import id is not valid.');
      return commitFestivalsChunk({
        store: opts.store,
        organizations: opts.organizations,
        brands,
        log,
        actor: actor(),
        batchId,
        filename: readFilename(body),
        csv,
        lines,
        decisions: readFestivalDecisions(body.decisions),
        now: now(),
        newId: randomUUID,
      });
    }),
  );

  // Imports, newest first, with their counts.
  router.get('/manage/festivals-import/batches', (_req, res) =>
    run(res, async ({ log }) => ({ batches: await log.listBatches(50) })),
  );

  // One undo round (up to 10 changes). Send `after` back from the last round until `next` is null.
  router.post('/manage/festivals-import/batches/:id/undo', (req, res) =>
    run(res, async ({ brands, log }) => {
      const id = req.params.id;
      if (!UUID.test(id)) throw new RouteError('That import id is not valid.');
      const after = typeof req.body?.after === 'string' && UUID.test(req.body.after) ? req.body.after : null;
      return undoFestivalsBatch({ store: opts.store, brands, log, actor: actor(), batchId: id, after, now: now() });
    }),
  );

  return router;
}
