// Festival import dry run (docs/specs/festivals-import.md, "Matching", "Fill empty only, and conflicts", "Routes").
// Reads only. Writes nothing. Each group runs the festival-mode tour dry run (src/server/tours/dryRun.ts) against
// its matched or new series. Ambiguous series are reported as a choice and their rows are not run.
import type { EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import type { BrandStore } from '../brands/store';
import { normalizeName } from '../lineup/normalizeName';
import { seriesSlugFor } from '../lineup/text';
import { parseTourCsv, type TourRow, type TourRowError, type TourWarning } from '../tours/csv';
import {
  dryRunTourImport,
  dryRunReads,
  tourCatalogFor,
  type DryRunOutcome,
  type DryRunRow,
  type DryRunWarning,
  type SeriesTarget,
  type TourCatalog,
} from '../tours/dryRun';
import { groupFestivalRows, type FestivalGroupWarning } from './group';
import {
  planFestivalMatches,
  type EntityMatch,
  type FestivalCatalog,
  type FestivalConflict,
  type FestivalFill,
  type NewBrand,
  type SeriesMatch,
} from './match';

// An edition's start date, end date or venue that differs from the file's row. Both sides are non-blank.
// Archive value is kept by default; the owner can tick the file value.
export type EditionConflict = {
  line: number;
  editionId: string;
  field: 'startDate' | 'endDate' | 'venue';
  archiveValue: string;
  fileValue: string;
};

export type FestivalGroupResult = {
  key: string;
  festivalName: string;
  city: string;
  // The organizer cell as typed, its organizers once split, and one match per organizer (same order).
  organizer: string | null;
  organizers: string[];
  brand: string | null;
  organizerMatches: EntityMatch[];
  brandMatch: EntityMatch | null;
  // Series match from planFestivalMatches. Ambiguous groups keep their slugs here and run no rows.
  series: SeriesMatch | null;
  // Existing series slug the rows ran against, or null for a new series (or an ambiguous one).
  targetSeriesSlug: string | null;
  // Slug a new series would get (seriesSlugFor of the typed name). Null for existing and ambiguous series.
  newSeriesSlug: string | null;
  seriesName: string;
  skipped: boolean;
  fills: FestivalFill[];
  conflicts: Array<FestivalConflict | EditionConflict>;
  warnings: Array<FestivalGroupWarning | DryRunWarning>;
  rows: DryRunRow[];
  counts: Record<DryRunOutcome, number>;
  newArtists: string[];
  newVenues: string[];
};

export type FestivalDryRunResult = {
  groups: FestivalGroupResult[];
  // Rows the parser rejected. Reported, never imported.
  invalid: TourRowError[];
  newOrganizations: string[];
  newBrands: NewBrand[];
  totals: {
    groups: number;
    skippedGroups: number;
    rows: number;
    invalid: number;
    conflicts: number;
    counts: Record<DryRunOutcome, number>;
  };
};

export type FestivalDryRunOptions = {
  skipVenueCheck?: boolean;
  // Rows outside these file lines are classified as context only (the commit's chunk).
  onlyLines?: Set<number>;
  // A catalog already read by the caller, so the commit reads it once.
  tourCatalog?: TourCatalog;
  // Where organizers live. Brands point at the shared records, so the app passes the shared store here while `store`
  // is the request's own (a member store keeps its own organizations). Defaults to `store`.
  organizations?: LineupStore;
};

const emptyCounts = (): Record<DryRunOutcome, number> => ({
  create_edition_and_link: 0,
  enrich_existing_edition: 0,
  link_existing_festival: 0,
  collapse_festival_duplicate: 0,
  create_festival_placeholder: 0,
  invalid_row: 0,
});

const blank = (v: string | null | undefined): boolean => v === null || v === undefined || v.trim() === '';

// Reads the organizations (entities of kind organization), brands and festival series the match plan needs.
// Brands and the series-to-brand links come from the brand store; everything else from the lineup store.
async function readFestivalCatalog(
  store: LineupStore,
  brands: BrandStore,
  organizations: LineupStore = store,
): Promise<{ catalog: FestivalCatalog; seriesNames: Map<string, string> }> {
  // Organizations only, and festival series without edition counts: a save request repeats this read, and every
  // record or count it does not need costs CPU and rows on the free plan.
  const [entities, entityAliases, brandRows, links, series] = await Promise.all([
    organizations.listEntities({ kind: 'organization' }),
    organizations.listEntityAliases({ kind: 'organization' }),
    brands.listBrands(),
    brands.listSeriesLinks(),
    store.listFestivalSeries ? store.listFestivalSeries() : store.listSeries({ limit: 5000 }),
  ]);
  const orgAliases = new Map<string, string[]>();
  for (const a of entityAliases) {
    if (a.kind !== 'organization') continue;
    orgAliases.set(a.entityId, [...(orgAliases.get(a.entityId) ?? []), a.aliasNormalized]);
  }
  const brandIdBySlug = new Map(links.map((l) => [l.slug, l.brandId]));
  return {
    catalog: {
      organizations: entities
        .filter((e) => e.kind === 'organization')
        .map((e) => ({ id: e.id, name: e.name, aliases: orgAliases.get(e.id) ?? [] })),
      brands: brandRows.map((b) => ({ id: b.id, name: b.name, aliases: b.aliases, organizationIds: [...b.organizationIds] })),
      series: series.map((s) => ({
        slug: s.slug,
        name: s.name,
        kind: s.kind,
        aliases: s.aliases ?? [],
        brandId: brandIdBySlug.get(s.slug) ?? null,
        city: s.city ?? null,
        region: s.region ?? null,
        country: s.country ?? null,
      })),
    },
    seriesNames: new Map(series.map((s) => [s.slug, s.name])),
  };
}

// Edition conflicts and fills for one row against the edition it matched. Blank archive fields are fills.
function editionDiffs(line: number, header: EditionHeader, row: TourRow): { conflicts: EditionConflict[]; fillEndDate: boolean } {
  const conflicts: EditionConflict[] = [];
  const base = { line, editionId: header.id };
  // A "Weekend N" row is compared with that weekend's dates, not the whole edition's. A weekend the edition does
  // not list yet is added, not a conflict.
  const weekend = row.weekend === undefined ? undefined : header.weekends?.find((w) => w.weekend === row.weekend);
  const start = row.weekend === undefined ? header.startDate : weekend?.startDate;
  const end = row.weekend === undefined ? header.endDate : weekend?.endDate;
  if (!blank(start) && start !== row.date) {
    conflicts.push({ ...base, field: 'startDate', archiveValue: start as string, fileValue: row.date });
  }
  if (!blank(end) && !blank(row.endDate) && end !== row.endDate) {
    conflicts.push({ ...base, field: 'endDate', archiveValue: end as string, fileValue: row.endDate as string });
  }
  if (!blank(header.venue) && !blank(row.venue) && normalizeName(header.venue as string) !== normalizeName(row.venue)) {
    conflicts.push({ ...base, field: 'venue', archiveValue: header.venue as string, fileValue: row.venue });
  }
  return { conflicts, fillEndDate: row.weekend === undefined && blank(header.endDate) && !blank(row.endDate) };
}

// Runs the festival-mode dry run once per group. Groups with an ambiguous series are reported and skipped.
export async function dryRunFestivals(
  store: LineupStore,
  brands: BrandStore,
  csvText: string,
  options: FestivalDryRunOptions = {},
): Promise<FestivalDryRunResult> {
  const parsed = parseTourCsv(csvText, undefined, 'festival');
  const groups = groupFestivalRows(parsed.rows);
  const { catalog, seriesNames } = await readFestivalCatalog(store, brands, options.organizations);
  const plan = planFestivalMatches(groups, catalog);
  const baseCatalog = options.tourCatalog ?? (await tourCatalogFor(store));
  // One read of venues and editions for the whole file, shared by every group: a read per group ran a file of many
  // festivals past the Worker's subrequest limit.
  const scopeRows = parsed.rows.filter((r) => !options.onlyLines || options.onlyLines.has(r.line));
  const reads = dryRunReads(baseCatalog.store, baseCatalog, scopeRows);
  await reads.prefetch();
  const tourCatalog = { ...baseCatalog, store: reads.store };
  const editionById = new Map(tourCatalog.editions.map((e) => [e.id, e] as const));

  const totalCounts = emptyCounts();
  let totalConflicts = 0;
  let totalRows = 0;
  let skippedGroups = 0;
  const results: FestivalGroupResult[] = [];

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    // A save names its rows: festivals with none of them are not compared at all (CPU on the free plan).
    if (options.onlyLines && !group.rows.some((r) => options.onlyLines!.has(r.line))) continue;
    const gp = plan.groups[i];
    const series = gp.series;
    const lines = new Set(group.rows.map((r) => r.line));
    const groupWarnings: Array<FestivalGroupWarning | DryRunWarning> = [...group.warnings];
    const tourWarnings: TourWarning[] = parsed.warnings.filter((w) =>
      'line' in w ? lines.has(w.line) : w.lines.some((l) => lines.has(l)));

    const head = {
      key: group.key,
      festivalName: group.festivalName,
      city: group.city,
      organizer: group.organizer,
      organizers: group.organizers,
      brand: group.brand,
      organizerMatches: gp.organizers,
      brandMatch: gp.brand,
      series,
      fills: gp.fills,
    };

    if (series?.kind === 'ambiguous') {
      skippedGroups++;
      results.push({
        ...head,
        targetSeriesSlug: null,
        newSeriesSlug: null,
        seriesName: group.festivalName,
        skipped: true,
        conflicts: [...gp.conflicts],
        warnings: groupWarnings,
        rows: [],
        counts: emptyCounts(),
        newArtists: [],
        newVenues: [],
      });
      continue;
    }

    // Existing series: its slug and name. New series: no slug yet, so no edition of another series counts as "own".
    const targetSeriesSlug = series?.kind === 'existing' ? series.slug : null;
    const seriesName = targetSeriesSlug !== null ? seriesNames.get(targetSeriesSlug) ?? group.festivalName : group.festivalName;
    const target: SeriesTarget = { slug: targetSeriesSlug, name: seriesName };

    const dry = await dryRunTourImport(
      { columns: parsed.columns, rows: group.rows, errors: [], warnings: tourWarnings },
      target,
      tourCatalog,
      { kind: 'festival', skipVenueCheck: options.skipVenueCheck, onlyLines: options.onlyLines, prefetched: true, skipActCounts: true },
    );

    const conflicts: Array<FestivalConflict | EditionConflict> = [...gp.conflicts];
    const seen = new Set<string>();
    for (const row of dry.rows) {
      // A collapsed row is another day or weekend of an edition already compared, so it is not compared again.
      if (!row.editionId || row.outcome === 'collapse_festival_duplicate') continue;
      const header = editionById.get(row.editionId);
      const fileRow = group.rows.find((r) => r.line === row.line);
      if (!header || !fileRow) continue;
      const diff = editionDiffs(row.line, header, fileRow);
      for (const c of diff.conflicts) {
        const k = `${c.editionId}|${c.field}`;
        if (seen.has(k)) continue;
        seen.add(k);
        conflicts.push(c);
      }
      if (diff.fillEndDate) row.blankFieldsToFill = [...(row.blankFieldsToFill ?? []), 'endDate'];
    }

    for (const [outcome, n] of Object.entries(dry.counts) as [DryRunOutcome, number][]) {
      totalCounts[outcome] += n;
    }
    totalRows += dry.rows.length;
    totalConflicts += conflicts.length - gp.conflicts.length;

    results.push({
      ...head,
      targetSeriesSlug,
      newSeriesSlug: targetSeriesSlug === null && series?.kind === 'new' ? seriesSlugFor(group.festivalName) : null,
      seriesName,
      skipped: false,
      conflicts,
      warnings: [...groupWarnings, ...dry.warnings],
      rows: dry.rows,
      counts: dry.counts,
      newArtists: dry.newArtists,
      newVenues: dry.newVenues,
    });
  }

  // Act counts for every candidate edition in one read, only in the owner's check. If it fails the counts stay blank.
  const candidates = results.flatMap((g) => g.rows.flatMap((r) => r.candidates ?? []));
  if (!options.skipVenueCheck && candidates.length > 0) {
    try {
      const ids = [...new Set(candidates.map((c) => c.id))];
      const counts = new Map<string, number>(ids.map((id) => [id, 0] as const));
      for (const ref of await store.listEditionArtistRefs({ editionIds: ids })) {
        counts.set(ref.editionId, (counts.get(ref.editionId) ?? 0) + 1);
      }
      for (const c of candidates) c.acts = counts.get(c.id) ?? null;
    } catch {
      // Counts stay blank.
    }
  }

  totalCounts.invalid_row += parsed.errors.length;
  return {
    groups: results,
    invalid: parsed.errors.map((e) => ({ line: e.line, reason: e.reason })),
    newOrganizations: plan.newOrganizations,
    newBrands: plan.newBrands,
    totals: {
      groups: results.length,
      skippedGroups,
      rows: totalRows,
      invalid: parsed.errors.length,
      conflicts: totalConflicts,
      counts: totalCounts,
    },
  };
}
