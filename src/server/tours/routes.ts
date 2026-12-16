// Owner routes for tour import (docs/specs/tour-ingestion-v1.md, "Dry run" and "Commit"). Owner only.
// The dry run changes nothing. The commit writes one chunk of rows: the server re-reads the file and re-runs the
// dry run, so a client cannot commit a row the classifier would not have allowed.
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { LineupStore } from '../lineup/store/types';
import { EditionOccurrenceConflictError } from '../lineup/store/types';
import { currentMember } from '../auth/requestScope';
import { isOwner } from '../entities/canonicalManage';
import { parseTourCsv, type ImportKind } from './csv';
import { actNamesOf, dryRunTourImport, saveCatalogFor, type SeriesTarget, type TourCatalog } from './dryRun';
import { commitTourChunk, type CommitDecisions, type PrimaryArtistInput } from './commit';
import { seriesSlugFor } from '../lineup/text';
import { writeEdition } from '../canon/editions';
import { isMissingNightPayload, missingNightEdition, missingNightUpdate } from './missingNight';

const MAX_CSV_CHARS = 2_000_000;
const MAX_CHUNK_ROWS = 10; // keeps each Worker request under its subrequest limit (docs/architecture/16-hosting.md)
const ROLES = ['headliner', 'co_headliner', 'leg_partner'] as const;

type Body = {
  csv?: unknown;
  filename?: unknown;
  seriesSlug?: unknown;
  seriesName?: unknown;
  primaryArtists?: unknown;
  batchId?: unknown;
  lines?: unknown;
  decisions?: unknown;
};

function readTarget(body: Body): SeriesTarget {
  const name = typeof body.seriesName === 'string' ? body.seriesName.trim() : '';
  if (!name) throw new RouteError('Give the tour a name.');
  const slug = typeof body.seriesSlug === 'string' && body.seriesSlug.trim() ? body.seriesSlug.trim() : null;
  return { slug, name };
}

function readCsv(body: Body): string {
  if (typeof body.csv !== 'string' || body.csv.trim() === '') throw new RouteError('Choose a CSV file.');
  if (body.csv.length > MAX_CSV_CHARS) throw new RouteError('That file is too large.');
  return body.csv;
}

function readArtists(body: Body): PrimaryArtistInput[] {
  if (body.primaryArtists === undefined) return [];
  if (!Array.isArray(body.primaryArtists)) throw new RouteError('Primary artists must be a list.');
  return body.primaryArtists.map((raw) => {
    const a = raw as Record<string, unknown>;
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    const role = a.role as PrimaryArtistInput['role'];
    if (!name) throw new RouteError('Each primary artist needs a name.');
    if (!ROLES.includes(role)) throw new RouteError(`Role "${String(role)}" is not one of ${ROLES.join(', ')}.`);
    return { name, role };
  });
}

function readDecisions(raw: unknown): CommitDecisions {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object') throw new RouteError('Decisions must be an object.');
  const d = raw as Record<string, unknown>;
  const numKeys = (obj: unknown) => {
    const out: Record<number, string> = {};
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (typeof v === 'string') out[Number(k)] = v;
      }
    }
    return out;
  };
  const moves: Record<number, 'move' | 'link'> = {};
  if (d.moves && typeof d.moves === 'object') {
    for (const [k, v] of Object.entries(d.moves as Record<string, unknown>)) {
      if (v === 'move' || v === 'link') moves[Number(k)] = v;
    }
  }
  return {
    moves,
    picks: numKeys(d.picks),
    names: (d.names && typeof d.names === 'object' ? d.names : {}) as CommitDecisions['names'],
  };
}

class RouteError extends Error {}

// "festival" picks a festival upload (docs/specs/festival-import-v1.md). Anything else is a tour upload.
function readKind(body: Body): ImportKind {
  return (body as { kind?: unknown }).kind === 'festival' ? 'festival' : 'tour';
}

// A file the parser rejects (missing column, bad header) is the owner's input error, not a server fault.
function parseFile(csv: string, tourName: string, kind: ImportKind) {
  try {
    return parseTourCsv(csv, tourName, kind);
  } catch (err) {
    throw new RouteError(err instanceof Error ? err.message : String(err));
  }
}

async function catalogFor(store: LineupStore): Promise<TourCatalog> {
  const [editions, artists, aliases] = await Promise.all([
    store.listEditionHeaders({ limit: 5000 }),
    store.listArtists(),
    store.getAliases(),
  ]);
  // Venue names are not listed yet, so the venue check list is empty. Venues map by alias only (findVenueByAlias).
  return {
    store,
    editions,
    venues: [],
    artists: artists.map((a) => ({ key: a.key, name: a.name })),
    artistAliases: new Map(Object.entries(aliases)),
  };
}

import { logServerError } from '../lineup/http';

export function tourRouter(store: LineupStore): Router {
  const router = Router();
  const fail = (res: any, err: unknown) => {
    const status = err instanceof RouteError ? 400 : 500;
    if (status === 500) logServerError('tourRouter', err);
    res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
  };
  const ownerOnly = (res: any): boolean => {
    if (isOwner(currentMember())) return true;
    res.status(403).json({ error: 'Only the owner can do this.' });
    return false;
  };

  // Dry run: classifies every row. Changes nothing.
  router.post('/manage/canonical/tours/import/dry-run', async (req, res) => {
    if (!ownerOnly(res)) return;
    try {
      const body = (req.body ?? {}) as Body;
      const target = readTarget(body);
      const kind = readKind(body);
      const parsed = parseFile(readCsv(body), target.name, kind);
      const dry = await dryRunTourImport(parsed, target, await catalogFor(store), { kind });
      res.json({
        seriesSlug: target.slug ?? seriesSlugFor(target.name),
        rowCount: parsed.rows.length,
        columns: parsed.columns,
        ...dry,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // Commit: one chunk of rows, re-classified on the server. Send the same batchId for every chunk of a file.
  router.post('/manage/canonical/tours/import/commit', async (req, res) => {
    if (!ownerOnly(res)) return;
    try {
      const body = (req.body ?? {}) as Body;
      const target = readTarget(body);
      const csv = readCsv(body);
      const kind = readKind(body);
      const parsed = parseFile(csv, target.name, kind);
      const primaryArtists = readArtists(body);
      const decisions = readDecisions(body.decisions);
      const lines = Array.isArray(body.lines)
        ? body.lines.filter((n): n is number => Number.isInteger(n))
        : null;
      if (lines && lines.length > MAX_CHUNK_ROWS) throw new RouteError(`Commit at most ${MAX_CHUNK_ROWS} rows per request.`);
      const batchId = typeof body.batchId === 'string' && /^[0-9a-f-]{36}$/i.test(body.batchId) ? body.batchId : randomUUID();
      const member = currentMember() as { id?: string } | null;
      const actor = `owner:${member?.id ?? 'owner'}`;
      // Only the artists these rows and the tour's own artists name (docs/specs/import-request-budget.md).
      const scope = lines ? parsed.rows.filter((r) => lines.includes(r.line)) : parsed.rows;
      const catalog = await saveCatalogFor(store, [...actNamesOf(scope), ...primaryArtists.map((a) => a.name)]);
      const dry = await dryRunTourImport(parsed, target, catalog, {
        onlyLines: lines ? new Set(lines) : undefined,
        skipVenueCheck: true,
        kind,
      });
      const summary = await commitTourChunk({
        store,
        catalog,
        actor,
        batchId,
        filename: typeof body.filename === 'string' ? body.filename.slice(0, 200) : null,
        now: new Date().toISOString(),
        target,
        parsed,
        dry,
        lines,
        primaryArtists,
        decisions,
        kind,
      });
      res.json(summary);
    } catch (err) {
      fail(res, err);
    }
  });

  // Open festival placeholders of one tour (the ledger's "Link to a festival" list). Owner only.
  router.get('/manage/canonical/tours/links', async (req, res) => {
    if (!ownerOnly(res)) return;
    try {
      const series = typeof req.query.series === 'string' ? req.query.series : '';
      if (!/^[a-z0-9-]{1,120}$/.test(series)) return res.status(400).json({ error: 'Name the tour series.' });
      // ?all=1 lists every link (the ledger's legs, status and badges); otherwise only open placeholders.
      const all = (await store.listTourLinks(series));
      const links = req.query.all === '1' ? all : all.filter((l) => !l.edition_id);
      res.json({ links });
    } catch (err) {
      fail(res, err);
    }
  });

  // Link an open festival placeholder to an existing festival edition. Owner only.
  router.post('/manage/canonical/tours/links/:id/link', async (req, res) => {
    if (!ownerOnly(res)) return;
    try {
      const id = req.params.id;
      const editionId = typeof req.body?.editionId === 'string' ? req.body.editionId : '';
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !/^[A-Za-z0-9_-]{1,100}$/.test(editionId)) {
        return res.status(400).json({ error: 'That is not a valid id.' });
      }
      const link = await store.linkTourPlaceholder(id, editionId);
      res.json({ link });
    } catch (err) {
      if (err instanceof EditionOccurrenceConflictError) return res.status(400).json({ error: err.message });
      fail(res, err);
    }
  });

  // Missing-night report (review kind tour_stop): add the night to the tour, or as its own show. Owner only.
  // The new edition is provisional and written through writeEdition (logged, undoable). The report closes as added.
  router.post('/manage/canonical/tours/review/:id/add-night', async (req, res) => {
    if (!ownerOnly(res)) return;
    try {
      const id = req.params.id;
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return res.status(400).json({ error: 'That is not a valid item id.' });
      const mode = req.body?.mode === 'tour' || req.body?.mode === 'own' ? (req.body.mode as 'tour' | 'own') : undefined;
      if (!mode) return res.status(400).json({ error: 'Choose to add it to the tour, or as its own show.' });
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 120) return res.status(400).json({ error: 'Give the night a name (up to 120 characters).' });
      const rawItem = store.getReviewItem
        ? await store.getReviewItem(id)
        : (await store.listReviewItems({ status: 'open', kind: 'tour_stop' })).find((r) => r.id === id);
      const item = rawItem && rawItem.status === 'open' && rawItem.kind === 'tour_stop' ? rawItem : undefined;
      if (!item) return res.status(404).json({ error: 'No open missing-night report with that id.' });
      if (!isMissingNightPayload(item.payload)) return res.status(400).json({ error: 'This report is missing its date or series.' });
      const member = currentMember();
      // The member's correction made the night already; older reports make it here.
      const made = item.editionId ? await store.getEdition(item.editionId) : null;
      const edition = made
        ? missingNightUpdate({ edition: made, payload: item.payload, mode, name, now: new Date() })
        : missingNightEdition({ payload: item.payload, mode, name, id: randomUUID(), now: new Date() });
      await writeEdition(store, {
        edition,
        actor: `owner:${member?.userId ?? 'owner'}`,
        reason: mode === 'tour' ? 'Missing-night report added to the tour' : 'Missing-night report added as its own show',
      });
      await store.resolveReviewItem(item.id, 'owner', 'added');
      res.json({ edition });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}
