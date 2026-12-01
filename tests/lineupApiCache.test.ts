import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearApiCache, eventsApi, genresApi } from '../src/services/lineupApi.ts';

function withMockFetch(
  t: { after: (fn: () => void) => void },
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, method: (init?.method ?? 'GET').toUpperCase() });
    return handler(url, init);
  }) as typeof fetch;
  t.after(() => {
    clearApiCache();
    globalThis.fetch = original;
  });
  return calls;
}

test('lineupApi: caches safe GET endpoints and deduplicates concurrent in-flight requests', async (t) => {
  clearApiCache();
  const calls = withMockFetch(t, () =>
    new Response(JSON.stringify({ genres: {}, source: {}, map: {}, overrides: [] }), { status: 200 }),
  );
  // 5 concurrent mounts hit the network only once.
  const results = await Promise.all(Array.from({ length: 5 }, () => genresApi.list()));
  assert.equal(results.length, 5);
  assert.equal(calls.length, 1);

  // Subsequent mount within TTL is served from cache.
  await genresApi.list();
  assert.equal(calls.length, 1);
});

test('lineupApi: bypasses cache on poll endpoints and invalidates cache on mutations', async (t) => {
  clearApiCache();
  const calls = withMockFetch(t, (url) => {
    if (url === '/api/events') return new Response(JSON.stringify({ events: [], lineups: {}, editions: {} }), { status: 200 });
    if (url === '/api/events/poll') return new Response(JSON.stringify({ events: [], lineups: {}, editions: {} }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });

  await eventsApi.list();
  await eventsApi.list();
  assert.equal(calls.filter((c) => c.url === '/api/events' && c.method === 'GET').length, 1);

  // Polling endpoints are never cached.
  await eventsApi.pollAll([]);
  await eventsApi.pollAll([]);
  assert.equal(calls.filter((c) => c.url === '/api/events/poll').length, 2);

  // A mutation clears the GET cache so the next read fetches fresh data.
  await eventsApi.create('Coachella 2026');
  await eventsApi.list();
  assert.equal(calls.filter((c) => c.url === '/api/events' && c.method === 'GET').length, 2);
});
