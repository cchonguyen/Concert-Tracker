import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { parseTourCsv } from '../src/server/tours/csv.ts';
import { dryRunTourImport, type TourCatalog } from '../src/server/tours/dryRun.ts';
import { commitTourChunk, type CommitDecisions } from '../src/server/tours/commit.ts';

const fixture = (name: string) => readFileSync(`tests/fixtures/tours/${name}`, 'utf8');

async function freshStore(): Promise<FileLineupStore> {
  return new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'tour-commit-')));
}

async function catalogOf(store: FileLineupStore): Promise<TourCatalog> {
  const editions = await store.listEditionHeaders({ limit: 5000 });
  const venues = [] as TourCatalog['venues'];
  return { store: store as unknown as TourCatalog['store'], editions, venues, artists: [], artistAliases: new Map() };
}

async function runImport(
  store: FileLineupStore,
  csv: string,
  opts: {
    tourName: string;
    seriesSlug?: string | null;
    lines?: number[] | null;
    decisions?: CommitDecisions;
    batchId?: string;
    primaryArtists?: { name: string; role: 'headliner' | 'co_headliner' | 'leg_partner' }[];
  },
) {
  const parsed = parseTourCsv(csv, opts.tourName);
  const target = { slug: opts.seriesSlug ?? null, name: opts.tourName };
  const catalog = await catalogOf(store);
  const dry = await dryRunTourImport(parsed, target, catalog);
  return commitTourChunk({
    store: store as unknown as LineupStore,
    catalog,
    actor: 'owner:test',
    batchId: opts.batchId ?? '00000000-0000-4000-8000-000000000001',
    filename: 'test.csv',
    now: '2026-11-28T12:00:00.000Z',
    target,
    parsed,
    dry,
    lines: opts.lines ?? null,
    primaryArtists: opts.primaryArtists ?? [],
    decisions: opts.decisions ?? {},
  });
}

const ZEDD_PARK: Edition = {
  id: 'ed-park-2024',
  key: 'zedd-in-the-park/2024-09-06',
  seriesSlug: 'zedd-in-the-park',
  seriesKind: 'festival',
  year: 2024,
  name: 'Zedd in the Park 2024',
  startDate: '2024-09-06',
  endDate: '2024-09-07',
  venue: 'Los Angeles State Historic Park',
  city: 'Los Angeles',
  country: 'US',
  status: 'verified',
  updatedAt: '2024-01-01T00:00:00.000Z',
  performances: [],
};

test('Illenium: 11 nights create 11 editions and 11 links in the tour, and a re-upload adds nothing', async () => {
  const store = await freshStore();
  const csv = fixture('illenium-odyssey-at-sphere.csv');
  const first = await runImport(store, csv, { tourName: 'Odyssey at Sphere', seriesSlug: 'odyssey-at-sphere' });
  assert.equal(first.counts.editionsCreated, 11);
  assert.equal(first.counts.links, 11);
  assert.deepEqual(first.skipped, []);
  const links = await store.listTourLinks('odyssey-at-sphere');
  assert.equal(links.length, 11);
  assert.ok(links.every((l) => l.edition_id && l.stop_type === 'residency'));

  const second = await runImport(store, csv, {
    tourName: 'Odyssey at Sphere',
    seriesSlug: 'odyssey-at-sphere',
    batchId: '00000000-0000-4000-8000-000000000002',
  });
  assert.equal(second.counts.links, 0, 're-upload adds no links');
  assert.equal(second.counts.editionsCreated, 0, 're-upload creates no editions');
  assert.equal((await store.listTourLinks('odyssey-at-sphere')).length, 11);
});

test('every created edition is provisional, carries the curation source, and is in the tour series', async () => {
  const store = await freshStore();
  await runImport(store, fixture('illenium-odyssey-at-sphere.csv'), { tourName: 'Odyssey at Sphere', seriesSlug: 'odyssey-at-sphere' });
  const headers = await store.listEditionHeaders({ limit: 500 });
  assert.ok(headers.length >= 11);
  for (const h of headers) {
    assert.equal(h.status, 'provisional');
    assert.equal(h.seriesSlug, 'odyssey-at-sphere');
    const full = await store.getEdition(h.id);
    assert.ok(full);
    assert.ok(full.performances.length > 0);
    assert.ok(full.performances.every((p) => p.sources.some((s) => s.extractor === 'admin_curation')));
  }
});

test('Zedd: both park rows link to the festival edition once, the second is a collapse', async () => {
  const store = await freshStore();
  await store.upsertEdition(ZEDD_PARK);
  const result = await runImport(store, fixture('zedd-telos-tour.csv'), { tourName: 'Telos Tour', seriesSlug: 'telos-tour' });
  const parkLinks = (await store.listTourLinks('telos-tour')).filter((l) => l.edition_id === 'ed-park-2024');
  assert.equal(parkLinks.length, 1);
  assert.ok(result.counts.links > 0);
  // No second edition was made for the festival.
  const parkEditions = (await store.listEditionHeaders({ limit: 500 })).filter((e) => e.seriesKind === 'festival');
  assert.equal(parkEditions.length, 1);
});

test('D4: a night in another series waits for the owner, then moves or links as chosen', async () => {
  const csvLine = [
    'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
    'Max Styler 2026 World Tour,Fall,Max Styler,2026-10-03,Shrine Expo Hall,Los Angeles,CA,US,headline_stop,,,poster,',
  ].join('\n');
  const shrine: Edition = {
    id: 'ed-shrine',
    key: 'max-styler-2025/2026-10-03',
    seriesSlug: 'max-styler-2025',
    seriesName: 'Max Styler',
    seriesKind: 'festival',
    year: 2026,
    name: 'Max Styler at Shrine Expo Hall',
    startDate: '2026-10-03',
    venue: 'Shrine Expo Hall',
    status: 'provisional',
    subjectKey: 'max styler',
    updatedAt: '2026-01-01T00:00:00.000Z',
    performances: [],
  };

  const waiting = await freshStore();
  await waiting.upsertEdition(shrine);
  const undecided = await runImport(waiting, csvLine, { tourName: 'Max Styler 2026 World Tour', seriesSlug: 'max-styler-2026-world-tour' });
  assert.equal(undecided.committedLines.length, 0);
  assert.match(undecided.skipped[0].reason, /move this night/);

  const linked = await freshStore();
  await linked.upsertEdition({ ...shrine });
  await runImport(linked, csvLine, {
    tourName: 'Max Styler 2026 World Tour',
    seriesSlug: 'max-styler-2026-world-tour',
    decisions: { moves: { 2: 'link' } },
  });
  assert.equal((await linked.getEdition('ed-shrine'))?.seriesSlug, 'max-styler-2025');

  const moved = await freshStore();
  await moved.upsertEdition({ ...shrine });
  await runImport(moved, csvLine, {
    tourName: 'Max Styler 2026 World Tour',
    seriesSlug: 'max-styler-2026-world-tour',
    decisions: { moves: { 2: 'move' } },
  });
  assert.equal((await moved.getEdition('ed-shrine'))?.seriesSlug, 'max-styler-2026-world-tour');
});

test('a chunk commits only its own lines; the rest waits for the next chunk', async () => {
  const store = await freshStore();
  const result = await runImport(store, fixture('illenium-odyssey-at-sphere.csv'), {
    tourName: 'Odyssey at Sphere',
    seriesSlug: 'odyssey-at-sphere',
    lines: [2, 3, 4],
  });
  assert.equal(result.committedLines.length, 3);
  assert.equal((await store.listTourLinks('odyssey-at-sphere')).length, 3);
});

test('primary artists are saved with the role the owner chose, and new artists exist', async () => {
  const store = await freshStore();
  await runImport(store, fixture('illenium-odyssey-at-sphere.csv'), {
    tourName: 'Odyssey at Sphere',
    seriesSlug: 'odyssey-at-sphere',
    primaryArtists: [{ name: 'Illenium', role: 'headliner' }],
  });
  const credits = await store.listSeriesArtists('odyssey-at-sphere');
  assert.deepEqual(credits, [{ series_slug: 'odyssey-at-sphere', artist_key: 'illenium', role: 'headliner', leg_name: '' }]);
  const artist = await store.getArtist('illenium');
  assert.ok(artist, 'the new artist exists so credits and acts can point at it');
});

test('every committed row has a change record in the batch', async () => {
  const store = await freshStore();
  const result = await runImport(store, fixture('illenium-odyssey-at-sphere.csv'), {
    tourName: 'Odyssey at Sphere',
    seriesSlug: 'odyssey-at-sphere',
  });
  assert.equal(result.counts.changes, result.counts.links + result.counts.artists);
});

test('scoped commit dry-run skips DB venue/edition lookups for rows outside onlyLines', async () => {
  const store = await freshStore();
  const parsed = parseTourCsv(fixture('illenium-odyssey-at-sphere.csv'), 'Odyssey at Sphere');
  let venueLookups = 0;
  let editionLookups = 0;
  const wrapped = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
    findVenueByAlias: async (alias: string) => {
      venueLookups++;
      return store.findVenueByAlias(alias);
    },
    listEditions: async (opts: number) => {
      editionLookups++;
      return store.listEditions(opts);
    },
  });
  const catalog = await catalogOf(wrapped);
  const dry = await dryRunTourImport(parsed, { slug: 'odyssey-at-sphere', name: 'Odyssey at Sphere' }, catalog, {
    onlyLines: new Set([2, 3]),
    skipVenueCheck: true,
  });
  assert.equal(venueLookups, 2, 'only the 2 scoped rows should query venue aliases, not all 11 CSV rows');
  assert.equal(dry.rows.length, 2);
  assert.ok(editionLookups <= 2, `expected at most 2 edition lookups for 2 scoped rows, got ${editionLookups}`);
});
