// Tour import commit (docs/specs/tour-ingestion-v1.md, "Commit"). The owner only. Every edition write goes through
// writeEdition (logged in edition_changes, undoable). Link, credit and batch rows go through one tour_commit call.
// Rows are committed in chunks: each chunk is its own call to the same batch, so re-running a chunk adds nothing.
import { randomUUID } from 'node:crypto';
import type { EditionPerformance, Edition, EditionWeekend } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/normalizeName';
import { seriesSlugFor } from '../lineup/text';
import { writeEdition } from '../canon/editions';
import { BudgetExhausted, currentBudget } from '../lineup/budget';
import type { ImportKind, ParsedTour, TourRow } from './csv';
import { artistMatchesOf, type DryRunResult, type DryRunRow, type SeriesTarget, type TourCatalog } from './dryRun';
import type { SeriesArtistRow, TourBatchRow, TourChangeRow, TourLinkRow } from './types';
import { differentIdsReason, loadArtistIds } from '../entities/sameArtist';
import { resolveVenue } from '../canon/venueResolve';
import { tourNightName } from './nightName';

export type PrimaryArtistInput = { name: string; role: 'headliner' | 'co_headliner' | 'leg_partner' };

export type CommitDecisions = {
  // D4: for an enrich row whose edition belongs to another series. Keyed by the file line.
  moves?: Record<number, 'move' | 'link'>;
  // The owner's pick when more than one edition fits, keyed by the file line.
  picks?: Record<number, string>;
  // Name check list: "same" maps the typed name to an existing artist key; "new" keeps it as typed.
  names?: Record<string, { mode: 'same'; key: string; saveAlias?: boolean } | { mode: 'new' }>;
};

export type CommitInput = {
  store: LineupStore;
  catalog: TourCatalog;
  actor: string;
  batchId: string;
  filename: string | null;
  now: string;
  target: SeriesTarget;
  parsed: ParsedTour;
  dry: DryRunResult;
  // The rows of this chunk (file line numbers). Null commits every row.
  lines: number[] | null;
  primaryArtists: PrimaryArtistInput[];
  decisions: CommitDecisions;
  // A festival upload writes editions of a festival series and no tour links (docs/specs/festival-import-v1.md).
  kind?: ImportKind;
};

// A Worker request may make 50 calls (src/server/lineup/budget.ts). The final tour_commit call keeps these free,
// so the links of every row saved in a round are always written with it.
export const FINAL_COST = 2;
// A first guess at one writing row (venue, key check, the edition and its change record). The largest row seen
// in the round replaces it.
export const ROW_COST_GUESS = 15;

// The Supabase client reports a refused call as an error message, so the store's error carries the text only.
export function isBudgetError(err: unknown): boolean {
  return err instanceof BudgetExhausted || (err instanceof Error && /Subrequest budget exhausted/.test(err.message));
}

function budgetLeft(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
}

export type CommitSkip = { line: number; reason: string };

export type CommitSummary = {
  batchId: string;
  seriesSlug: string;
  committedLines: number[];
  // Rows this round did not reach before the budget ran short. Send them again with the same batchId.
  pendingLines: number[];
  skipped: CommitSkip[];
  counts: { links: number; artists: number; changes: number; editionsCreated: number; editionsEnriched: number };
  // Every edition this round wrote, with its edition_changes id (null when the write recorded no change).
  // addedActs: artist keys this write added to an existing edition (the festivals import's undo removes them).
  editionWrites: Array<{ editionId: string; changeId: string | null; created: boolean; addedActs: string[] }>;
  // Artists this round added to the catalog (no earlier key or alias matched them).
  createdArtists: Array<{ key: string; name: string }>;
};

// "Same event?": the owner's pick turns the row into a match on that edition; "new" keeps it as a new one.
// With no answer the row keeps its candidates, and the pick check below skips it.
export function resolveSameEvent(d: DryRunRow, pick: string | undefined): DryRunRow {
  if (!d.sameEvent || !d.candidateEditionIds?.length || pick === undefined) return d;
  if (pick === 'new') return { ...d, candidateEditionIds: undefined, candidates: undefined, sameEvent: undefined };
  if (!d.candidateEditionIds.includes(pick)) return d;
  return { ...d, outcome: d.sameEvent.matchOutcome, editionId: pick, candidateEditionIds: undefined, candidates: undefined, sameEvent: undefined };
}

// Typed name to artist key: the owner's check-list answer first, then exact or alias, else a new key.
function resolveArtist(typed: string, input: CommitInput, created: Map<string, string>): string {
  const answer = input.decisions.names?.[`artist|${normalizeName(typed)}`];
  if (answer?.mode === 'same') return answer.key;
  const matches = artistMatchesOf(typed, input.catalog);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error(`"${typed}" matches more than one artist (${matches.join(', ')}). Pick one in "Check these names".`);
  const key = normalizeName(typed);
  created.set(key, typed);
  return key;
}

function actFor(name: string, artistKey: string, sourceUrl: string, status: 'billed'): EditionPerformance {
  return {
    artistKey,
    name,
    days: [],
    stages: [],
    status,
    confidence: 1,
    sources: [
      {
        sourceType: 'user',
        sourceUrl,
        quotedSpan: '',
        evidence: 'billed',
        extractor: 'admin_curation',
      },
    ],
  } as EditionPerformance;
}

// Acts of one row: headliner sets first, then the lineup. The owner's curation source and the row's URL go on each.
// Acts in one set are a B2B: each is its own act, with the others' keys in b2b.
function actsOf(row: TourRow, input: CommitInput, created: Map<string, string>): EditionPerformance[] {
  const url = row.sourceUrl.startsWith('http') ? row.sourceUrl : '';
  const out: EditionPerformance[] = [];
  const byKey = new Map<string, EditionPerformance>();
  const headliners = new Set(row.headlinerSets.flat());
  const lineupSets = row.lineupSets ?? row.lineupActs.map((a) => [a]);
  for (const set of [...row.headlinerSets, ...lineupSets]) {
    const keys = [...new Set(set.map((name) => resolveArtist(name, input, created)))];
    set.forEach((name) => {
      const key = resolveArtist(name, input, created);
      const partners = keys.filter((k) => k !== key);
      const have = byKey.get(key);
      if (have) {
        if (partners.length > 0) have.b2b = [...new Set([...(have.b2b ?? []), ...partners])];
        return;
      }
      const act = actFor(name, key, url, 'billed');
      if (partners.length > 0) act.b2b = partners;
      // A festival file's headliner column is the owner's explicit billing; its lineup column bills no one.
      if (input.kind === 'festival' && headliners.has(name)) {
        act.billing = 'headliner';
        act.sources = act.sources.map((s) => ({ ...s, billing: 'headliner' as const }));
      }
      byKey.set(key, act);
      out.push(act);
    });
  }
  return out;
}

// A festival row's weekend, with its own dates, for the edition's weekends list.
function weekendOf(row: TourRow, weekend: number | undefined): EditionWeekend[] {
  return weekend === undefined ? [] : [{ weekend, startDate: row.date, ...(row.endDate ? { endDate: row.endDate } : {}) }];
}

function addWeekends(have: EditionWeekend[] | undefined, more: EditionWeekend[]): EditionWeekend[] | undefined {
  const out = [...(have ?? [])];
  for (const w of more) if (!out.some((h) => h.weekend === w.weekend)) out.push(w);
  out.sort((a, b) => a.weekend - b.weekend);
  return out.length > 0 ? out : have;
}

export async function commitTourChunk(input: CommitInput): Promise<CommitSummary> {
  const { store, actor, batchId, now, target, parsed, dry } = input;
  const seriesSlug = target.slug ?? seriesSlugFor(target.name);
  const skipped: CommitSkip[] = [];
  const committedLines: number[] = [];
  const created = new Map<string, string>();
  const venueUpserts = new Map<string, Awaited<ReturnType<LineupStore['upsertVenue']>>>();
  const links: TourLinkRow[] = [];
  const changes: TourChangeRow[] = [];
  let editionsCreated = 0;
  let editionsEnriched = 0;
  const editionWrites: CommitSummary['editionWrites'] = [];

  const festival = input.kind === 'festival';
  const reason = `${festival ? 'Festival' : 'Tour'} import ${batchId}`;
  // Festival upload: editions made in this round, by file line, so a later row of the same edition can join it.
  const madeByLine = new Map<number, string>();

  // The series exists before any row points at it.
  let seriesRecord = await store.getSeries(seriesSlug);
  if (!seriesRecord) {
    seriesRecord = { slug: seriesSlug, name: target.name, kind: festival ? 'festival' : 'tour' };
    await store.upsertSeries(seriesRecord);
  }

  // Owner-confirmed name answers: save aliases when asked, so the next import maps on its own.
  const aliasesToSave: Record<string, string> = {};
  for (const [k, answer] of Object.entries(input.decisions.names ?? {})) {
    if (k.startsWith('artist|') && answer.mode === 'same' && answer.saveAlias) {
      aliasesToSave[k.slice('artist|'.length)] = answer.key;
    }
  }
  if (Object.keys(aliasesToSave).length > 0) {
    // A name that is itself a stored artist with a different ID never becomes another artist's alias.
    const ids = await loadArtistIds(store, [...Object.keys(aliasesToSave), ...Object.values(aliasesToSave)]);
    for (const [alias, key] of Object.entries(aliasesToSave)) {
      if (differentIdsReason(ids.get(alias), ids.get(key))) delete aliasesToSave[alias];
    }
    if (Object.keys(aliasesToSave).length > 0) await store.putAliases(aliasesToSave);
  }

  const wanted = input.lines ? new Set(input.lines) : null;
  const rowsByLine = new Map<number, TourRow>(parsed.rows.map((r) => [r.line, r] as const));
  const linkByLine = new Map<number, TourLinkRow>();

  // Pre-pass: every artist this chunk names gets its key and its row before any edition points at it.
  for (const raw of dry.rows) {
    const d = resolveSameEvent(raw, input.decisions.picks?.[raw.line]);
    if (wanted && !wanted.has(d.line)) continue;
    const row = rowsByLine.get(d.line);
    if (!row || d.outcome === 'invalid_row') continue;
    for (const name of [...row.headlinerSets.flat(), ...row.lineupActs]) resolveArtist(name, input, created);
  }
  for (const a of input.primaryArtists) resolveArtist(a.name, input, created);
  if (created.size > 0) {
    await store.ensureArtists([...created].map(([key, name]) => ({ key, name })));
  }

  const budget = currentBudget();
  if (budget) budget.hold = (budget.hold ?? 0) + FINAL_COST;
  const pendingLines: number[] = [];
  let rowCost = ROW_COST_GUESS;
  let out = false;

  for (const d of dry.rows) {
    if (wanted && !wanted.has(d.line)) continue;
    // Once the budget is short, the rest of this chunk waits for the next round. A collapsed row whose first row was
    // saved in this round still goes now (it writes nothing), because its weekend can only join a link made here.
    const joinsSavedRow = !festival && d.outcome === 'collapse_festival_duplicate' && linkByLine.has(d.collapsedIntoLine ?? -1);
    if (out && !joinsSavedRow) {
      if (d.outcome !== 'invalid_row') pendingLines.push(d.line);
      continue;
    }
    const writes =
      d.outcome === 'enrich_existing_edition' || d.outcome === 'create_edition_and_link' ||
      (festival && d.outcome === 'collapse_festival_duplicate');
    if (writes && budgetLeft() < rowCost) {
      out = true;
      pendingLines.push(d.line);
      continue;
    }
    const usedBefore = budget?.used ?? 0;
    try {
      if (d.outcome === 'invalid_row') {
        skipped.push({ line: d.line, reason: d.reason ?? 'invalid row' });
        continue;
      }
      const row = rowsByLine.get(d.line);
      if (!row) {
        skipped.push({ line: d.line, reason: 'row not found in the file' });
        continue;
      }

      // Resolve which edition this row means, when the owner must choose.
      let editionId = d.editionId;
      if (!editionId && d.candidateEditionIds && d.candidateEditionIds.length > 0) {
        const pick = input.decisions.picks?.[d.line];
        if (!pick || !d.candidateEditionIds.includes(pick)) {
          skipped.push({ line: d.line, reason: 'Pick one of the matching editions first.' });
          continue;
        }
        editionId = pick;
      }

      const base = {
        id: randomUUID(),
        series_slug: seriesSlug,
        edition_id: null as string | null,
        stop_type: row.stopType,
        leg_name: row.legName || null,
        weekends: d.weekend !== undefined ? [d.weekend] : [],
        placeholder_date: null as string | null,
        placeholder_end_date: null as string | null,
        placeholder_event_name: null as string | null,
        placeholder_city: null as string | null,
        placeholder_region: null as string | null,
        placeholder_country: null as string | null,
        placeholder_key: null as string | null,
        status: row.status,
        source_url: row.sourceUrl || null,
        notes: row.notes || null,
        needs_location_review: row.needsLocationReview,
        import_batch_id: batchId,
        created_at: now,
      };

      if (d.outcome === 'create_festival_placeholder') {
        links.push({
          ...base,
          placeholder_date: row.date,
          placeholder_end_date: row.endDate,
          placeholder_event_name: row.eventName,
          placeholder_city: row.city || null,
          placeholder_region: row.region || null,
          placeholder_country: row.country || null,
          placeholder_key: d.placeholderKey ?? null,
        });
        linkByLine.set(d.line, links[links.length - 1]);
        committedLines.push(d.line);
        continue;
      }

      if (festival && (d.outcome === 'collapse_festival_duplicate' || d.outcome === 'enrich_existing_edition')) {
        // One more row of an edition: its blank fields, acts and weekend join that edition. No tour link.
        const targetId = d.outcome === 'collapse_festival_duplicate'
          ? d.editionId ?? madeByLine.get(d.collapsedIntoLine ?? -1)
          : editionId;
        if (!targetId) {
          if (d.outcome === 'collapse_festival_duplicate') pendingLines.push(d.line);
          else skipped.push({ line: d.line, reason: 'Pick one of the matching editions first.' });
          continue;
        }
        const current = await store.getEdition(targetId);
        if (!current) {
          skipped.push({ line: d.line, reason: 'The matching edition is gone.' });
          continue;
        }
        let next: Edition = { ...current, updatedAt: now, ...(current.status === 'provisional' ? { status: 'verified' as const } : {}) };
        if (d.seriesChoice) {
          const move = input.decisions.moves?.[d.line];
          if (!move) {
            skipped.push({ line: d.line, reason: 'Choose whether to move this edition into the festival or link only.' });
            continue;
          }
          if (move === 'move') next = { ...next, seriesSlug, seriesName: target.name, seriesKind: 'festival' };
        }
        if (!next.venue && row.venue) next.venue = row.venue;
        if (!next.city && row.city) next.city = row.city;
        if (!next.region && row.region) next.region = row.region;
        if (!next.country && row.country) next.country = row.country;
        // A whole-edition row (no weekend) fills a blank end date.
        if (!next.endDate && row.endDate && d.weekend === undefined) next.endDate = row.endDate;
        const weekends = addWeekends(next.weekends, weekendOf(row, d.weekend));
        if (weekends) next = { ...next, weekends };
        const have = new Set((next.performances ?? []).map((p) => p.artistKey));
        const added = actsOf(row, input, created).filter((a) => !have.has(a.artistKey));
        next = { ...next, performances: [...(next.performances ?? []), ...added] };
        const w = await writeEdition(store, { edition: next, actor, reason });
        if (w.changed) {
          editionsEnriched++;
          editionWrites.push({ editionId: targetId, changeId: w.change?.id ?? null, created: false, addedActs: added.map((a) => a.artistKey) });
        }
        madeByLine.set(d.line, targetId);
        committedLines.push(d.line);
        continue;
      }

      if (d.outcome === 'collapse_festival_duplicate') {
        // Same night as an earlier row in this file: its weekend joins that link. No second link.
        const first = linkByLine.get(d.collapsedIntoLine ?? -1);
        if (first && d.weekend !== undefined && !first.weekends.includes(d.weekend)) {
          first.weekends = [...first.weekends, d.weekend].sort((a, b) => a - b);
        }
        committedLines.push(d.line);
        continue;
      }

      if (d.outcome === 'link_existing_festival') {
        if (!editionId) {
          skipped.push({ line: d.line, reason: 'Pick one of the matching editions first.' });
          continue;
        }
        const link = { ...base, edition_id: editionId };
        links.push(link);
        linkByLine.set(d.line, link);
        committedLines.push(d.line);
        continue;
      }

      if (d.outcome === 'enrich_existing_edition') {
        if (!editionId) {
          skipped.push({ line: d.line, reason: 'Pick one of the matching editions first.' });
          continue;
        }
        const current = await store.getEdition(editionId);
        if (!current) {
          skipped.push({ line: d.line, reason: 'The matching edition is gone.' });
          continue;
        }
        // D1: the owner reviewed this row, so a provisional night becomes verified. Verified stays; a draft is never matched.
        let next: Edition = { ...current, updatedAt: now, ...(current.status === 'provisional' ? { status: 'verified' as const } : {}) };
        if (d.seriesChoice) {
          const move = input.decisions.moves?.[d.line];
          if (!move) {
            skipped.push({ line: d.line, reason: 'Choose whether to move this night into the tour or link only.' });
            continue;
          }
          if (move === 'move') next = { ...next, seriesSlug, seriesName: target.name };
        }
        // Blank fields only. Owner values are never overwritten.
        if (!next.venue && row.venue) next.venue = row.venue;
        if (!next.city && row.city) next.city = row.city;
        if (!next.region && row.region) next.region = row.region;
        if (!next.country && row.country) next.country = row.country;
        // Acts the edition does not have yet are added, marked with the owner's curation source.
        const have = new Set((next.performances ?? []).map((p) => p.artistKey));
        const added = actsOf(row, input, created).filter((a) => !have.has(a.artistKey));
        next = { ...next, performances: [...(next.performances ?? []), ...added] };
        const w = await writeEdition(store, {
          edition: next,
          actor,
          reason,
          before: current,
        });
        if (w.changed) {
          editionsEnriched++;
          editionWrites.push({ editionId, changeId: w.change?.id ?? null, created: false, addedActs: added.map((a) => a.artistKey) });
        }
        const link = { ...base, edition_id: editionId };
        links.push(link);
        linkByLine.set(d.line, link);
        committedLines.push(d.line);
        continue;
      }

      if (d.outcome === 'create_edition_and_link') {
        const acts = actsOf(row, input, created);
        const name = festival
          ? row.eventName ?? `${target.name} ${row.date.slice(0, 4)}`
          : row.eventName ?? tourNightName(seriesRecord, { city: row.city, venue: row.venue });
        let venueRow: Awaited<ReturnType<LineupStore['upsertVenue']>> | null = null;
        if (row.venue) {
          const vKey = `${normalizeName(row.venue)}|${row.city}|${row.region}|${row.country}`;
          venueRow = venueUpserts.get(vKey) ?? null;
          if (!venueRow) {
            venueRow = await resolveVenue(store, {
              name: row.venue,
              city: row.city || undefined,
              region: row.region || undefined,
              country: row.country || undefined,
            });
            venueUpserts.set(vKey, venueRow);
          }
        }
        const subjectKey = acts[0]?.artistKey;
        const id = randomUUID();
        let key = `${seriesSlug}/${row.date}/${subjectKey ?? 'none'}/${normalizeName(row.venue || 'venue')}`;
        if (await store.getEditionByKey(key)) key = `${key}-${id.slice(0, 8)}`;
        const edition: Edition = {
          id,
          key,
          seriesSlug,
          seriesName: target.name,
          ...(festival ? { seriesKind: 'festival' as const, weekends: weekendOf(row, d.weekend) } : {}),
          year: Number(row.date.slice(0, 4)),
          name,
          startDate: row.date,
          ...(row.endDate ? { endDate: row.endDate } : {}),
          ...(row.venue ? { venue: row.venue } : {}),
          ...(row.city ? { city: row.city } : {}),
          ...(row.region ? { region: row.region } : {}),
          ...(row.country ? { country: row.country } : {}),
          status: 'verified', // D1: the owner reviewed the list, so a new night is the owner's word
          ...(venueRow ? { venueId: venueRow.id } : {}),
          ...(subjectKey && !festival ? { subjectKey } : {}),
          performances: acts,
          updatedAt: now,
        };
        const w = await writeEdition(store, { edition, actor, reason, before: null });
        editionsCreated++;
        editionWrites.push({ editionId: id, changeId: w.change?.id ?? null, created: true, addedActs: [] });
        if (festival) {
          madeByLine.set(d.line, id);
          committedLines.push(d.line);
          continue;
        }
        const link = { ...base, edition_id: id };
        links.push(link);
        linkByLine.set(d.line, link);
        committedLines.push(d.line);
        continue;
      }

      skipped.push({ line: d.line, reason: `Unknown outcome ${d.outcome}` });
    } catch (err) {
      if (!isBudgetError(err)) throw err;
      // Ran out inside the row: it goes back to pending. A night it already saved is matched again next round.
      out = true;
      pendingLines.push(d.line);
      continue;
    } finally {
      if (writes && budget) rowCost = Math.max(rowCost, budget.used - usedBefore);
    }
  }

  // Credits: the owner's primary artists, with the role they chose. Never read from list order.
  const artists: SeriesArtistRow[] = (festival ? [] : input.primaryArtists).map((a) => ({
    series_slug: seriesSlug,
    artist_key: resolveArtist(a.name, input, created),
    role: a.role,
    leg_name: '',
  }));
  const batch: TourBatchRow = {
    id: batchId,
    series_slug: seriesSlug,
    actor,
    filename: input.filename,
    row_count: parsed.rows.length,
    summary: {
      links: links.length,
      artists: artists.length,
      editions_created: editionsCreated,
      editions_enriched: editionsEnriched,
      skipped: skipped.length,
    },
    created_at: now,
  };

  for (const l of links) {
    changes.push({
      id: randomUUID(),
      table_name: 'tour_edition_links',
      row_key: { id: l.id },
      old_value: null,
      new_value: l as unknown as Record<string, unknown>,
      actor,
      reason: `Tour import ${batchId}`,
      import_batch_id: batchId,
      undone_at: null,
      created_at: now,
    });
  }
  for (const a of artists) {
    changes.push({
      id: randomUUID(),
      table_name: 'series_artists',
      row_key: { series_slug: a.series_slug, artist_key: a.artist_key, leg_name: a.leg_name },
      old_value: null,
      new_value: a as unknown as Record<string, unknown>,
      actor,
      reason: `Tour import ${batchId}`,
      import_batch_id: batchId,
      undone_at: null,
      created_at: now,
    });
  }

  if (budget) budget.hold = Math.max(0, (budget.hold ?? 0) - FINAL_COST);
  const counts = await store.commitTourBatch({ batch, links, artists, changes });
  return {
    batchId,
    seriesSlug,
    committedLines,
    pendingLines,
    skipped,
    counts: { ...counts, editionsCreated, editionsEnriched },
    editionWrites,
    createdArtists: [...created].map(([key, name]) => ({ key, name })),
  };
}

