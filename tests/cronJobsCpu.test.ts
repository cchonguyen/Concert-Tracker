// The hourly cron (minute 0) re-queued MusicBrainz-503 artist jobs by reading every lookup job with its log and
// facts: about 90 ms of CPU a run on Workers Free (about 10 allowed; live logs 2026-12-13). The portrait sweep
// (minute 50) did the same to find an active portrait job. Both now let the database filter by kind and status.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { requeueFailedResolveArtists } from '../src/server/lineup/pipeline.ts';
import { enqueuePortraitResolution } from '../src/server/portraits/job.ts';

const NOW = new Date('2026-12-14T01:00:00Z');

function seeded() {
  const fake = fakeSupabase();
  const log = Array.from({ length: 100 }, (_, i) => ({ at: NOW.toISOString(), message: `step ${i}` }));
  const kinds = ['lineup', 'lineup', 'lineup', 'resolve_portraits', 'resolve_artists'];
  fake.seed('lookup_jobs', Array.from({ length: 375 }, (_, i) => ({
    id: `j${i}`, kind: kinds[i % kinds.length], edition_key: 'k', status: i === 4 ? 'failed' : 'confirmed', stage: 'done', input: { eventName: 'x', year: 2026 },
    attempts: 3, last_error: i === 4 ? 'MusicBrainz 503' : null, pending_extraction: [], discovery_done: true, facts: {}, log,
    created_at: new Date(NOW.getTime() - i * 60_000).toISOString(), updated_at: NOW.toISOString(),
  })));
  return fake;
}

test('the minute-0 re-queue reads only failed artist jobs, not every job', async () => {
  const fake = seeded();
  const store = new SupabaseLineupStore(fake.db as any);
  const run = await inWorkerBudget(() => requeueFailedResolveArtists({ store, now: () => NOW } as any));
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, ['j4']);
  assert.ok(fake.rowsRead.n <= 1, `read ${fake.rowsRead.n} job rows`);
});

test('the portrait sweep finds the active portrait job without reading every job', async () => {
  const fake = seeded();
  fake.tables.get('lookup_jobs')![303].status = 'waiting_quota'; // an old active portrait job, past the newest 100
  const store = new SupabaseLineupStore(fake.db as any);
  const run = await inWorkerBudget(() => enqueuePortraitResolution(store, NOW));
  assert.equal(run.error, undefined);
  assert.equal(run.value!.id, 'j303', 'no duplicate job beside an active one');
  assert.ok(fake.rowsRead.n <= 5, `read ${fake.rowsRead.n} job rows`);
});
