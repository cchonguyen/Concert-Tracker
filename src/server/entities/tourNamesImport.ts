// Tour list upload (docs/specs/tour-names.md): one row per tour night with the tour's name and where it was read.
// Columns: edition_id, artist, tour_name, source_url, quote. A row is refused unless its quote holds the tour name
// word for word (after normalisation) and its source is a web link: tour names are never guessed.
// Apply moves each night into the tour's series (made when missing: kind tour, brand = artist, qualifier = tour)
// and names it "<tour> – <city>", each through writeEdition; series changes go through saveSeriesLogged. All undoable.
import { parseCsv } from '../../services/listImport';
import type { Edition, EditionHeader, SeriesRecord } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/normalizeName';
import { seriesSlugFor } from '../lineup/text';
import { writeEdition } from '../canon/editions';
import { WRITE_COST } from '../canon/venueFill';
import { currentBudget } from '../lineup/budget';
import { tourNightName, tourWords } from '../tours/nightName';
import { saveSeriesLogged } from './canonicalManage';

export const TOUR_LIST_ACTOR = 'system:tour-names';

export interface TourListRow {
  line: number;
  editionId: string;
  artist: string;
  tour: string;
  sourceUrl: string;
  quote: string;
}

export interface TourListParse {
  rows: TourListRow[];
  refused: Array<{ line: number; reason: string }>;
  error?: string;
}

const COLUMNS = ['edition_id', 'artist', 'tour_name', 'source_url', 'quote'] as const;

export function parseTourList(text: string): TourListParse {
  const table = parseCsv(text.replace(/^﻿/, ''));
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const at = Object.fromEntries(COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<(typeof COLUMNS)[number], number>;
  const missing = COLUMNS.filter((c) => at[c] < 0);
  if (missing.length) return { rows: [], refused: [], error: `The file needs these columns: ${missing.join(', ')}.` };
  const out: TourListParse = { rows: [], refused: [] };
  const seen = new Set<string>();
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (c: (typeof COLUMNS)[number]) => (cells[at[c]] ?? '').trim();
    if (cells.every((c) => !c.trim())) return;
    const row: TourListRow = { line, editionId: get('edition_id'), artist: get('artist'), tour: get('tour_name'), sourceUrl: get('source_url'), quote: get('quote') };
    if (!row.editionId || !row.artist || !row.tour) return out.refused.push({ line, reason: 'Needs an edition, an artist and a tour name.' });
    if (!/^https?:\/\/\S+$/i.test(row.sourceUrl)) return out.refused.push({ line, reason: 'Needs the web link the tour name was read from.' });
    const quote = ` ${normalizeName(row.quote)} `;
    if (!quote.includes(` ${normalizeName(row.tour)} `)) return out.refused.push({ line, reason: `The quote does not hold "${row.tour}" word for word.` });
    if (seen.has(row.editionId)) return out.refused.push({ line, reason: 'This night is already on an earlier line.' });
    seen.add(row.editionId);
    out.rows.push(row);
  });
  return out;
}

// The tour's series: one whose artist and tour words match, or (no brand) whose whole name is the tour.
export function findTourSeries(series: SeriesRecord[], artist: string, tour: string): SeriesRecord | undefined {
  const a = normalizeName(artist);
  const t = normalizeName(tour);
  const tours = series.filter((s) => s.kind === 'tour');
  return (
    tours.find((s) => normalizeName(s.brand ?? '') === a && normalizeName(tourWords(s)) === t) ??
    // No artist brand: a series whose brand is empty or only repeats its own name.
    tours.find((s) => (!s.brand?.trim() || normalizeName(s.brand) === normalizeName(s.name)) && normalizeName(s.name) === t) ??
    tours.find((s) => normalizeName(s.name) === normalizeName(`${artist} ${tour}`))
  );
}

// What the series should become: brand = artist, qualifier = tour in the source's own spelling.
export function wantedTourSeries(existing: SeriesRecord | undefined, slug: string, artist: string, tour: string): SeriesRecord {
  const base: SeriesRecord = existing ? { ...existing } : { slug, name: '', kind: 'tour' };
  const aliases = new Set(base.aliases ?? []);
  if (existing && normalizeName(existing.name) !== normalizeName(`${artist} ${tour}`)) aliases.add(existing.name);
  return {
    ...base,
    kind: 'tour',
    brand: artist,
    qualifier: tour,
    name: `${artist}: ${tour}`,
    ...(aliases.size ? { aliases: [...aliases] } : {}),
  };
}

export interface TourListPreviewGroup {
  artist: string;
  tour: string;
  seriesSlug: string;
  seriesName: string;
  isNew: boolean;
  rename?: { from: string; to: string };
  nights: Array<{ editionId: string; date?: string; from: string; to: string; fromSeries?: string; sourceUrl: string }>;
}

export interface TourListPreview {
  groups: TourListPreviewGroup[];
  refused: TourListParse['refused'];
  unknown: number[]; // lines whose edition is not in the archive
  // Series that hold nights now and would hold none after this upload: listed, never deleted.
  emptied: Array<{ slug: string; name: string }>;
  error?: string;
}

function freeSlug(series: SeriesRecord[], artist: string, tour: string): string {
  const taken = new Set(series.map((s) => s.slug));
  for (const candidate of [seriesSlugFor(tour), seriesSlugFor(`${artist} ${tour}`)]) if (!taken.has(candidate)) return candidate;
  let n = 2;
  while (taken.has(`${seriesSlugFor(`${artist} ${tour}`)}-${n}`)) n++;
  return `${seriesSlugFor(`${artist} ${tour}`)}-${n}`;
}

export function planTourList(parsed: TourListParse, series: SeriesRecord[], headers: EditionHeader[]): TourListPreview {
  const preview: TourListPreview = { groups: [], refused: parsed.refused, unknown: [], emptied: [], ...(parsed.error ? { error: parsed.error } : {}) };
  const byId = new Map(headers.map((h) => [h.id, h]));
  const bySlug = new Map(series.map((s) => [s.slug, s]));
  const pool = [...series];
  const groups = new Map<string, TourListPreviewGroup>();
  const moving = new Map<string, number>();
  for (const row of parsed.rows) {
    const h = byId.get(row.editionId);
    if (!h) {
      preview.unknown.push(row.line);
      continue;
    }
    const key = `${normalizeName(row.artist)}|${normalizeName(row.tour)}`;
    let g = groups.get(key);
    if (!g) {
      // The night's own series first, when it already names this tour under any spelling.
      const own = h.seriesSlug ? bySlug.get(h.seriesSlug) : undefined;
      const ownFits = own?.kind === 'tour' && [own.name, tourWords(own), ...(own.aliases ?? [])].some((n) => normalizeName(n) === normalizeName(row.tour));
      const found = (ownFits ? own : undefined) ?? findTourSeries(pool, row.artist, row.tour);
      const slug = found?.slug ?? freeSlug(pool, row.artist, row.tour);
      const wanted = wantedTourSeries(found, slug, row.artist, row.tour);
      if (!found) pool.push(wanted);
      g = {
        artist: row.artist,
        tour: row.tour,
        seriesSlug: slug,
        seriesName: wanted.name,
        isNew: !found,
        ...(found && found.name !== wanted.name ? { rename: { from: found.name, to: wanted.name } } : {}),
        nights: [],
      };
      groups.set(key, g);
    }
    const to = tourNightName({ name: g.seriesName, brand: row.artist, qualifier: row.tour }, h);
    const fromSeries = h.seriesSlug && h.seriesSlug !== g.seriesSlug ? bySlug.get(h.seriesSlug)?.name ?? h.seriesSlug : undefined;
    g.nights.push({ editionId: h.id, ...(h.startDate ? { date: h.startDate } : {}), from: h.name, to, ...(fromSeries ? { fromSeries } : {}), sourceUrl: row.sourceUrl });
    if (h.seriesSlug && h.seriesSlug !== g.seriesSlug) moving.set(h.seriesSlug, (moving.get(h.seriesSlug) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  for (const h of headers) if (h.seriesSlug) counts.set(h.seriesSlug, (counts.get(h.seriesSlug) ?? 0) + 1);
  for (const [slug, n] of moving) if (counts.get(slug) === n) preview.emptied.push({ slug, name: bySlug.get(slug)?.name ?? slug });
  preview.groups = [...groups.values()].sort((a, b) => a.artist.localeCompare(b.artist) || a.tour.localeCompare(b.tour));
  for (const g of preview.groups) g.nights.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return preview;
}

// Store calls: series 1, headers 1.
export async function previewTourList(store: LineupStore, text: string): Promise<TourListPreview> {
  const parsed = parseTourList(text);
  if (parsed.error) return { groups: [], refused: [], unknown: [], emptied: [], error: parsed.error };
  const [series, headers] = await Promise.all([store.listSeries({ limit: 1000 }), store.listEditionHeaders({ limit: 1000 })]);
  return planTourList(parsed, series, headers);
}

const budgetLeft = () => {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
};
// Per night: its edition read and logged write. Per series change: a history entry and the save.
const NIGHT_COST = 1 + WRITE_COST;
const SERIES_COST = 3;

export interface TourListApplyResult {
  moved: Array<{ editionId: string; seriesSlug: string; to: string; changeId: string | null }>;
  seriesChanged: Array<{ slug: string; name: string; historyId: string | null }>;
  // Lines not reached inside this request's budget: send them again.
  leftLines: number[];
  refused: TourListParse['refused'];
}

export async function applyTourList(store: LineupStore, text: string): Promise<TourListApplyResult> {
  const preview = await previewTourList(store, text);
  const result: TourListApplyResult = { moved: [], seriesChanged: [], leftLines: [], refused: preview.refused };
  if (preview.error) throw new Error(preview.error);
  const lineOf = new Map(parseTourList(text).rows.map((r) => [r.editionId, r.line]));
  for (const g of preview.groups) {
    let seriesReady = false;
    for (const night of g.nights) {
      const needSeries = !seriesReady && (g.isNew || g.rename) ? SERIES_COST : 0;
      if (budgetLeft() < NIGHT_COST + needSeries) {
        result.leftLines.push(lineOf.get(night.editionId)!);
        continue;
      }
      if (!seriesReady) {
        const existing = g.isNew ? undefined : (await store.getSeries(g.seriesSlug)) ?? undefined;
        const wanted = wantedTourSeries(existing, g.seriesSlug, g.artist, g.tour);
        if (!existing) {
          await store.upsertSeries(wanted);
          result.seriesChanged.push({ slug: wanted.slug, name: wanted.name, historyId: null });
        } else if (existing.name !== wanted.name || existing.brand !== wanted.brand || existing.qualifier !== wanted.qualifier) {
          const entry = await saveSeriesLogged(store, existing, wanted);
          result.seriesChanged.push({ slug: wanted.slug, name: wanted.name, historyId: entry?.id ?? null });
        }
        seriesReady = true;
      }
      const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
      const raw = headerOnly ? await store.getEditionHeader!(night.editionId) : await store.getEdition(night.editionId);
      const full: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
      if (!full) continue;
      if (full.seriesSlug === g.seriesSlug && full.name === night.to) continue;
      const w = await writeEdition(store, {
        edition: { ...full, seriesSlug: g.seriesSlug, seriesName: g.seriesName, name: night.to, updatedAt: new Date().toISOString() },
        before: full,
        ...(headerOnly ? { headerOnly: true } : {}),
        actor: TOUR_LIST_ACTOR,
        reason: `tour name "${g.tour}" from ${night.sourceUrl} (Tour names)`,
      });
      result.moved.push({ editionId: full.id, seriesSlug: g.seriesSlug, to: night.to, changeId: w.change?.id ?? null });
    }
  }
  return result;
}
