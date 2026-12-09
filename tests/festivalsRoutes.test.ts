import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { createMemoryBrandStore, type BrandStore } from '../src/server/brands/store.ts';
import { createMemoryFestivalImportStore } from '../src/server/festivals/store.ts';
import { festivalsImportRouter, readFestivalDecisions } from '../src/server/festivals/routes.ts';

const json = { 'content-type': 'application/json' };
const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer';
const CSV = [HEADER, 'Nova Fest,,Artist One,2027-05-01,2027-05-02,Nova Park,Los Angeles,CA,US,Nova,Nova Events'].join('\n');

function brandStoreOver(): BrandStore {
  const inner = createMemoryBrandStore();
  const links = new Map<string, string | null>();
  return {
    ...inner,
    async listSeriesLinks() {
      return [...links].filter(([, b]) => b !== null).map(([slug, brandId]) => ({ slug, brandId }));
    },
    async moveSeries(slugs, brandId) {
      for (const s of slugs) links.set(s, brandId);
    },
  };
}

async function withApp(role: 'owner' | 'member', fn: (app: express.Express, store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'festivals-routes-'));
  try {
    const store = new FileLineupStore(dir);
    let n = 0;
    const log = createMemoryFestivalImportStore({ newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use((_req, _res, next) => runAsMember({ role, uid: role === 'owner' ? 'u0' : 'u1' } as any, store as any, next));
    app.use('/api', festivalsImportRouter({ store: store as unknown as LineupStore, brands: brandStoreOver(), log, now: () => '2026-12-09T08:00:00.000Z' }));
    await fn(app, store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const post = (app: express.Express, url: string, body: unknown) => dispatch(app, { url, method: 'POST', headers: json, body });

test('owner: dry run, commit, list and undo a festivals file', async () => {
  await withApp('owner', async (app, store) => {
    const dry = await post(app, '/api/manage/festivals-import/dry-run', { csv: CSV, filename: 'la.csv' });
    assert.equal(dry.status, 200);
    const dryBody = (await dry.json()) as any;
    assert.equal(dryBody.groups.length, 1);
    assert.equal(dryBody.groups[0].series.kind, 'new');

    const commit = await post(app, '/api/manage/festivals-import/commit', { csv: CSV, filename: 'la.csv', lines: [2], decisions: {} });
    assert.equal(commit.status, 200);
    const c = (await commit.json()) as any;
    assert.deepEqual(c.committedLines, [2]);
    assert.ok(await store.getSeries('nova-fest'));

    const list = await dispatch(app, { url: '/api/manage/festivals-import/batches', method: 'GET' });
    const batches = ((await list.json()) as any).batches;
    assert.equal(batches.length, 1);
    assert.equal(batches[0].id, c.batchId);
    assert.equal(batches[0].filename, 'la.csv');

    let after: string | null = null;
    let last: any;
    do {
      const r = await post(app, `/api/manage/festivals-import/batches/${c.batchId}/undo`, { after });
      assert.equal(r.status, 200);
      last = await r.json();
      after = last.next;
    } while (after);
    assert.equal(last.batchUndone, true);
    assert.equal(await store.getSeries('nova-fest'), null);
  });
});

test('member gets 403 on every festivals import route', async () => {
  await withApp('member', async (app) => {
    assert.equal((await post(app, '/api/manage/festivals-import/dry-run', { csv: CSV })).status, 403);
    assert.equal((await post(app, '/api/manage/festivals-import/commit', { csv: CSV, lines: [2] })).status, 403);
    assert.equal((await dispatch(app, { url: '/api/manage/festivals-import/batches', method: 'GET' })).status, 403);
    assert.equal(
      (await post(app, '/api/manage/festivals-import/batches/00000000-0000-4000-8000-000000000001/undo', {})).status,
      403,
    );
  });
});

test('bad input is a 400 with a plain message', async () => {
  await withApp('owner', async (app) => {
    const noFile = await post(app, '/api/manage/festivals-import/dry-run', {});
    assert.equal(noFile.status, 400);
    assert.match(((await noFile.json()) as any).error, /Choose a CSV file/);
    const badHeader = await post(app, '/api/manage/festivals-import/dry-run', { csv: 'foo,bar\n1,2' });
    assert.equal(badHeader.status, 400);
    const tooMany = await post(app, '/api/manage/festivals-import/commit', { csv: CSV, lines: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] });
    assert.equal(tooMany.status, 400);
    const badBatch = await post(app, '/api/manage/festivals-import/commit', { csv: CSV, lines: [2], batchId: 'nope' });
    assert.equal(badBatch.status, 400);
    const unknown = await post(app, '/api/manage/festivals-import/batches/00000000-0000-4000-8000-00000000ffff/undo', {});
    assert.equal(unknown.status, 404);
  });
});

test('decisions keep only well-formed values', () => {
  const d = readFestivalDecisions({ ticks: ['edition|a|venue', 5], picks: { '3': 'ed-1', x: 'y' }, moves: { '4': 'move', '5': 'nope' } });
  assert.deepEqual(d.ticks, ['edition|a|venue']);
  assert.deepEqual(d.picks, { 3: 'ed-1' });
  assert.deepEqual(d.moves, { 4: 'move' });
});
