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
import { commitTourChunk, isBudgetError, type CommitDecisions } from '../src/server/tours/commit.ts';
import { currentBudget, makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';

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

test('every created edition is verified, carries the curation source, and is in the tour series', async () => {
  const store = await freshStore();
  await runImport(store, fixture('illenium-odyssey-at-sphere.csv'), { tourName: 'Odyssey at Sphere', seriesSlug: 'odyssey-at-sphere' });
  const headers = await store.listEditionHeaders({ limit: 500 });
  assert.ok(headers.length >= 11);
  for (const h of headers) {
    assert.equal(h.status, 'verified');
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
  assert.equal((await moved.getEdition('ed-shrine'))?.status, 'verified', 'the owner reviewed the row, so the provisional night is verified');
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
  // Both scoped rows are at Sphere, so the batched read looks the name up once.
  assert.ok(venueLookups >= 1 && venueLookups <= 2, `only the 2 scoped rows should query venue aliases, not all 11 CSV rows (got ${venueLookups})`);
  assert.equal(dry.rows.length, 2);
  assert.ok(editionLookups <= 2, `expected at most 2 edition lookups for 2 scoped rows, got ${editionLookups}`);
});

// Each store call takes from the request budget, as a Supabase call does in production (src/server/lineup/budget.ts).
function counted(store: FileLineupStore, weight: number): FileLineupStore {
  return new Proxy(store, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        currentBudget()?.take(weight);
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

// The import screen's loop: one request per round, pending rows first in the next round.
async function importInRounds(store: FileLineupStore, csv: string, tourName: string, seriesSlug: string, weight: number) {
  const parsed = parseTourCsv(csv, tourName);
  const firstDry = await dryRunTourImport(parsed, { slug: seriesSlug, name: tourName }, await catalogOf(store));
  const queue = firstDry.rows.filter((r) => r.outcome !== 'invalid_row').map((r) => r.line);
  const used: number[] = [];
  let rounds = 0;
  while (queue.length > 0) {
    assert.ok(++rounds < 200, 'the import keeps making progress');
    const chunk = queue.splice(0, 3);
    const budget = makeBudget();
    const res = await runWithBudget(budget, async () => {
      const c = counted(store, weight);
      const catalog = await catalogOf(c);
      const dry = await dryRunTourImport(parsed, { slug: seriesSlug, name: tourName }, catalog, { onlyLines: new Set(chunk), skipVenueCheck: true });
      return commitTourChunk({
        store: c as unknown as LineupStore,
        catalog,
        actor: 'owner:test',
        batchId: '00000000-0000-4000-8000-000000000084',
        filename: 'max.csv',
        now: '2026-11-28T12:00:00.000Z',
        target: { slug: seriesSlug, name: tourName },
        parsed,
        dry,
        lines: chunk,
        primaryArtists: [],
        decisions: {},
      });
    });
    used.push(budget.used);
    assert.ok(res.pendingLines.length < chunk.length, 'every round saves at least one row');
    queue.unshift(...res.pendingLines);
  }
  return { rounds, used, rows: queue.length + firstDry.rows.length };
}

test('Max Styler, 84 rows: every round stays inside the 50-call budget and every new night gets its tour link', async () => {
  const store = await freshStore();
  const run = await importInRounds(store, fixture("max-styler-2026-world-tour.csv"), "Max Styler 2026 World Tour", "max-styler-2026-world-tour", 2);
  assert.ok(run.rounds > 1, 'a file this size takes several rounds');
  for (const n of run.used) assert.ok(n <= 50, `a round used ${n} calls`);
  const links = await store.listTourLinks('max-styler-2026-world-tour');
  const linked = new Set(links.map((l) => l.edition_id).filter(Boolean));
  const editions = (await store.listEditionHeaders({ limit: 5000 })).filter((e) => e.seriesSlug === 'max-styler-2026-world-tour');
  assert.ok(editions.length > 0);
  for (const e of editions) assert.ok(linked.has(e.id), `${e.name} ${e.startDate} has its tour link`);
});

test('a row that runs out of budget part way goes back to pending, and the links saved before it are kept', async () => {
  const store = await freshStore();
  const csv = fixture('illenium-odyssey-at-sphere.csv');
  const parsed = parseTourCsv(csv, 'Odyssey at Sphere');
  const target = { slug: 'odyssey-at-sphere', name: 'Odyssey at Sphere' };
  const catalog = await catalogOf(store);
  const dry = await dryRunTourImport(parsed, target, catalog);
  const budget = makeBudget();
  budget.limit = 34; // room for the first row's guess, then one call short partway through a later row
  const res = await runWithBudget(budget, () =>
    commitTourChunk({
      store: counted(store, 3) as unknown as LineupStore,
      catalog,
      actor: 'owner:test',
      batchId: '00000000-0000-4000-8000-000000000002',
      filename: 't.csv',
      now: '2026-11-28T12:00:00.000Z',
      target,
      parsed,
      dry,
      lines: null,
      primaryArtists: [],
      decisions: {},
    }),
  );
  assert.ok(res.committedLines.length >= 1);
  assert.ok(res.pendingLines.length >= 1);
  assert.equal(res.committedLines.length + res.pendingLines.length + res.skipped.length, dry.rows.length);
  assert.equal((await store.listTourLinks('odyssey-at-sphere')).length, res.counts.links);
});

test('a budget refusal reported as an error message still counts as a budget error', () => {
  assert.ok(isBudgetError(new Error('Supabase upsertEdition failed: BudgetExhausted: Subrequest budget exhausted: 46 of 50 used.')));
  assert.ok(!isBudgetError(new Error('duplicate key value')));
});

// A festival upload (docs/specs/festival-import-v1.md): editions of a festival series, verified, headliners billed, no tour links.
async function festivalRound(store: FileLineupStore, csv: string, lines: number[] | null) {
  const target = { slug: 'zedd-in-the-park', name: 'Zedd in the Park' };
  const parsed = parseTourCsv(csv, target.name, 'festival');
  const catalog = await catalogOf(store);
  const dry = await dryRunTourImport(parsed, target, catalog, { kind: 'festival', ...(lines ? { onlyLines: new Set(lines) } : {}) });
  return commitTourChunk({
    store: store as unknown as LineupStore, catalog, actor: 'owner:test', batchId: '00000000-0000-4000-8000-000000000056',
    filename: 'zedd.csv', now: '2026-11-29T12:00:00.000Z', target, parsed, dry, lines, primaryArtists: [], decisions: {}, kind: 'festival',
  });
}

const FESTIVAL_CSV = [
  'festival_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,lineup,status,source_url,notes',
  'Zedd in the Park,,Zedd,2024-09-06,2024-09-07,,Los Angeles State Historic Park,Los Angeles,CA,US,Mesto,scheduled,https://example.com/2024,',
  'Zedd in the Park,Weekend 1,Zedd,2025-09-05,2025-09-06,,Los Angeles State Historic Park,Los Angeles,CA,US,Kaskade,scheduled,poster,',
  'Zedd in the Park,Weekend 2,Zedd,2025-09-12,2025-09-13,,Los Angeles State Historic Park,Los Angeles,CA,US,Grey,scheduled,poster,',
].join('\n');

test('a festival upload enriches the matching edition and makes one verified edition per new year, with both weekends', async () => {
  const store = await freshStore();
  await store.upsertEdition({ ...ZEDD_PARK, status: 'provisional' });
  const res = await festivalRound(store, FESTIVAL_CSV, null);
  assert.deepEqual(res.pendingLines, []);
  assert.deepEqual(res.committedLines.sort(), [2, 3, 4]);
  const series = (await store.listEditionHeaders({ limit: 100 })).filter((e) => e.seriesSlug === 'zedd-in-the-park');
  assert.equal(series.length, 2, 'the 2025 weekends are one edition');
  const old = await store.getEdition('ed-park-2024');
  assert.equal(old?.status, 'verified');
  assert.ok(old?.performances.some((p) => p.name === 'Mesto'));
  const made = await store.getEdition(series.find((e) => e.id !== 'ed-park-2024')!.id);
  assert.equal(made?.name, 'Zedd in the Park 2025');
  assert.equal(made?.status, 'verified');
  assert.equal(made?.seriesKind, 'festival');
  assert.deepEqual(made?.weekends?.map((w) => [w.weekend, w.startDate]), [[1, '2025-09-05'], [2, '2025-09-12']]);
  const zedd = made?.performances.find((p) => p.name === 'Zedd');
  assert.equal(zedd?.billing, 'headliner');
  assert.equal(made?.performances.find((p) => p.name === 'Grey')?.billing, undefined, 'lineup acts are not billed');
  assert.equal((await store.listTourLinks('zedd-in-the-park')).length, 0, 'a festival upload writes no tour links');
  assert.equal((await store.getSeries('zedd-in-the-park'))?.kind, 'festival');
});

test('a festival upload in rounds: the second weekend joins the edition the first round made', async () => {
  const store = await freshStore();
  await festivalRound(store, FESTIVAL_CSV, [3]);
  const second = await festivalRound(store, FESTIVAL_CSV, [4]);
  assert.deepEqual(second.committedLines, [4]);
  const y2025 = (await store.listEditionHeaders({ limit: 100 })).filter((e) => e.year === 2025);
  assert.equal(y2025.length, 1);
  assert.deepEqual((await store.getEdition(y2025[0].id))?.weekends?.map((w) => w.weekend), [1, 2]);
});

test('a b2b in the lineup becomes two acts that name each other as b2b partners', async () => {
  const store = await freshStore();
  const csv = [
    'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
    'Some Tour,,Max Styler,2026-10-03,Shrine Expo Hall,Los Angeles,CA,US,headline_stop,William Black b2b Blanke|Dab The Sky,,poster,',
  ].join('\n');
  await runImport(store, csv, { tourName: 'Some Tour', seriesSlug: 'some-tour' });
  const [h] = await store.listEditionHeaders({ limit: 10 });
  const full = await store.getEdition(h.id);
  assert.ok(full);
  const byName = new Map(full.performances.map((p) => [p.name, p]));
  assert.deepEqual([...byName.keys()].sort(), ['Blanke', 'Dab The Sky', 'Max Styler', 'William Black']);
  assert.deepEqual(byName.get('William Black')?.b2b, [byName.get('Blanke')?.artistKey]);
  assert.deepEqual(byName.get('Blanke')?.b2b, [byName.get('William Black')?.artistKey]);
  assert.equal(byName.get('Dab The Sky')?.b2b, undefined);
  assert.equal(byName.get('Max Styler')?.b2b, undefined);
});
