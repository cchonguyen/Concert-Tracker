// Tour import dry run (docs/specs/tour-ingestion-v1.md, "Dry run"). Reads only. Changes nothing.
// Each parsed row gets one outcome. Edition matching reuses matchEdition (src/server/canon/match.ts) and
// editionCoversDate; names map by exact or alias first, then show as a check list at 0.60 similarity, else new.
import type { CanonicalVenue, Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/normalizeName';
import { editionCoversDate, matchEdition } from '../canon/match';
import type { ParsedTour, TourRow, TourWarning } from './csv';
import { SIMILAR_NAME_THRESHOLD, trigramSimilarity } from './names';

export type DryRunOutcome =
  | 'create_edition_and_link'
  | 'enrich_existing_edition'
  | 'link_existing_festival'
  | 'collapse_festival_duplicate'
  | 'create_festival_placeholder'
  | 'invalid_row';

export type SeriesTarget = { slug: string | null; name: string };

export type TourCatalog = {
  // Store is passed to matchEdition and findVenueByAlias. Read only.
  store: LineupStore;
  editions: EditionHeader[];
  venues: CanonicalVenue[];
  artists: { key: string; name: string }[];
  // Alias (normalized) to artist key.
  artistAliases: Map<string, string>;
};

export type SeriesChoice = {
  currentSeriesSlug: string;
  currentSeriesName: string;
  targetSeriesSlug: string | null;
  targetSeriesName: string;
};

export type DryRunRow = {
  line: number;
  outcome: DryRunOutcome;
  reason?: string;
  editionId?: string;
  candidateEditionIds?: string[];
  blankFieldsToFill?: string[];
  // D4: set only when a matched edition belongs to another series. The owner picks "Move" or "Link only".
  seriesChoice?: SeriesChoice;
  collapsedIntoLine?: number;
  weekend?: number;
  placeholderKey?: string;
};

export type NameCheck = {
  kind: 'artist' | 'venue';
  typed: string;
  suggestions: { id: string; name: string; score: number }[];
  lines: number[];
};

export type DryRunWarning =
  | TourWarning
  | { kind: 'two_venue_records'; name: string; venueIds: string[] };

export type DryRunResult = {
  rows: DryRunRow[];
  counts: Record<DryRunOutcome, number>;
  nameChecks: NameCheck[];
  // Artist and venue names the import will create as typed.
  newArtists: string[];
  newVenues: string[];
  warnings: DryRunWarning[];
  errors: ParsedTour['errors'];
};

const emptyCounts = (): Record<DryRunOutcome, number> => ({
  create_edition_and_link: 0,
  enrich_existing_edition: 0,
  link_existing_festival: 0,
  collapse_festival_duplicate: 0,
  create_festival_placeholder: 0,
  invalid_row: 0,
});

const isFestival = (e: Pick<EditionHeader, 'seriesKind'>) => e.seriesKind !== 'tour';

const weekendOf = (legName: string): number | undefined => {
  const m = /weekend\s*(\d+)/i.exec(legName);
  return m ? Number(m[1]) : undefined;
};

// Date range overlap for a row, using the edition's weekends when it has them.
function rowCoversEdition(e: EditionHeader, row: TourRow): boolean {
  if (editionCoversDate(e, row.date).matched) return true;
  if (row.endDate) {
    let d = row.date;
    while (d <= row.endDate) {
      if (editionCoversDate(e, d).matched) return true;
      const next = new Date(`${d}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }
  }
  return false;
}

export function artistKeyOf(name: string, catalog: Pick<TourCatalog, 'artists' | 'artistAliases'>): string | null {
  const n = normalizeName(name);
  if (!n) return null;
  const alias = catalog.artistAliases.get(n);
  if (alias) return alias;
  const exact = catalog.artists.find((a) => normalizeName(a.name) === n || a.key === n);
  return exact ? exact.key : null;
}

export async function dryRunTourImport(
  parsed: ParsedTour,
  target: SeriesTarget,
  catalog: TourCatalog,
  // The commit classifies only its chunk: rows outside it skip the store lookups (venue alias, edition match), so
  // one request stays inside its call budget. Festival rows still classify in memory, so a collapse sees its first row.
  only?: ReadonlySet<number>,
): Promise<DryRunResult> {
  const counts = emptyCounts();
  const rows: DryRunRow[] = [];

  const targetSlugOrNull = target.slug;

  // Names: exact or alias maps on its own. 0.60 or more goes to the check list. Below that, the name is new.
  const nameChecks = new Map<string, NameCheck>();
  const newArtists = new Set<string>();
  const newVenues = new Set<string>();

  const artistCheck = (typed: string, line: number) => {
    if (artistKeyOf(typed, catalog)) return;
    const scored = catalog.artists
      .map((a) => ({ id: a.key, name: a.name, score: trigramSimilarity(typed, a.name) }))
      .filter((s) => s.score >= SIMILAR_NAME_THRESHOLD)
      .sort((x, y) => y.score - x.score)
      .slice(0, 3);
    if (scored.length > 0) {
      const key = `artist|${normalizeName(typed)}`;
      const existing = nameChecks.get(key);
      if (existing) existing.lines.push(line);
      else nameChecks.set(key, { kind: 'artist', typed, suggestions: scored, lines: [line] });
    } else {
      newArtists.add(typed);
    }
  };

  const aliasCache = new Map<string, Promise<{ id: string } | null>>();
  const venueMatch = async (typed: string): Promise<string | null> => {
    const norm = normalizeName(typed);
    if (!aliasCache.has(norm)) aliasCache.set(norm, catalog.store.findVenueByAlias(norm));
    const alias = await aliasCache.get(norm)!;
    if (alias) return alias.id;
    const exact = catalog.venues.find((v) => normalizeName(v.name) === normalizeName(typed));
    return exact ? exact.id : null;
  };

  const venueCheck = async (typed: string, line: number) => {
    if (await venueMatch(typed)) return;
    const scored = catalog.venues
      .map((v) => ({ id: v.id, name: v.name, score: trigramSimilarity(typed, v.name) }))
      .filter((s) => s.score >= SIMILAR_NAME_THRESHOLD)
      .sort((x, y) => y.score - x.score)
      .slice(0, 3);
    if (scored.length > 0) {
      const key = `venue|${normalizeName(typed)}`;
      const existing = nameChecks.get(key);
      if (existing) existing.lines.push(line);
      else nameChecks.set(key, { kind: 'venue', typed, suggestions: scored, lines: [line] });
    } else {
      newVenues.add(typed);
    }
  };

  const claimedFestival = new Map<string, number>();
  const placeholderFirst = new Map<string, number>();

  for (const row of parsed.rows) {
    const headlinerKey = artistKeyOf(row.headlinerSets.flat()[0] ?? '', catalog) ?? normalizeName(row.headlinerSets.flat()[0] ?? '');
    for (const act of row.headlinerSets.flat()) artistCheck(act, row.line);
    for (const act of row.lineupActs) artistCheck(act, row.line);
    const inChunk = !only || only.has(row.line);
    if (row.venue && inChunk) await venueCheck(row.venue, row.line);

    if (row.stopType === 'festival_slot') {
      const eventName = row.eventName ?? '';
      const eventNorm = normalizeName(eventName);
      const venueNorm = normalizeName(row.venue);
      const candidates = catalog.editions.filter((e) => {
        if (e.status === 'draft' || !isFestival(e)) return false;
        const nameHit =
          eventNorm !== '' &&
          (normalizeName(e.name) === eventNorm || trigramSimilarity(eventName, e.name) >= SIMILAR_NAME_THRESHOLD);
        const venueHit =
          venueNorm !== '' &&
          (normalizeName(e.venue ?? '') === venueNorm || trigramSimilarity(row.venue, e.venue ?? '') >= SIMILAR_NAME_THRESHOLD);
        // A name or venue match alone never links. The date must fall inside the edition.
        return (nameHit || venueHit) && rowCoversEdition(e, row);
      });
      if (candidates.length === 0) {
        const key = `${eventNorm}|${row.date}|${row.endDate ?? ''}`;
        const first = placeholderFirst.get(key);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', collapsedIntoLine: first, placeholderKey: key, reason: 'Same festival night as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          placeholderFirst.set(key, row.line);
          rows.push({ line: row.line, outcome: 'create_festival_placeholder', placeholderKey: key });
          counts.create_festival_placeholder++;
        }
        continue;
      }
      if (candidates.length === 1) {
        const hit = candidates[0];
        const first = claimedFestival.get(hit.id);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', editionId: hit.id, collapsedIntoLine: first, weekend: weekendOf(row.legName), reason: 'Same festival edition as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          claimedFestival.set(hit.id, row.line);
          rows.push({ line: row.line, outcome: 'link_existing_festival', editionId: hit.id, weekend: weekendOf(row.legName) });
          counts.link_existing_festival++;
        }
      } else {
        // Two or more festival editions fit. The owner picks one. Nothing is linked by guessing.
        rows.push({
          line: row.line,
          outcome: 'link_existing_festival',
          candidateEditionIds: candidates.map((c) => c.id),
          reason: 'More than one festival edition fits. Pick one.',
        });
        counts.link_existing_festival++;
      }
      continue;
    }

    // headline_stop, residency, support_slot: one occurrence, matched by date, venue and subject.
    if (!inChunk) continue;
    const match = await matchEdition(catalog.store, {
      startDate: row.date,
      venue: row.venue,
      subjectKey: headlinerKey,
    });
    if (match.kind === 'same') {
      const e: Edition = match.edition;
      const blank: string[] = [];
      if (!e.venue && row.venue) blank.push('venue');
      if (!e.city && row.city) blank.push('city');
      if (!e.region && row.region) blank.push('region');
      if (!e.country && row.country) blank.push('country');
      const currentSeries = e.seriesSlug;
      const row_: DryRunRow = {
        line: row.line,
        outcome: 'enrich_existing_edition',
        editionId: e.id,
        blankFieldsToFill: blank,
      };
      if (currentSeries && currentSeries !== targetSlugOrNull) {
        row_.seriesChoice = {
          currentSeriesSlug: currentSeries,
          currentSeriesName: e.seriesName ?? currentSeries,
          targetSeriesSlug: targetSlugOrNull,
          targetSeriesName: target.name,
        };
      }
      rows.push(row_);
      counts.enrich_existing_edition++;
    } else if (match.kind === 'ambiguous') {
      rows.push({
        line: row.line,
        outcome: 'enrich_existing_edition',
        candidateEditionIds: match.editions.map((e) => e.id),
        reason: 'More than one edition is on this date at this venue. Pick one.',
      });
      counts.enrich_existing_edition++;
    } else {
      rows.push({ line: row.line, outcome: 'create_edition_and_link' });
      counts.create_edition_and_link++;
    }
  }

  // Warnings: parse warnings pass through; two venue records for one typed name are flagged.
  const warnings: DryRunWarning[] = [...parsed.warnings];
  const seenVenueNames = new Set<string>();
  for (const row of parsed.rows) {
    if (!row.venue) continue;
    const key = normalizeName(row.venue);
    if (seenVenueNames.has(key)) continue;
    seenVenueNames.add(key);
    const same = catalog.venues.filter((v) => normalizeName(v.name) === key);
    if (same.length > 1) warnings.push({ kind: 'two_venue_records', name: row.venue, venueIds: same.map((v) => v.id) });
  }

  // Invalid rows come from the parser. They are reported, never imported.
  for (const err of parsed.errors) {
    rows.push({ line: err.line, outcome: 'invalid_row', reason: err.reason });
    counts.invalid_row++;
  }
  rows.sort((a, b) => a.line - b.line);

  return {
    rows,
    counts,
    nameChecks: [...nameChecks.values()],
    newArtists: [...newArtists],
    newVenues: [...newVenues],
    warnings,
    errors: parsed.errors,
  };
}
