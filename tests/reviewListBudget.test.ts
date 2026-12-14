// Production-sized budget test for Manage > Needs you (GET /api/canon/review), on the real Supabase store.
// 2026-12-10: 170 Format suggestions on 138 editions spent the 45-call Workers Free budget reading one
// edition at a time (BudgetExhausted 41 of 45), so the list never loaded.
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';
import { canonReviewRouter } from '../src/server/canon/reviewRoutes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';

test('Needs you lists 236 open items on 200 editions inside one Workers Free request', async () => {
  const fake = fakeSupabase();
  const editions = Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, key: `s/e${i}`, series_slug: 's', year: 2026, name: `Fest ${i}`, status: 'verified', venue: 'Park', city: 'LA' }));
  fake.seed('event_editions', editions);
  fake.seed('review_queue', [
    ...Array.from({ length: 170 }, (_, i) => ({ id: `f${i}`, kind: 'format_suggestion', edition_id: `e${i % 138}`, payload: {}, status: 'open', created_at: `2026-12-10T00:${String(i % 60).padStart(2, '0')}:00Z` })),
    ...Array.from({ length: 66 }, (_, i) => ({ id: `o${i}`, kind: 'override', edition_id: `e${138 + (i % 55)}`, payload: {}, status: 'open', created_at: '2026-12-09T00:00:00Z' })),
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const app = express();
  app.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u1' } as any, store as any, next));
  app.use('/api', canonReviewRouter(store));
  const run = await inWorkerBudget(async () => {
    const res = await dispatch(app, { url: '/api/canon/review?status=open' } as any);
    return { status: res.status, body: (await res.json()) as any };
  });
  assert.equal(run.error, undefined);
  assert.equal(run.value!.status, 200, JSON.stringify(run.value!.body).slice(0, 300));
  assert.equal(run.value!.body.items.length, 236);
  assert.ok(run.value!.body.items.every((i: any) => i.edition?.name?.startsWith('Fest ')));
  assert.ok(run.used <= 5, `used ${run.used} subrequests`);
});
