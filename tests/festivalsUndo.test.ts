import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { createMemoryBrandStore, type BrandStore } from '../src/server/brands/store.ts';
import { createMemoryFestivalImportStore } from '../src/server/festivals/store.ts';
import { commitFestivalsChunk, conflictKey, type FestivalDecisions } from '../src/server/festivals/commit.ts';
import { dryRunFestivals } from '../src/server/festivals/dryRun.ts';
import { undoFestivalsBatch } from '../src/server/festivals/undo.ts';

const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');
const NEW_FEST = csv('Nova Fest,,Artist One,2027-05-01,2027-05-02,Nova Park,Los Angeles,CA,US,Nova,Nova Events');

function brandStoreOver(): BrandStore & { links: Map<string, string | null> } {
  const inner = createMemoryBrandStore();
  const links = new Map<string, string | null>();
  return {
    ...inner,
    links,
    async listSeriesLinks() {
      return [...links].filter(([, b]) => b !== null).map(([slug, brandId]) => ({ slug, brandId }));
    },
    async moveSeries(slugs, brandId) {
      for (const s of slugs) links.set(s, brandId);
    },
  };
}

async function setup(wrap?: (s: FileLineupStore) => LineupStore) {
  const file = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'festivals-undo-')));
  const store = wrap ? wrap(file) : (file as unknown as LineupStore);
  const brands = brandStoreOver();
  let n = 0;
  const log = createMemoryFestivalImportStore({ newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  let b = 0;
  const commit = (text: string, lines: number[], decisions: FestivalDecisions = {}, batchId: string | null = null) =>
    commitFestivalsChunk({
      store, brands, log, actor: 'owner:test', batchId, filename: 'la.csv', csv: text, lines, decisions,
      now: '2026-12-09T08:00:00.000Z', newId: () => `brand-${++b}`,
    });
  const undo = (batchId: string, after: string | null = null, max?: number) =>
    undoFestivalsBatch({ store, brands, log, actor: 'owner:test', batchId, after, now: '2026-12-09T09:00:00.000Z', max });
  return { file, store, brands, log, commit, undo };
}

test('undo removes everything a new festival created and marks the batch undone', async () => {
  const { file, brands, log, commit, undo } = await setup();
  const out = await commit(NEW_FEST, [2]);
  const r = await undo(out.batchId);
  assert.deepEqual(r.kept, []);
  assert.equal(r.next, null);
  assert.equal(r.remaining, 0);
  assert.equal(r.batchUndone, true);
  assert.equal((await file.listEditionHeaders({ limit: 50 })).length, 0);
  assert.equal(await file.getSeries('nova-fest'), null);
  assert.equal((await brands.listBrands()).length, 0);
  // Shared organizer records are never deleted: it stays and is listed.
  assert.deepEqual(r.organizersLeft, ['Nova Events']);
  assert.equal((await file.listEntities()).length, 1);
  assert.ok(!(await file.listArtists()).some((a) => a.name === 'Artist One'));
  assert.ok((await log.getBatch(out.batchId))?.undoneAt);
});

test('undo runs in rounds with a cursor, then finishes', async () => {
  const { log, commit, undo } = await setup();
  const out = await commit(NEW_FEST, [2]);
  const total = (await log.listChanges(out.batchId)).length;
  let after: string | null = null;
  let rounds = 0;
  let last;
  do {
    last = await undo(out.batchId, after, 2);
    after = last.next;
    rounds++;
  } while (after);
  assert.equal(rounds, Math.ceil(total / 2));
  assert.equal(last.batchUndone, true);
  // Re-running after it is done changes nothing.
  const again = await undo(out.batchId);
  assert.equal(again.undone, 0);
  assert.equal(again.batchUndone, true);
});

test('an edition an event now points at is kept, and so is its series; the batch stays open', async () => {
  const { file, commit, undo } = await setup((f) => {
    const s = Object.create(f) as LineupStore;
    s.editionInUse = async () => true;
    return s;
  });
  const out = await commit(NEW_FEST, [2]);
  const r = await undo(out.batchId);
  assert.ok(r.kept.some((k) => k.table === 'event_editions'));
  assert.ok(r.kept.some((k) => k.table === 'event_series'));
  assert.equal(r.batchUndone, false);
  assert.equal((await file.listEditionHeaders({ limit: 50 })).length, 1);
  assert.ok(await file.getSeries('nova-fest'));
});

test('an edition changed since the import is kept', async () => {
  const { file, store, commit, undo } = await setup();
  const out = await commit(NEW_FEST, [2]);
  const header = (await file.listEditionHeaders({ limit: 50 }))[0];
  const ed = (await file.getEdition(header.id))!;
  await writeEdition(store, { edition: { ...ed, venue: 'Nova Grounds' }, actor: 'owner:me', reason: 'typed' });
  const r = await undo(out.batchId);
  assert.ok(r.kept.some((k) => k.table === 'event_editions' && /Changed since/.test(k.reason)));
  assert.equal((await file.getEdition(header.id))?.venue, 'Nova Grounds');
});

const ALPHA = csv('Alpha Fest,,Artist One,2027-04-10,2027-04-12,New Park,Los Angeles,CA,US,,');

async function seedAlpha(store: FileLineupStore) {
  await store.upsertSeries({ slug: 'alpha-fest', name: 'Alpha Fest', kind: 'festival' });
  await store.upsertEdition({
    id: 'alpha-2027', key: 'alpha-fest/2027', seriesSlug: 'alpha-fest', seriesName: 'Alpha Fest', seriesKind: 'festival',
    year: 2027, name: 'Alpha Fest 2027', startDate: '2027-04-10', venue: 'Old Park', city: 'Los Angeles',
    status: 'verified', performances: [], updatedAt: '2026-12-01T00:00:00.000Z',
  } as Edition);
}

test('fills and a ticked value go back to what they were; the existing records stay', async () => {
  const { file, store, commit, undo } = await setup();
  await seedAlpha(file);
  const dry = await dryRunFestivals(store, createMemoryBrandStore(), ALPHA, { skipVenueCheck: true });
  const venue = dry.groups[0].conflicts.find((c) => 'field' in c && c.field === 'venue')!;
  const out = await commit(ALPHA, [2], { ticks: [conflictKey(venue)] });
  assert.equal((await file.getEdition('alpha-2027'))?.venue, 'New Park');
  const r = await undo(out.batchId);
  assert.deepEqual(r.kept, []);
  assert.equal(r.batchUndone, true);
  const ed = await file.getEdition('alpha-2027');
  assert.equal(ed?.venue, 'Old Park');
  assert.equal(ed?.endDate, undefined);
  assert.equal((ed?.performances ?? []).length, 0);
  const series = await file.getSeries('alpha-fest');
  assert.ok(series);
  assert.equal(series?.city, undefined);
});

test('a series city changed since the import is kept', async () => {
  const { file, commit, undo } = await setup();
  await seedAlpha(file);
  const out = await commit(ALPHA, [2]);
  const s = (await file.getSeries('alpha-fest'))!;
  await file.upsertSeries({ ...s, city: 'Pasadena' });
  const r = await undo(out.batchId);
  assert.ok(r.kept.some((k) => k.table === 'event_series' && /city/.test(k.reason)));
  assert.equal((await file.getSeries('alpha-fest'))?.city, 'Pasadena');
  assert.equal(r.batchUndone, false);
});

test('an unknown batch is refused', async () => {
  const { undo } = await setup();
  await assert.rejects(() => undo('missing'), /not found/);
});

// Several organizers per brand (docs/specs/multi-organizer-brands.md).
test('an organizer cell naming two fills both on a brand with none, and undo clears them again', async () => {
  const { file, brands, commit, undo } = await setup();
  await brands.saveBrand({ id: 'b-core', name: 'CORE', aliases: [], organizationIds: [] });
  const text = csv('Core Fest,,Artist One,2027-05-01,2027-05-02,Core Park,Los Angeles,CA,US,CORE,Tomorrowland & Insomniac');
  const out = await commit(text, [2]);
  assert.equal(out.counts.organizationsCreated, 2);
  const names = new Map((await file.listEntities()).map((e) => [e.id, e.name]));
  const ids = (await brands.getBrand('b-core'))!.organizationIds;
  assert.deepEqual(ids.map((id) => names.get(id)), ['Tomorrowland', 'Insomniac']);
  const r = await undo(out.batchId);
  assert.deepEqual(r.kept, []);
  assert.deepEqual((await brands.getBrand('b-core'))?.organizationIds, []);
  assert.deepEqual([...r.organizersLeft].sort(), ['Insomniac', 'Tomorrowland']);
});

test('undo keeps a brand whose organizers changed since the import', async () => {
  const { brands, commit, undo } = await setup();
  await brands.saveBrand({ id: 'b-core', name: 'CORE', aliases: [], organizationIds: [] });
  const text = csv('Core Fest,,Artist One,2027-05-01,2027-05-02,Core Park,Los Angeles,CA,US,CORE,Tomorrowland / Insomniac');
  const out = await commit(text, [2]);
  const b = (await brands.getBrand('b-core'))!;
  await brands.saveBrand({ ...b, organizationIds: b.organizationIds.slice(0, 1) });
  const r = await undo(out.batchId);
  assert.ok(r.kept.some((k) => k.table === 'brands' && /Organizers changed/.test(k.reason)));
  assert.equal((await brands.getBrand('b-core'))?.organizationIds.length, 1);
});
