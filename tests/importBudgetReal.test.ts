// The festivals and tour saves and dry runs on the real Supabase stores (tests/helpers/fakeSupabase.ts), with a
// catalog the size of production, inside one Workers Free request (45 subrequests). importBudget.test.ts charges
// one per store method; these count every query the stores really make.
import assert from 'node:assert/strict';
import test from 'node:test';
import { inWorkerBudget } from './helpers/fakeSupabase.ts';
import { prodSupabase } from './helpers/prodSeed.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { createSupabaseBrandStore } from '../src/server/brands/store.ts';
import { createSupabaseFestivalImportStore } from '../src/server/festivals/store.ts';
import { commitFestivalsChunk } from '../src/server/festivals/commit.ts';
import { dryRunFestivals } from '../src/server/festivals/dryRun.ts';

const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer,lineup';
const ROWS = Array.from({ length: 30 }, (_, i) => `Nova Fest ${i},,Artist 00${String(i).padStart(2, '0')},2027-05-${String((i % 28) + 1).padStart(2, '0')},,Nova Park ${i},Los Angeles,CA,US,Brand 00${String(i).padStart(2, '0')},Record 0000,Artist 01${String(i).padStart(2, '0')} b2b Alias 0012`);
const FILE = [HEADER, ...ROWS].join('\n');

function stores() {
  const fake = prodSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  return { fake, store, brands: createSupabaseBrandStore(fake.db as any), log: createSupabaseFestivalImportStore(fake.db as any) };
}

test('festivals dry run of a 30-row file fits one Workers Free request', async () => {
  const { fake, store, brands } = stores();
  const run = await inWorkerBudget(() => dryRunFestivals(store, brands, FILE, { organizations: store }));
  console.log(`festivals dry run: ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${fake.rowsRead.n} rows read, ${Math.round(fake.bytesRead.n / 1024)} KB`);
  assert.equal(run.error, undefined, String(run.error));
  assert.ok(run.used <= 41, `${run.used} subrequests`);
  assert.ok(fake.bytesRead.n <= 450_000, `${fake.bytesRead.n} bytes read`);
});

test('festivals save of one row on the real stores fits one Workers Free request', async () => {
  const { fake, store, brands, log } = stores();
  let n = 0;
  const run = await inWorkerBudget(() =>
    commitFestivalsChunk({
      store, brands, log, organizations: store, actor: 'owner:test', batchId: null, filename: 'la.csv', csv: FILE, lines: [2], decisions: {},
      now: '2026-12-14T08:00:00.000Z', newId: () => `id-${++n}`,
    }),
  );
  console.log(`festivals one row (real store): ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${fake.rowsRead.n} rows read, ${Math.round(fake.bytesRead.n / 1024)} KB; ${fake.calls.join(', ')}`);
  assert.equal(run.error, undefined, String(run.error));
  assert.ok(run.used <= 41, `${run.used} subrequests`);
  // 66.4: festival series without the summary function's edition counts, and organizations only.
  assert.ok(!fake.calls.includes('rpc list_canonical_series_summary'), 'no series summary (edition counts) on save');
  assert.ok(fake.rowsRead.n < 1914, `${fake.rowsRead.n} rows read (1,914 before 66.4)`);
  assert.ok(fake.bytesRead.n <= 230_000, `${fake.bytesRead.n} bytes read`);
});

test('festivals catalog read keeps organizations only and festival series', async () => {
  const { fake, store, brands } = stores();
  // A festival named like a tour series is new: tours never match a festival row.
  const csv = [HEADER, 'Festival 0000,,Artist 0001,2027-05-01,,Nova Park,Los Angeles,CA,US,,Record 0000,',
    'Festival 0001,,Artist 0001,2027-05-02,,Nova Park,Los Angeles,CA,US,,Record 0001,'].join('\n');
  const dry = await dryRunFestivals(store, brands, csv, { organizations: store });
  const byName = new Map(dry.groups.map((g) => [g.festivalName, g] as const));
  assert.equal(byName.get('Festival 0000')?.series?.kind, 'new', 'fest-0000 is a tour in the seed');
  assert.deepEqual(byName.get('Festival 0001')?.series, { kind: 'existing', slug: 'fest-0001' });
  assert.equal(byName.get('Festival 0000')?.organizerMatches[0]?.kind, 'existing', 'Record 0000 is an organization');
  assert.notEqual(byName.get('Festival 0001')?.organizerMatches[0]?.kind, 'existing', 'Record 0001 is a venue, not an organizer');
  assert.ok(!fake.calls.includes('rpc list_canonical_series_summary'));
});

// Tour import: an 86-night tour file (the size of the Max Styler 2026 file), through the routes, as the owner.
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { tourRouter } from '../src/server/tours/routes.ts';

const TOUR_HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,stop_type,lineup,status,source_url,notes';
const TOUR = [TOUR_HEADER, ...Array.from({ length: 86 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 18 + i * 3)).toISOString().slice(0, 10);
  return `Test 2026 World Tour,Leg ${Math.floor(i / 20)},Artist 0042,${d},,Venue ${String(i).padStart(4, '0')},City ${i},ST,USA,headline_stop,Artist 01${String(i % 90).padStart(2, '0')},scheduled,,`;
})].join('\n');

function tourApp() {
  const fake = prodSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u1' } as any, store as any, next));
  app.use('/api', tourRouter(store));
  const post = (url: string, body: unknown) =>
    dispatch(app, { url: `/api${url}`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } as any);
  return { fake, post };
}

test('tour dry run of an 86-night file fits one Workers Free request', async () => {
  const { fake, post } = tourApp();
  const run = await inWorkerBudget(async () => {
    const r = await post('/manage/canonical/tours/import/dry-run', { seriesName: 'Test 2026 World Tour', csv: TOUR });
    return { status: r.status, body: (await r.json()) as any };
  });
  console.log(`tour dry run: ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${fake.rowsRead.n} rows read, ${Math.round(fake.bytesRead.n / 1024)} KB`);
  assert.equal(run.error, undefined, String(run.error));
  assert.equal(run.value!.status, 200, JSON.stringify(run.value!.body).slice(0, 300));
  assert.ok(run.used <= 41, `${run.used} subrequests`);
  assert.ok(fake.bytesRead.n <= 475_000, `${fake.bytesRead.n} bytes read`);
});

test('tour save of 3 nights fits one Workers Free request', async () => {
  const { fake, post } = tourApp();
  const run = await inWorkerBudget(async () => {
    const r = await post('/manage/canonical/tours/import/commit', { seriesName: 'Test 2026 World Tour', csv: TOUR, lines: [2, 3, 4] });
    return { status: r.status, body: (await r.json()) as any };
  });
  console.log(`tour save 3 nights: ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${fake.rowsRead.n} rows read, ${Math.round(fake.bytesRead.n / 1024)} KB`);
  assert.equal(run.error, undefined, String(run.error));
  assert.equal(run.value!.status, 200, JSON.stringify(run.value!.body).slice(0, 300));
  assert.ok(run.used <= 45, `${run.used} subrequests`);
  assert.ok(fake.bytesRead.n <= 190_000, `${fake.bytesRead.n} bytes read`);
});
