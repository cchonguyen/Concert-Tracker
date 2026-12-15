import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isMadeNightName, tourNightName, tourWords } from '../src/server/tours/nightName.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { parseTourCsv } from '../src/server/tours/csv.ts';
import { dryRunTourImport, type TourCatalog } from '../src/server/tours/dryRun.ts';
import { commitTourChunk } from '../src/server/tours/commit.ts';

test('a night is "<tour> – <city>"; the tour is the qualifier when the series has a brand', () => {
  assert.equal(tourNightName({ name: 'CTRL ESCAPE' }, { city: 'Los Angeles', venue: 'LA Memorial Coliseum' }), 'CTRL ESCAPE – Los Angeles');
  const duality = { name: 'Andrew Bayer: Duality Tour', brand: 'Andrew Bayer', qualifier: 'Duality Tour' };
  assert.equal(tourWords(duality), 'Duality Tour');
  assert.equal(tourNightName(duality, { city: 'Seattle, WA' }), 'Duality Tour – Seattle');
});

test('no city uses the venue; neither leaves the tour alone', () => {
  assert.equal(tourNightName({ name: 'Kx5' }, { venue: 'Coliseum' }), 'Kx5 – Coliseum');
  assert.equal(tourNightName({ name: 'Kx5' }, {}), 'Kx5');
});

test('only names the app made count as replaceable', () => {
  const ctx = { actNames: ['Ninajirachi'], venue: 'Monarch', city: 'San Francisco', seriesNames: ['I Love My Computer and It Loves Me'] };
  assert.equal(isMadeNightName('Ninajirachi at Monarch', ctx), true);
  assert.equal(isMadeNightName('Ninajirachi', ctx), true);
  assert.equal(isMadeNightName('I Love My Computer and It Loves Me – San Francisco', ctx), true);
  assert.equal(isMadeNightName('I Love My Computer and It Loves Me - 2nd Show', ctx), false);
  assert.equal(isMadeNightName('Ninajirachi at The Roxy', ctx), false, 'another venue is not this night');
});

test('the tour import names new nights after the tour and city', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'tour-night-')));
  await store.upsertSeries({ slug: 'odyssey', name: 'Illenium: Odyssey at Sphere', kind: 'tour', brand: 'Illenium', qualifier: 'Odyssey at Sphere' });
  const parsed = parseTourCsv(readFileSync('tests/fixtures/tours/illenium-odyssey-at-sphere.csv', 'utf8'), 'Odyssey at Sphere');
  const target = { slug: 'odyssey', name: 'Odyssey at Sphere' };
  const catalog: TourCatalog = { store: store as unknown as TourCatalog['store'], editions: [], venues: [], artists: [], artistAliases: new Map() };
  const dry = await dryRunTourImport(parsed, target, catalog);
  await commitTourChunk({
    store: store as unknown as LineupStore, catalog, actor: 'owner:test', batchId: '00000000-0000-4000-8000-000000000009',
    filename: 't.csv', now: '2026-12-15T00:00:00.000Z', target, parsed, dry, lines: null, primaryArtists: [], decisions: {},
  });
  const names = new Set((await store.listEditionHeaders({ seriesSlug: 'odyssey', limit: 50 })).map((h) => h.name));
  assert.deepEqual([...names], ['Odyssey at Sphere – Las Vegas']);
});
