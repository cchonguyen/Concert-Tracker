// A budget stop that reaches a store as a database error must stay a BudgetExhausted, so jobs pause and resume
// instead of counting a failed attempt. Live 2026-12-10 to 12-14: the nightly resolve_portraits job failed three
// times a night with "Supabase listArtistsNeedingPortraits failed: BudgetExhausted: ... 42 of 45 used."
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';
import {
  BudgetExhausted,
  DATABASE_QUOTA_MESSAGE,
  DatabaseQuotaExceeded,
  budgetErrorFrom,
  clearDatabaseQuotaBlock,
  countingFetch,
  databaseQuotaErrorFrom,
  dbError,
  isDatabaseQuotaBlocked,
  makeBudget,
  runWithBudget,
} from '../src/server/lineup/budget.ts';
import { startMode } from '../src/services/sampleMode.ts';
import { nextQuotaResetLabels } from '../src/shared/quotaReset.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { runJob } from '../src/server/lineup/pipeline.ts';
import { enqueuePortraitResolution } from '../src/server/portraits/job.ts';

test('budgetErrorFrom recognises our budget stop and Cloudflare\'s own cap, and nothing else', () => {
  const ours = budgetErrorFrom('BudgetExhausted: Subrequest budget exhausted: 41 of 45 used.');
  assert.ok(ours instanceof BudgetExhausted);
  assert.equal(ours!.used, 41);
  assert.equal(ours!.limit, 45);
  assert.ok(budgetErrorFrom('Error: Too many subrequests by single Worker invocation.') instanceof BudgetExhausted);
  assert.equal(budgetErrorFrom('duplicate key value violates unique constraint'), null);
  assert.equal(budgetErrorFrom(undefined), null);
  const plain = dbError({ message: 'permission denied' }, 'members: permission denied');
  assert.ok(!(plain instanceof BudgetExhausted));
  assert.equal(plain.message, 'members: permission denied');
});

test('the Supabase store rethrows a spent budget as BudgetExhausted', async () => {
  const fake = fakeSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const run = await inWorkerBudget(async () => {
    for (let i = 0; i < 100; i++) await store.getJob(`j${i}`);
  }, 10);
  assert.ok(run.error instanceof BudgetExhausted, String(run.error));
  assert.equal(run.used, 6);
});

test('a resolve_portraits job whose store runs out of budget re-queues without a failed attempt', async () => {
  const file = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'budget-errors-')));
  const now = new Date('2026-12-14T00:50:00.000Z');
  const job = await enqueuePortraitResolution(file, now);
  const store = new Proxy(file, {
    get(t, p, r) {
      if (p === 'listArtistsNeedingPortraits') {
        return async () => {
          throw dbError({ message: 'BudgetExhausted: Subrequest budget exhausted: 42 of 45 used.' }, 'Supabase listArtistsNeedingPortraits failed');
        };
      }
      const v = Reflect.get(t, p, r);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const storage = { get: async () => null, put: async () => {}, delete: async () => {} };
  const out = await runJob(
    { store, now: () => now, fetcher: { get: async () => { throw new Error('no network'); } }, portraitStorage: storage } as any,
    job.id,
    { oneStep: true },
  );
  assert.equal(out?.status, 'queued');
  assert.equal(out?.attempts, 0, 'a budget stop is not a failed attempt');
  assert.equal(out?.lastError, undefined);
});

test('countingFetch flags databaseQuotaExceeded, caches the outage, and throws DatabaseQuotaExceeded on HTTP 402', async () => {
  clearDatabaseQuotaBlock();
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{"message":"egress quota exceeded"}', { status: 402 });
  }) as typeof fetch;
  try {
    const budget = makeBudget();
    await assert.rejects(
      runWithBudget(budget, async () => {
        await countingFetch('https://example.supabase.co/rest/v1/members');
      }),
      DatabaseQuotaExceeded,
    );
    assert.equal(budget.databaseQuotaExceeded, true);
    assert.equal(isDatabaseQuotaBlocked(), true);
    assert.equal(fetchCalls, 1);

    // Subsequent call within the 60s window short-circuits without hitting Supabase again.
    const budget2 = makeBudget();
    await assert.rejects(
      runWithBudget(budget2, async () => {
        await countingFetch('https://example.supabase.co/rest/v1/members');
      }),
      DatabaseQuotaExceeded,
    );
    assert.equal(budget2.databaseQuotaExceeded, true);
    assert.equal(fetchCalls, 1, 'cached 402 outage must not re-hit Supabase');
  } finally {
    globalThis.fetch = origFetch;
    clearDatabaseQuotaBlock();
  }

  const unwrapped = dbError({ message: 'DatabaseQuotaExceeded: Database egress quota reached (HTTP 402).' }, 'members failed');
  assert.ok(unwrapped instanceof DatabaseQuotaExceeded);
  assert.equal(databaseQuotaErrorFrom('duplicate key'), null);
});

test('startMode preserves db_quota_exceeded code as an error screen and never switches to sample mode', async () => {
  const start = await startMode('/app', async () => {
    throw Object.assign(new Error(DATABASE_QUOTA_MESSAGE), { status: 503, code: 'db_quota_exceeded' });
  });
  assert.equal(start.kind, 'error');
  assert.equal(start.code, 'db_quota_exceeded');
  assert.equal(start.message, DATABASE_QUOTA_MESSAGE);
});

test('nextQuotaResetLabels picks the 21st of this month before the 21st and rolls over on/after the 21st', () => {
  assert.deepEqual(nextQuotaResetLabels(new Date('2026-12-15T12:00:00Z')), {
    long: 'December 21, 2026',
    short: 'Dec 21, 2026',
  });
  assert.deepEqual(nextQuotaResetLabels(new Date('2026-12-21T00:00:00Z')), {
    long: 'January 21, 2027',
    short: 'Jan 21, 2027',
  });
  assert.deepEqual(nextQuotaResetLabels(new Date('2027-03-25T18:00:00Z')), {
    long: 'April 21, 2027',
    short: 'Apr 21, 2027',
  });
});
