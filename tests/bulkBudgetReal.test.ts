// More bulk paths on the real Supabase store with a production-sized catalog (tests/helpers/prodSeed.ts), each
// inside one Workers Free request (45 subrequests; tests/helpers/fakeSupabase.ts charges one per query).
import assert from 'node:assert/strict';
import test from 'node:test';
import { inWorkerBudget } from './helpers/fakeSupabase.ts';
import { prodSupabase, PROD } from './helpers/prodSeed.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { applyGenresCsv, previewGenresCsv } from '../src/server/events/genreCsvApply.ts';
import { planFormatFill, applyFormatFill, FORMAT_FILL_BATCH } from '../src/server/events/formatFill.ts';
import { planVenueFill, applyVenueFill } from '../src/server/canon/venueFill.ts';

const NOW = new Date('2026-12-14T08:00:00Z');
const report = (what: string, run: { used: number; cpuMs: number }, rows: number, bytes: number) =>
  console.log(`${what}: ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${rows} rows read, ${Math.round(bytes / 1024)} KB`);

const genreRows = Array.from({ length: 2300 }, (_, i) => ({ line: i + 2, name: `Artist ${String(i).padStart(4, '0')}`, newGenres: 'house; techno' }));

test('genres CSV preview and apply of 2,300 rows fit one request each', async () => {
  for (const step of ['preview', 'apply'] as const) {
    const fake = prodSupabase({ rpc: { artist_genres_write: () => [], seen_act_names: () => [] } });
    const store = new SupabaseLineupStore(fake.db as any);
    const run = await inWorkerBudget<unknown>(() => (step === 'preview' ? previewGenresCsv(store, { rows: genreRows }) : applyGenresCsv(store, { rows: genreRows }, NOW)));
    report(`genres CSV ${step}`, run, fake.rowsRead.n, fake.bytesRead.n);
    assert.equal(run.error, undefined, String(run.error));
    assert.ok(run.used <= 41, `${run.used} subrequests`);
    assert.ok(fake.bytesRead.n <= 320_000, `${fake.bytesRead.n} bytes read`);
  }
});

test('Fill Formats preview and one apply batch fit one request each', async () => {
  const fake = prodSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const plan = await inWorkerBudget(() => planFormatFill(store));
  report('Fill Formats preview', plan, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(plan.error, undefined, String(plan.error));
  assert.ok(plan.used <= 41);
  assert.ok(fake.bytesRead.n <= 175_000, `${fake.bytesRead.n} bytes read`);
  const beforeApplyBytes = fake.bytesRead.n;
  const ids = Array.from({ length: FORMAT_FILL_BATCH }, (_, i) => `ed-${String(i).padStart(4, '0')}`);
  const apply = await inWorkerBudget(() => applyFormatFill(store, { editionIds: ids }));
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Fill Formats apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.used <= 8, `${apply.used} subrequests (headerOnly)`);
  assert.ok(applyBytes <= 40_000, `${applyBytes} bytes read`);
});

test('Fill locations preview and apply stay inside one request and say what is left', async () => {
  const fake = prodSupabase();
  for (const e of fake.tables.get('event_editions')!) { e.city = null; e.region = null; e.country = null; }
  const store = new SupabaseLineupStore(fake.db as any);
  const plan = await inWorkerBudget(() => planVenueFill(store));
  report('Fill locations preview', plan, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(plan.error, undefined, String(plan.error));
  assert.ok(plan.used <= 41);
  assert.ok(fake.bytesRead.n <= 175_000, `${fake.bytesRead.n} bytes read`);
  const beforeApplyBytes = fake.bytesRead.n;
  const ids = Array.from({ length: PROD.editions }, (_, i) => `ed-${String(i).padStart(4, '0')}`);
  const apply = await inWorkerBudget(() => applyVenueFill(store, { editionIds: ids }));
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Fill locations apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.used <= 45);
  assert.ok(applyBytes <= 10_000, `${applyBytes} bytes read`);
  assert.ok(apply.value!.left > 0 || apply.value!.filled.length === ids.length);
});
