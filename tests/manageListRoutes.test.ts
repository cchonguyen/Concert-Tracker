import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { canonicalEditionPage, type CanonicalEditionListRow } from '../src/server/lineup/store/types.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { entitiesRouter } from '../src/server/entities/routes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const makeEdition = (id: string, year: number, name: string, seriesSlug = 'series'): Edition => ({
  id,
  key: `${seriesSlug}-${year}-${id}`,
  seriesSlug,
  year,
  name,
  status: 'verified',
  updatedAt: `${year}-01-01T00:00:00.000Z`,
  performances: [],
});

const row = (id: string, name: string, year: number): CanonicalEditionListRow => ({
  id,
  seriesSlug: 'series',
  year,
  name,
  venue: undefined,
  status: 'verified',
});

function appFor(store: FileLineupStore) {
  const linked = withEntityLinks(store);
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u0' } as any, linked as any, next));
  app.use('/api', entitiesRouter({ store: linked, now: () => new Date('2026-12-09T00:00:00.000Z') } as any));
  return { app, linked };
}

// 120 editions named "Band 000".."Band 119", years 2000..2019 repeating. Three are named "Rare Fest" and are the oldest.
async function seedEditions(store: FileLineupStore) {
  for (let i = 0; i < 120; i++) {
    const n = String(i).padStart(3, '0');
    const isRare = i === 3 || i === 60 || i === 110;
    await store.upsertEdition(makeEdition(`ed-${n}`, isRare ? 1980 : 2000 + (i % 20), isRare ? `Rare Fest ${n}` : `Band ${n}`));
  }
}

test('editions page: offset, limit and total over 120 editions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    await seedEditions(store);
    const { app } = appFor(store);

    const first = await dispatch(app, { url: '/api/manage/canonical/editions?limit=50&offset=0' });
    assert.equal(first.status, 200);
    const firstBody = first.json<{ editions: unknown[]; total: number; hasMore: boolean; offset: number }>();
    assert.equal(firstBody.editions.length, 50);
    assert.equal(firstBody.total, 120);
    assert.equal(firstBody.hasMore, true);
    assert.equal(firstBody.offset, 0);

    const last = await dispatch(app, { url: '/api/manage/canonical/editions?limit=50&offset=100' });
    const lastBody = last.json<{ editions: unknown[]; total: number; hasMore: boolean }>();
    assert.equal(lastBody.editions.length, 20);
    assert.equal(lastBody.total, 120);
    assert.equal(lastBody.hasMore, false);

    const over = await dispatch(app, { url: '/api/manage/canonical/editions?limit=500' });
    assert.equal(over.json<{ editions: unknown[] }>().editions.length, 50);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('editions page: sort az and za order by name across all pages', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    await seedEditions(store);
    const { app } = appFor(store);

    const az = await dispatch(app, { url: '/api/manage/canonical/editions?sort=az&limit=50' });
    const azNames = az.json<{ editions: Array<{ name: string }> }>().editions.map((e) => e.name);
    assert.equal(azNames[0], 'Band 000');
    assert.deepEqual([...azNames].sort((a, b) => a.localeCompare(b)), azNames);

    const za = await dispatch(app, { url: '/api/manage/canonical/editions?sort=za&limit=50' });
    const zaNames = za.json<{ editions: Array<{ name: string }> }>().editions.map((e) => e.name);
    assert.equal(zaNames[0], 'Rare Fest 110');
    assert.deepEqual([...zaNames].sort((a, b) => b.localeCompare(a)), zaNames);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('editions page: a query filters across all 120 editions before paging', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    await seedEditions(store);
    const { app } = appFor(store);

    const found = await dispatch(app, { url: '/api/manage/canonical/editions?query=rare&limit=2' });
    const body = found.json<{ editions: Array<{ name: string }>; total: number; hasMore: boolean }>();
    assert.equal(body.total, 3);
    assert.equal(body.editions.length, 2);
    assert.equal(body.hasMore, true);
    assert.ok(body.editions.every((e) => e.name.startsWith('Rare Fest')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('editions page: without paging params the shape and the 200-row cap are as before', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    await seedEditions(store);
    const { app } = appFor(store);

    const res = await dispatch(app, { url: '/api/manage/canonical/editions' });
    assert.equal(res.status, 200);
    const body = res.json<{ editions: unknown[]; total: number; hasMore: boolean }>();
    assert.equal(body.editions.length, 120);
    assert.equal(body.total, 120);
    assert.equal(body.hasMore, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('editions page and series list make at most 3 store calls per request', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    await seedEditions(store);
    const { linked } = appFor(store);
    let calls = 0;
    const counted = new Proxy(linked as object, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls++;
          return value.apply(target, args);
        };
      },
    });
    // Same app as appFor, with the counting proxy in place of the linked store.
    const countedApp = express();
    countedApp.use(express.json());
    countedApp.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u0' } as any, counted as any, next));
    countedApp.use('/api', entitiesRouter({ store: counted, now: () => new Date('2026-12-09T00:00:00.000Z') } as any));

    calls = 0;
    const res = await dispatch(countedApp, { url: '/api/manage/canonical/editions?limit=50&offset=50&sort=az' });
    assert.equal(res.status, 200);
    assert.ok(calls <= 3, `editions page made ${calls} store calls`);

    calls = 0;
    const seriesRes = await dispatch(countedApp, { url: '/api/manage/canonical/series' });
    assert.equal(seriesRes.status, 200);
    assert.ok(calls <= 3, `series list made ${calls} store calls`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Manage series list returns all 600 series and total 600', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'manage-list-'));
  try {
    const store = new FileLineupStore(dir);
    for (let i = 0; i < 600; i++) {
      const n = String(i).padStart(3, '0');
      await store.upsertSeries({ slug: `fest-${n}`, name: `Festival ${n}`, kind: 'festival' });
    }
    const { app } = appFor(store);
    const res = await dispatch(app, { url: '/api/manage/canonical/series' });
    assert.equal(res.status, 200);
    const body = res.json<{ series: unknown[]; total: number }>();
    assert.equal(body.series.length, 600);
    assert.equal(body.total, 600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('canonicalEditionPage pages and sorts directly', () => {
  const rows = [
    row('a', 'Beta', 2010),
    row('b', 'Alpha', 2005),
    row('c', 'Alpha', 2015),
    row('d', 'Gamma', 2000),
  ];
  const recent = canonicalEditionPage(rows, { limit: 50 });
  assert.deepEqual(recent.editions.map((e) => e.id), ['c', 'a', 'b', 'd']);
  assert.equal(recent.total, 4);
  assert.equal(recent.hasMore, false);

  const az = canonicalEditionPage(rows, { limit: 50, sort: 'az' });
  assert.deepEqual(az.editions.map((e) => e.id), ['c', 'b', 'a', 'd']);

  const za = canonicalEditionPage(rows, { limit: 50, sort: 'za' });
  assert.deepEqual(za.editions.map((e) => e.id), ['d', 'a', 'c', 'b']);

  const page2 = canonicalEditionPage(rows, { limit: 2, offset: 2 });
  assert.deepEqual(page2.editions.map((e) => e.id), ['b', 'd']);
  assert.equal(page2.total, 4);
  assert.equal(page2.hasMore, false);

  const page1 = canonicalEditionPage(rows, { limit: 2, offset: 0 });
  assert.equal(page1.hasMore, true);

  const negative = canonicalEditionPage(rows, { limit: 2, offset: -5 });
  assert.deepEqual(negative.editions.map((e) => e.id), ['c', 'a']);
});
