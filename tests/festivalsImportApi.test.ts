import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitFestivalsImport } from '../src/services/festivalsImportApi.ts';

// Charlie's save stopped on 2026-12-09 when Cloudflare cut one request off (free-plan CPU limit). A row of an
// import under way is tried again; saving a row twice adds nothing.
function fakeFetch(statuses: number[]) {
  const seen: number[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    const status = statuses[seen.length] ?? 200;
    seen.push(status);
    const body = status === 200 ? { batchId: 'b1', committedLines: [3], pendingLines: [], skipped: [], kept: [], counts: {} } : { error: 'Worker exceeded CPU time limit.' };
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { seen, restore: () => { globalThis.fetch = original; } };
}

const body = (batchId: string | null) => ({ csv: 'x', filename: 'la.csv', batchId, lines: [3], decisions: {} });
const noWait = async () => {};

test('a row of a batch under way is retried after a server failure', async () => {
  const f = fakeFetch([503, 500, 200]);
  try {
    const out = await commitFestivalsImport(body('b1') as any, [1, 1], noWait);
    assert.equal(out.batchId, 'b1');
    assert.deepEqual(f.seen, [503, 500, 200]);
  } finally { f.restore(); }
});

test('it gives up after the last wait and shows the error', async () => {
  const f = fakeFetch([503, 503, 503, 200]);
  try {
    await assert.rejects(commitFestivalsImport(body('b1') as any, [1, 1], noWait), /CPU time/);
    assert.equal(f.seen.length, 3);
  } finally { f.restore(); }
});

test('the first row (no batch yet) and refusals (4xx) are not retried', async () => {
  const first = fakeFetch([503, 200]);
  try {
    await assert.rejects(commitFestivalsImport(body(null) as any, [1, 1], noWait));
    assert.equal(first.seen.length, 1);
  } finally { first.restore(); }
  const refused = fakeFetch([400, 200]);
  try {
    await assert.rejects(commitFestivalsImport(body('b1') as any, [1, 1], noWait));
    assert.equal(refused.seen.length, 1);
  } finally { refused.restore(); }
});

test('a cut-off row is retried for several minutes and each retry is reported', async () => {
  const { COMMIT_RETRY_WAITS_MS } = await import('../src/services/festivalsImportApi.ts');
  const total = COMMIT_RETRY_WAITS_MS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 5 * 60_000, `retries cover ${total} ms`);
  const seen: number[] = [];
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls < 3) return new Response(JSON.stringify({ error: 'Request failed (503)' }), { status: 503 });
    return new Response(JSON.stringify({ batchId: 'b1', committedLines: [3], pendingLines: [], skipped: [], kept: [], counts: {} }), { status: 200 });
  }) as typeof fetch;
  try {
    await commitFestivalsImport(body('b1') as any, [1, 1, 1], async () => {}, (attempt) => seen.push(attempt));
    assert.deepEqual(seen, [1, 2]);
  } finally {
    globalThis.fetch = original;
  }
});
