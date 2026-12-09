import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { entitiesRouter } from '../src/server/entities/routes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';

// Charlie 2026-12-09: with 178 series, Manage > Series showed only those up to "K" (store default of 100).
test('the Manage series list returns every series when no limit is asked', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'series-list-'));
  try {
    const store = new FileLineupStore(dir);
    for (let i = 0; i < 180; i++) {
      const n = String(i).padStart(3, '0');
      await store.upsertSeries({ slug: `fest-${n}`, name: `Festival ${n}`, kind: 'festival' });
    }
    const linked = withEntityLinks(store);
    const app = express();
    app.use(express.json());
    app.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u0' } as any, linked as any, next));
    app.use('/api', entitiesRouter({ store: linked, now: () => new Date('2026-12-09T00:00:00.000Z') } as any));

    const all = await dispatch(app, { url: '/api/manage/canonical/series' });
    assert.equal(all.status, 200);
    assert.equal(all.json<{ series: unknown[] }>().series.length, 180);

    const some = await dispatch(app, { url: '/api/manage/canonical/series?limit=10' });
    assert.equal(some.json<{ series: unknown[] }>().series.length, 10);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
