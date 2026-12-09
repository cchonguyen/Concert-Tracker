import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseTourCsv } from '../src/server/tours/csv.ts';
import {
  FESTIVALS_CSV_HEADER,
  festivalsCsvTemplate,
  festivalsDefaultYears,
  festivalsPrompt,
} from '../src/services/festivalsPrompt.ts';
import {
  commitFestivalsImport,
  dryRunFestivalsImport,
  listFestivalsImportBatches,
  undoFestivalsImportBatch,
} from '../src/services/festivalsImportApi.ts';

const FIXED = new Date(2026, 5, 15); // 15 June 2026 (local time)

test('default region and years come from the fixed date', () => {
  const text = festivalsPrompt(undefined, undefined, FIXED);
  assert.match(text, /in the Los Angeles area in 2026-2027,/);
  assert.equal(festivalsDefaultYears(FIXED), '2026-2027');
});

test('blank region and years fall back to the defaults', () => {
  const text = festivalsPrompt('   ', '  ', FIXED);
  assert.match(text, /in the Los Angeles area in 2026-2027,/);
});

test('custom region and years appear in the prompt', () => {
  const text = festivalsPrompt('Bay Area', '2025-2027', FIXED);
  assert.match(text, /in the Bay Area in 2025-2027,/);
  assert.doesNotMatch(text, /Los Angeles area/);
});

test('the prompt carries the no-guessing and source rules', () => {
  const text = festivalsPrompt(undefined, undefined, FIXED);
  assert.match(text, /Never guess/);
  assert.match(text, /Leave out an edition whose first day is not announced/);
  assert.match(text, /source_url/);
  assert.match(text, /official/);
  assert.match(text, /one row per weekend/i);
  assert.match(text, /ISO-3166-1 alpha-2/);
  assert.match(text, /double quotes/);
});

test('the prompt ends with the header row and names the brand and organizer columns', () => {
  const text = festivalsPrompt(undefined, undefined, FIXED);
  assert.ok(text.endsWith(FESTIVALS_CSV_HEADER));
  assert.match(text, /brand is/);
  assert.match(text, /organizer is/);
});

test('the template is the header line and a newline', () => {
  assert.equal(festivalsCsvTemplate(), `${FESTIVALS_CSV_HEADER}\n`);
});

test('the header and a sample row parse in festival mode with no errors', () => {
  const sample = [
    'Sample Fest,Sample Brand,Sample Co,Weekend 1,2027-04-10,2027-04-11,,Sample Park,Pasadena,CA,US,Artist A b2b Artist B,"Artist C|Artist D",scheduled,https://example.com/lineup,"Late set, extended"',
  ];
  const parsed = parseTourCsv([FESTIVALS_CSV_HEADER, ...sample].join('\n'), undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 1);
  const row = parsed.rows[0];
  assert.equal(row.brand, 'Sample Brand');
  assert.equal(row.organizer, 'Sample Co');
  assert.equal(row.weekend, 1);
  assert.equal(row.tourName, 'Sample Fest');
  assert.equal(row.date, '2027-04-10');
  assert.equal(row.endDate, '2027-04-11');
  assert.equal(row.sourceUrl, 'https://example.com/lineup');
});

test('the template header alone parses in festival mode without errors', () => {
  const parsed = parseTourCsv(festivalsCsvTemplate(), undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 0);
});

// The client wrappers: stub fetch and check each path, method and body.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(reply: unknown = {}, status = 200): Array<{ url: string; init?: RequestInit }> {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(reply), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

test('dry run posts csv and filename to the dry-run route', async () => {
  const calls = stubFetch({ groups: [] });
  await dryRunFestivalsImport({ csv: FESTIVALS_CSV_HEADER, filename: 'f.csv' });
  assert.equal(calls[0].url, '/api/manage/festivals-import/dry-run');
  assert.equal(calls[0].init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { csv: FESTIVALS_CSV_HEADER, filename: 'f.csv' });
});

test('commit posts the chunk to the commit route', async () => {
  const calls = stubFetch({});
  await commitFestivalsImport({
    csv: FESTIVALS_CSV_HEADER,
    filename: 'f.csv',
    batchId: 'b1',
    lines: [2, 3],
    decisions: { ticks: [], picks: {}, sameEvent: {} },
  });
  assert.equal(calls[0].url, '/api/manage/festivals-import/commit');
  assert.equal(JSON.parse(String(calls[0].init?.body)).batchId, 'b1');
});

test('list batches gets the batches route', async () => {
  const calls = stubFetch({ batches: [] });
  const out = await listFestivalsImportBatches();
  assert.equal(calls[0].url, '/api/manage/festivals-import/batches');
  assert.equal(calls[0].init?.method, undefined);
  assert.deepEqual(out, { batches: [] });
});

test('undo posts to the batch undo route with the id encoded', async () => {
  const calls = stubFetch({ remaining: 3 });
  const out = await undoFestivalsImportBatch('a/b');
  assert.equal(calls[0].url, '/api/manage/festivals-import/batches/a%2Fb/undo');
  assert.equal(calls[0].init?.method, 'POST');
  assert.equal(out.remaining, 3);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { after: null });
});

test('a server error surfaces its error message', async () => {
  stubFetch({ error: 'Owner only.' }, 403);
  await assert.rejects(listFestivalsImportBatches(), /Owner only\./);
});
