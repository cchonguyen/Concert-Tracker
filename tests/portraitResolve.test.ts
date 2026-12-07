import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BinaryFetchError,
  DEFAULT_BINARY_MAX_BYTES,
  HOST_INTERVAL_MS,
  SECRET_ENV,
  detectImageMime,
  fetchBinary,
  redactSecrets,
} from '../src/server/lineup/http.ts';
import {
  MusicBrainzUnavailableError,
  artistUrlRels,
  parseArtistUrlRels,
} from '../src/server/lineup/musicbrainz.ts';
import { cachingFetcher } from '../src/server/lineup/responseCache.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { FetchResponse, Fetcher } from '../src/server/lineup/types.ts';
import {
  SPOTIFY_BREAKER_KEY,
  SPOTIFY_BREAKER_MIN_COOLDOWN_SEC,
  clearSpotifyTokenCache,
  createInMemoryQuotaStore,
  fetchSpotifyArtistsBatch,
  parseSpotifyArtistId,
  selectSpotifyPortraitImage,
  spotifyDailyBudgetKey,
} from '../src/server/portraits/spotify.ts';
import {
  isFastPathEligible,
  resolveArtistPortraitBatch,
  summarizeResolutionFunnel,
} from '../src/server/portraits/resolve.ts';
import { enqueuePortraitResolution, runResolvePortraits } from '../src/server/portraits/job.ts';
import type { PortraitStorage } from '../src/server/portraits/storage.ts';
import {
  parseCliArgs,
  renderAuditHtml,
  runFixtureAudit,
  sampleDiverseRows,
} from '../scripts/portrait-sample-audit.ts';

// Minimal genuine magic-byte payloads (including high non-UTF8 bytes to verify zero TextDecoder corruption).
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x80, 0xfe, 0xff, 0xd9]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const INVALID_WEPB = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x50, 0x42, 0x56, 0x50, 0x38, 0x20]);

const NO_WAIT = async () => {};

function makeTokenFetch(
  status = 200,
  opts?: { retryAfter?: string; onCall?: () => void },
): typeof fetch {
  return async () => {
    opts?.onCall?.();
    if (status === 429) {
      return new Response('Too Many Requests', {
        status: 429,
        headers: opts?.retryAfter ? { 'retry-after': opts.retryAfter } : {},
      });
    }
    return new Response(JSON.stringify({ access_token: 'tok-test-123', expires_in: 3600 }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
}

function makeSpotifyId(n: number): string {
  return `sp${String(n).padStart(20, '0')}`;
}

test('http: Spotify host spacing and SPOTIFY_CLIENT_SECRET redaction are configured', () => {
  assert.equal(HOST_INTERVAL_MS['musicbrainz.org'], 1500);
  assert.equal(HOST_INTERVAL_MS['accounts.spotify.com'], 500);
  assert.equal(HOST_INTERVAL_MS['api.spotify.com'], 300);
  assert.equal(HOST_INTERVAL_MS['i.scdn.co'], 200);
  assert.ok(SECRET_ENV.includes('SPOTIFY_CLIENT_SECRET'));

  const prev = process.env.SPOTIFY_CLIENT_SECRET;
  try {
    process.env.SPOTIFY_CLIENT_SECRET = 'super-secret-spotify-value-12345';
    const cleaned = redactSecrets('Failed with super-secret-spotify-value-12345 in error');
    assert.ok(!cleaned.includes('super-secret-spotify-value-12345'));
    assert.ok(cleaned.includes('REDACTED'));
  } finally {
    if (prev === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
    else process.env.SPOTIFY_CLIENT_SECRET = prev;
  }
});

test('eligibility: missing or blank mbid is rejected with no_mbid and zero HTTP calls', async () => {
  let calls = 0;
  const fetcher: Fetcher = {
    async get(url) {
      calls++;
      throw new Error(`Unexpected fetch: ${url}`);
    },
  };
  const out = await resolveArtistPortraitBatch(
    [
      { key: 'a', name: 'Artist A' },
      { key: 'b', name: 'Artist B', mbid: null },
      { key: 'c', name: 'Artist C', mbid: '   ' },
    ],
    { fetcher, waitTurn: NO_WAIT },
  );
  assert.equal(calls, 0);
  assert.equal(out.results.length, 3);
  for (const r of out.results) {
    assert.equal(r.status, 'missing');
    assert.equal(r.error, 'no_mbid');
    assert.equal(r.hasWikidataRel, false);
    assert.deepEqual(r.steps, []);
  }
});

test('Stage A: artistUrlRels extracts open/play Spotify IDs, skips ended/non-artist URLs, and notes passive hasWikidataRel', async () => {
  const openRes = parseArtistUrlRels('mbid-1', [
    { type: 'free streaming', 'target-type': 'url', ended: true, url: { resource: 'https://open.spotify.com/artist/0000000000000000000000' } },
    { type: 'free streaming', 'target-type': 'url', url: { resource: 'https://open.spotify.com/album/1111111111111111111111' } },
    { type: 'free streaming', 'target-type': 'url', url: { resource: 'https://open.spotify.com/artist/3dz0NnIZhtKKeXZxLOxCam?si=abc' } },
    { type: 'wikidata', 'target-type': 'url', url: { resource: 'https://www.wikidata.org/wiki/Q1050602' } },
  ]);
  assert.equal(openRes.spotifyId, '3dz0NnIZhtKKeXZxLOxCam');
  assert.equal(openRes.spotifyUrl, 'https://open.spotify.com/artist/3dz0NnIZhtKKeXZxLOxCam');
  assert.equal(openRes.hasWikidataRel, true);

  const playRes = parseArtistUrlRels('mbid-2', [
    { type: 'streaming', 'target-type': 'url', url: { resource: 'https://play.spotify.com/artist/4pb4rqWSoGUgxm63xmJ8xc/' } },
  ]);
  assert.equal(playRes.spotifyId, '4pb4rqWSoGUgxm63xmJ8xc');
  assert.equal(playRes.spotifyUrl, 'https://open.spotify.com/artist/4pb4rqWSoGUgxm63xmJ8xc');
  assert.equal(playRes.hasWikidataRel, false);

  const noSpotifyWithWd = parseArtistUrlRels('mbid-3', [
    { type: 'wikidata', 'target-type': 'url', url: { resource: 'https://wikidata.org/wiki/Q42' } },
  ]);
  assert.equal(noSpotifyWithWd.spotifyId, undefined);
  assert.equal(noSpotifyWithWd.hasWikidataRel, true);

  assert.equal(parseSpotifyArtistId('https://play.spotify.com/artist/4pb4rqWSoGUgxm63xmJ8xc'), '4pb4rqWSoGUgxm63xmJ8xc');
  assert.equal(parseSpotifyArtistId('spotify:artist:4pb4rqWSoGUgxm63xmJ8xc'), '4pb4rqWSoGUgxm63xmJ8xc');
  assert.equal(parseSpotifyArtistId('4pb4rqWSoGUgxm63xmJ8xc'), '4pb4rqWSoGUgxm63xmJ8xc');
  assert.equal(parseSpotifyArtistId('not-a-valid-id'), null);

  // Verify responseCache integration + zero Wikidata fetches
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-mb-cache-')));
  const requestedUrls: string[] = [];
  const rawFetcher: Fetcher = {
    async get(url) {
      requestedUrls.push(url);
      return {
        url,
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          relations: [
            { type: 'wikidata', 'target-type': 'url', url: { resource: 'https://www.wikidata.org/wiki/Q1050602' } },
          ],
        }),
      };
    },
  };
  const cached = cachingFetcher(rawFetcher, store, () => new Date('2026-12-07T00:00:00Z'));
  const first = await artistUrlRels(cached, 'mbid-cached');
  const second = await artistUrlRels(cached, 'mbid-cached');
  assert.equal(first.hasWikidataRel, true);
  assert.equal(second.hasWikidataRel, true);
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].includes('https://musicbrainz.org/ws/2/artist/mbid-cached?inc=url-rels&fmt=json'));
  assert.ok(!requestedUrls.some((u) => u.includes('wikidata.org')));
});

test('Stage A: MusicBrainz 503/429 throws MusicBrainzUnavailableError and pauses remaining artists without marking missing', async () => {
  clearSpotifyTokenCache();
  const mb503Fetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mbid-ok')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${makeSpotifyId(1)}` } },
            ],
          }),
        };
      }
      if (url.includes('mbid-503')) {
        return { url, status: 503, headers: { 'retry-after': '120' }, body: 'Service Unavailable' };
      }
      if (url.startsWith('https://api.spotify.com/v1/artists/')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            id: makeSpotifyId(1),
            images: [{ url: 'https://i.scdn.co/image/ok320', width: 320, height: 320 }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };

  await assert.rejects(
    () => artistUrlRels(mb503Fetcher, 'mbid-503'),
    (err: unknown) => err instanceof MusicBrainzUnavailableError && err.retryAfterSeconds === 120,
  );

  const now = new Date('2026-12-07T10:00:00.000Z');
  const out = await resolveArtistPortraitBatch(
    [
      { key: 'ok', name: 'Ok Artist', mbid: 'mbid-ok' },
      { key: 'fail503', name: 'Paused Artist', mbid: 'mbid-503' },
      { key: 'after', name: 'Unreached Artist', mbid: 'mbid-after' },
    ],
    {
      fetcher: mb503Fetcher,
      downloadImages: false,
      tokenFetch: makeTokenFetch(200),
      spotifyClientId: 'cid',
      spotifyClientSecret: 'csec',
      waitTurn: NO_WAIT,
      now: () => now,
    },
  );

  assert.equal(out.paused?.reason, 'mb_unavailable');
  assert.equal(out.paused?.retryAt, '2026-12-07T10:02:00.000Z');
  assert.equal(out.results[0].status, 'ready');
  assert.equal(out.results[1].status, 'paused');
  assert.equal(out.results[1].error, 'mb_unavailable');
  assert.equal(out.results[2].status, 'paused');
  assert.equal(out.results[2].error, 'mb_unavailable');
});

test('Stage B: image selection prefers smallest square >= 300, then >= 256, then largest >= 96, rejecting non-square/small/http', () => {
  assert.equal(
    selectSpotifyPortraitImage([
      { url: 'https://i.scdn.co/640', width: 640, height: 640 },
      { url: 'https://i.scdn.co/320', width: 320, height: 320 },
      { url: 'https://i.scdn.co/160', width: 160, height: 160 },
    ])?.url,
    'https://i.scdn.co/320',
  );

  assert.equal(
    selectSpotifyPortraitImage([
      { url: 'https://i.scdn.co/640', width: 640, height: 640 },
      { url: 'https://i.scdn.co/160', width: 160, height: 160 },
    ])?.url,
    'https://i.scdn.co/640',
  );

  assert.equal(
    selectSpotifyPortraitImage([
      { url: 'https://i.scdn.co/280', width: 280, height: 280 },
      { url: 'https://i.scdn.co/260', width: 260, height: 260 },
      { url: 'https://i.scdn.co/160', width: 160, height: 160 },
    ])?.url,
    'https://i.scdn.co/260',
  );

  assert.equal(
    selectSpotifyPortraitImage([
      { url: 'https://i.scdn.co/120', width: 120, height: 120 },
      { url: 'https://i.scdn.co/200', width: 200, height: 200 },
    ])?.url,
    'https://i.scdn.co/200',
  );

  assert.equal(selectSpotifyPortraitImage([{ url: 'https://i.scdn.co/64', width: 64, height: 64 }]), null);
  assert.equal(selectSpotifyPortraitImage([{ url: 'http://i.scdn.co/320', width: 320, height: 320 }]), null);
  assert.equal(selectSpotifyPortraitImage([{ url: 'https://i.scdn.co/banner', width: 1000, height: 200 }]), null);
  assert.equal(selectSpotifyPortraitImage([]), null);

  // Unknown dimensions accepted only as last resort when no dimensioned candidates exist
  assert.equal(
    selectSpotifyPortraitImage([{ url: 'https://i.scdn.co/unknown', width: null, height: null }])?.url,
    'https://i.scdn.co/unknown',
  );
});

test('Stage B: calls GET /v1/artists/{id} sequentially, deduplicates IDs, caches OAuth token, and handles empty images & 404 cleanly', async () => {
  clearSpotifyTokenCache();
  const id1 = makeSpotifyId(1);
  const id2 = makeSpotifyId(2);
  const id3 = makeSpotifyId(3);
  const id404 = makeSpotifyId(404);
  const requestedUrls: string[] = [];
  let tokenCalls = 0;

  const fetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      requestedUrls.push(url);
      if (url === `https://api.spotify.com/v1/artists/${id404}`) {
        return { url, status: 404, headers: {}, body: JSON.stringify({ error: { status: 404, message: 'Non existing id' } }) };
      }
      const id = url.slice('https://api.spotify.com/v1/artists/'.length);
      return {
        url,
        status: 200,
        headers: {},
        body: JSON.stringify({
          id,
          name: `Artist ${id}`,
          images: id === id3
            ? []
            : [
                { url: `https://i.scdn.co/${id}-640`, width: 640, height: 640 },
                { url: `https://i.scdn.co/${id}-320`, width: 320, height: 320 },
              ],
        }),
      };
    },
  };

  const quotaStore = createInMemoryQuotaStore();
  const now = new Date('2026-12-07T12:00:00.000Z');
  const res = await fetchSpotifyArtistsBatch([id1, id2, id1, id3, id404], {
    fetcher,
    quotaStore,
    clientId: 'cid-single',
    clientSecret: 'csec-single',
    tokenFetch: makeTokenFetch(200, { onCall: () => tokenCalls++ }),
    waitTurn: NO_WAIT,
    now: () => now,
  });

  assert.equal(res.status, 'ok');
  assert.equal(res.callsMade, 4);
  assert.deepEqual(requestedUrls, [
    `https://api.spotify.com/v1/artists/${id1}`,
    `https://api.spotify.com/v1/artists/${id2}`,
    `https://api.spotify.com/v1/artists/${id3}`,
    `https://api.spotify.com/v1/artists/${id404}`,
  ]);
  assert.equal(tokenCalls, 1);
  assert.equal(res.artists.get(id1)?.image?.url, `https://i.scdn.co/${id1}-320`);
  assert.equal(res.artists.get(id2)?.image?.url, `https://i.scdn.co/${id2}-320`);
  assert.equal(res.artists.get(id3)?.image, null);
  assert.equal(res.artists.get(id404)?.image, null);

  const savedQuota = await quotaStore.getQuota(spotifyDailyBudgetKey(now));
  assert.equal(savedQuota?.used, 4);

  // Verify 404 maps to missing (spotify_no_image) and 403 maps to failed (spotify_error, never missing) in resolveArtistPortraitBatch
  const mixedFetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mbid-404')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${id404}` } },
            ],
          }),
        };
      }
      if (url.includes('mbid-403')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${id2}` } },
            ],
          }),
        };
      }
      if (url === `https://api.spotify.com/v1/artists/${id404}`) {
        return { url, status: 404, headers: {}, body: JSON.stringify({ error: { status: 404 } }) };
      }
      if (url === `https://api.spotify.com/v1/artists/${id2}`) {
        return { url, status: 403, headers: {}, body: JSON.stringify({ error: { status: 403 } }) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };
  const resolved = await resolveArtistPortraitBatch(
    [
      { key: 'gone', name: 'Gone Artist', mbid: 'mbid-404' },
      { key: 'forbidden', name: 'Forbidden Artist', mbid: 'mbid-403' },
    ],
    {
      fetcher: mixedFetcher,
      downloadImages: false,
      spotifyClientId: 'cid-single',
      spotifyClientSecret: 'csec-single',
      tokenFetch: makeTokenFetch(200),
      waitTurn: NO_WAIT,
      now: () => now,
    },
  );
  assert.equal(resolved.results[0].status, 'missing');
  assert.equal(resolved.results[0].error, 'spotify_no_image');
  assert.equal(resolved.results[1].status, 'failed');
  assert.equal(resolved.results[1].error, 'spotify_error');
});

test('Stage B: unconfigured Spotify credentials pause cleanly and never mark artists missing', async () => {
  const prevId = process.env.SPOTIFY_CLIENT_ID;
  const prevSecret = process.env.SPOTIFY_CLIENT_SECRET;
  delete process.env.SPOTIFY_CLIENT_ID;
  delete process.env.SPOTIFY_CLIENT_SECRET;
  try {
    const fetcher: Fetcher = {
      async get(url) {
        if (url.includes('musicbrainz.org')) {
          return {
            url,
            status: 200,
            headers: {},
            body: JSON.stringify({
              relations: [
                { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${makeSpotifyId(9)}` } },
              ],
            }),
          };
        }
        throw new Error(`Should not call Spotify when unconfigured: ${url}`);
      },
    };
    const out = await resolveArtistPortraitBatch(
      [{ key: 'artist-9', name: 'Artist 9', mbid: 'mbid-9' }],
      { fetcher, waitTurn: NO_WAIT },
    );
    assert.equal(out.paused?.reason, 'spotify_unconfigured');
    assert.equal(out.results[0].status, 'paused');
    assert.equal(out.results[0].error, 'spotify_unconfigured');
    assert.equal(out.results[0].spotifyId, makeSpotifyId(9));
  } finally {
    if (prevId !== undefined) process.env.SPOTIFY_CLIENT_ID = prevId;
    if (prevSecret !== undefined) process.env.SPOTIFY_CLIENT_SECRET = prevSecret;
  }
});

test('Stage B: daily budget persists in quotaStore, preserves mid-batch results, and pauses remaining artists without marking missing', async () => {
  clearSpotifyTokenCache();
  const ids = [makeSpotifyId(100), makeSpotifyId(101), makeSpotifyId(102), makeSpotifyId(103)];
  const now = new Date('2026-12-07T15:30:00.000Z');
  const quotaStore = createInMemoryQuotaStore();

  const fetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.startsWith('https://musicbrainz.org/ws/2/artist/')) {
        const idx = Number(url.slice('https://musicbrainz.org/ws/2/artist/mbid-b-'.length).split('?')[0]);
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              { type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${ids[idx]}` } },
            ],
          }),
        };
      }
      const id = url.slice('https://api.spotify.com/v1/artists/'.length);
      return {
        url,
        status: 200,
        headers: {},
        body: JSON.stringify({
          id,
          images: [{ url: `https://i.scdn.co/${id}`, width: 320, height: 320 }],
        }),
      };
    },
  };

  // Budget of 2 resolves the first 2 artists and pauses the remaining 2 mid-batch
  const first = await resolveArtistPortraitBatch(
    ids.map((_id, idx) => ({ key: `b-${idx}`, name: `Budget Artist ${idx}`, mbid: `mbid-b-${idx}` })),
    {
      fetcher,
      quotaStore,
      downloadImages: false,
      spotifyClientId: 'cid-budget',
      spotifyClientSecret: 'csec-budget',
      spotifyDailyBudget: 2,
      tokenFetch: makeTokenFetch(200),
      waitTurn: NO_WAIT,
      now: () => now,
    },
  );

  assert.equal(first.spotifyCallsMade, 2);
  assert.equal(first.paused?.reason, 'budget_exhausted');
  assert.equal(first.paused?.retryAt, '2026-12-08T00:00:00.000Z');
  assert.equal(first.results[0].status, 'ready');
  assert.equal(first.results[1].status, 'ready');
  assert.equal(first.results[2].status, 'paused');
  assert.equal(first.results[2].error, 'budget_exhausted');
  assert.equal(first.results[3].status, 'paused');
  assert.equal(first.results[3].error, 'budget_exhausted');

  const savedQuota = await quotaStore.getQuota(spotifyDailyBudgetKey(now));
  assert.equal(savedQuota?.used, 2);

  // Subsequent call on same UTC day immediately pauses with 0 calls
  const second = await fetchSpotifyArtistsBatch(ids.slice(2), {
    fetcher: {
      async get() {
        throw new Error('Should not hit Spotify when daily budget exhausted');
      },
    },
    quotaStore,
    clientId: 'cid-budget',
    clientSecret: 'csec-budget',
    dailyBudget: 2,
    tokenFetch: makeTokenFetch(200),
    waitTurn: NO_WAIT,
    now: () => now,
  });
  assert.equal(second.status, 'paused');
  if (second.status === 'paused') assert.equal(second.reason, 'budget_exhausted');
  assert.equal(second.callsMade, 0);
});

test('Stage B: Spotify 429 circuit breaker preserves mid-batch results, enforces >=15m floor, honors larger Retry-After, never marks missing, and skips while open', async () => {
  clearSpotifyTokenCache();
  const now = new Date('2026-12-07T16:00:00.000Z');
  const quotaStore = createInMemoryQuotaStore();

  // Case 1: Artist 1 succeeds 200; Artist 2 hits 429 (Retry-After: 30s -> floored to 900s); Artist 3 is unreached
  const spOk = makeSpotifyId(500);
  const sp429 = makeSpotifyId(501);
  const spAfter = makeSpotifyId(502);
  let spotifyCalls = 0;
  const fetcher429: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mbid-rl-ok')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${spOk}` } }],
          }),
        };
      }
      if (url.includes('mbid-rl-429')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${sp429}` } }],
          }),
        };
      }
      if (url.includes('mbid-rl-after')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${spAfter}` } }],
          }),
        };
      }
      spotifyCalls++;
      if (url === `https://api.spotify.com/v1/artists/${spOk}`) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            id: spOk,
            images: [{ url: 'https://i.scdn.co/image/ok-before-429', width: 320, height: 320 }],
          }),
        };
      }
      if (url === `https://api.spotify.com/v1/artists/${sp429}`) {
        return { url, status: 429, headers: { 'retry-after': '30' }, body: 'Rate limited' };
      }
      throw new Error(`Should not call Spotify after mid-batch 429: ${url}`);
    },
  };

  const out1 = await resolveArtistPortraitBatch(
    [
      { key: 'rl-ok', name: 'Ok Before 429', mbid: 'mbid-rl-ok' },
      { key: 'rl-429', name: 'Rate Limited 429', mbid: 'mbid-rl-429' },
      { key: 'rl-after', name: 'After 429', mbid: 'mbid-rl-after' },
    ],
    {
      fetcher: fetcher429,
      quotaStore,
      downloadImages: false,
      spotifyClientId: 'cid-429',
      spotifyClientSecret: 'csec-429',
      tokenFetch: makeTokenFetch(200),
      waitTurn: NO_WAIT,
      now: () => now,
    },
  );

  assert.equal(spotifyCalls, 2);
  assert.equal(out1.paused?.reason, 'upstream_429');
  const expectedFloorRetryAt = new Date(now.getTime() + SPOTIFY_BREAKER_MIN_COOLDOWN_SEC * 1000).toISOString();
  assert.equal(out1.paused?.retryAt, expectedFloorRetryAt);
  assert.equal(out1.results[0].status, 'ready');
  assert.equal(out1.results[1].status, 'paused');
  assert.equal(out1.results[1].error, 'upstream_429');
  assert.equal(out1.results[2].status, 'paused');
  assert.equal(out1.results[2].error, 'upstream_429');

  const breakerRow = await quotaStore.getQuota(SPOTIFY_BREAKER_KEY);
  assert.equal(breakerRow?.exhaustedUntil, expectedFloorRetryAt);

  // Case 2: Subsequent invocation while breaker is active makes 0 Spotify calls (neither token nor /v1/artists/{id})
  let secondTokenCalls = 0;
  const out2 = await fetchSpotifyArtistsBatch([spAfter], {
    fetcher: {
      async get() {
        throw new Error('Should not call /v1/artists/{id} while breaker is open');
      },
    },
    quotaStore,
    clientId: 'cid-429',
    clientSecret: 'csec-429',
    tokenFetch: makeTokenFetch(200, { onCall: () => secondTokenCalls++ }),
    waitTurn: NO_WAIT,
    now: () => new Date(now.getTime() + 5 * 60 * 1000),
  });
  assert.equal(out2.status, 'paused');
  if (out2.status === 'paused') {
    assert.equal(out2.reason, 'upstream_429');
    assert.equal(out2.retryAt, expectedFloorRetryAt);
  }
  assert.equal(secondTokenCalls, 0);

  // Case 3: Token endpoint 429 with Retry-After: 1800 honors 30 minutes
  clearSpotifyTokenCache();
  const quotaStore2 = createInMemoryQuotaStore();
  const out3 = await fetchSpotifyArtistsBatch([makeSpotifyId(502)], {
    fetcher: {
      async get() {
        throw new Error('Should not call /v1/artists when token 429s');
      },
    },
    quotaStore: quotaStore2,
    clientId: 'cid-429-tok',
    clientSecret: 'csec-429-tok',
    tokenFetch: makeTokenFetch(429, { retryAfter: '1800' }),
    waitTurn: NO_WAIT,
    now: () => now,
  });
  assert.equal(out3.status, 'paused');
  if (out3.status === 'paused') {
    assert.equal(out3.reason, 'upstream_429');
    assert.equal(out3.retryAt, new Date(now.getTime() + 1800 * 1000).toISOString());
  }
});

test('fetchBinary: validates JPEG/PNG/WebP magic bytes without TextDecoder corruption and rejects spoofed/oversized/timeout/unsafe URLs', async () => {
  assert.equal(detectImageMime(VALID_JPEG), 'image/jpeg');
  assert.equal(detectImageMime(VALID_PNG), 'image/png');
  assert.equal(detectImageMime(VALID_WEBP), 'image/webp');
  assert.equal(detectImageMime(INVALID_WEPB), null);
  assert.equal(detectImageMime(new TextEncoder().encode('<html>error</html>')), null);

  // Valid JPEG, PNG, WebP pass with exact raw bytes intact
  for (const [mime, bytes] of [
    ['image/jpeg', VALID_JPEG],
    ['image/png', VALID_PNG],
    ['image/webp', VALID_WEBP],
  ] as const) {
    const res = await fetchBinary('https://i.scdn.co/image/valid', {
      waitTurn: NO_WAIT,
      fetchImpl: async () => new Response(bytes, { status: 200, headers: { 'content-type': `${mime}; charset=binary` } }),
    });
    assert.equal(res.contentType, mime);
    assert.deepEqual(res.bytes, bytes);
  }

  // Transposed RIFF....WEPB magic bytes must be rejected as invalid_mime
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/invalid-wepb', {
        waitTurn: NO_WAIT,
        fetchImpl: async () => new Response(INVALID_WEPB, { status: 200, headers: { 'content-type': 'image/webp' } }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'invalid_mime',
  );

  // Spoofed MIME: HTML bytes with image/jpeg header -> invalid_mime
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/spoof-html', {
        waitTurn: NO_WAIT,
        fetchImpl: async () =>
          new Response('<!doctype html><html>oops</html>', { status: 200, headers: { 'content-type': 'image/jpeg' } }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'invalid_mime',
  );

  // Mismatched magic bytes: PNG bytes declared as image/jpeg -> invalid_mime
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/mismatch', {
        waitTurn: NO_WAIT,
        fetchImpl: async () => new Response(VALID_PNG, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'invalid_mime',
  );

  // Non-image Content-Type -> invalid_mime
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/html', {
        waitTurn: NO_WAIT,
        fetchImpl: async () => new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'text/html' } }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'invalid_mime',
  );

  // Oversized via Content-Length > 10 MiB -> download_too_large
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/huge-header', {
        waitTurn: NO_WAIT,
        fetchImpl: async () =>
          new Response(VALID_JPEG, {
            status: 200,
            headers: {
              'content-type': 'image/jpeg',
              'content-length': String(DEFAULT_BINARY_MAX_BYTES + 1),
            },
          }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'download_too_large',
  );

  // Oversized streaming response without Content-Length -> download_too_large
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/huge-stream', {
        waitTurn: NO_WAIT,
        maxBytes: 16,
        fetchImpl: async () => {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(VALID_JPEG);
              controller.enqueue(new Uint8Array(20));
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        },
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'download_too_large',
  );

  // Timeout handled cleanly
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/slow', {
        waitTurn: NO_WAIT,
        timeoutMs: 25,
        fetchImpl: async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && err.code === 'timeout',
  );

  // Private host and AXS refused (initial and redirect)
  await assert.rejects(() => fetchBinary('http://127.0.0.1/img.jpg', { waitTurn: NO_WAIT }), /private or local/i);
  await assert.rejects(() => fetchBinary('https://www.axs.com/img.jpg', { waitTurn: NO_WAIT }), /AXS/i);
  await assert.rejects(
    () =>
      fetchBinary('https://i.scdn.co/image/redirect-axs', {
        waitTurn: NO_WAIT,
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://axs.com/pic.jpg' } }),
      }),
    (err: unknown) => err instanceof BinaryFetchError && /AXS/i.test(err.message),
  );
});

test('resolve: isFastPathEligible checks §5.2 bounds accurately', () => {
  assert.equal(isFastPathEligible({ mime: 'image/jpeg', width: 320, height: 320, bytes: 32_000 }), true);
  assert.equal(isFastPathEligible({ mime: 'image/webp', width: 640, height: 640, bytes: 150_000 }), true);
  assert.equal(isFastPathEligible({ mime: 'image/png', width: 320, height: 320, bytes: 32_000 }), false);
  assert.equal(isFastPathEligible({ mime: 'image/jpeg', width: 320, height: 320, bytes: 200_000 }), false);
  assert.equal(isFastPathEligible({ mime: 'image/jpeg', width: 1000, height: 1000, bytes: 80_000 }), false);
  assert.equal(isFastPathEligible({ mime: 'image/jpeg', width: 400, height: 300, bytes: 40_000 }), false);
});

test('audit script: --fixture mode generates accurate funnel counts and self-contained escaped HTML report', async () => {
  const { resolution, funnel, html } = await runFixtureAudit();

  assert.equal(funnel.totalSampled, 6);
  assert.equal(funnel.noMbid, 1);
  assert.equal(funnel.mbDirectSpotifyLink, 3);
  assert.equal(funnel.spotifyPortraitFound, 2);
  assert.equal(funnel.missingNoSpotifyRel, 2);
  assert.equal(funnel.missingNoSpotifyRelWithWikidata, 1);
  assert.equal(funnel.missingSpotifyNoImage, 1);
  assert.equal(funnel.errorsAndPaused, 0);
  assert.equal(funnel.fastPathEligible, 1);
  assert.deepEqual(summarizeResolutionFunnel(resolution.results), funnel);

  // Verify HTML report structure, funnel metrics, links, crop framing, and previews
  assert.ok(html.includes('data-metric="totalSampled">6<'));
  assert.ok(html.includes('data-metric="mbDirectSpotifyLink">3<'));
  assert.ok(html.includes('data-metric="spotifyPortraitFound">2<'));
  assert.ok(html.includes('data-metric="missingNoSpotifyRel">2<'));
  assert.ok(html.includes('data-metric="missingNoSpotifyRelWithWikidata">1<'));
  assert.ok(html.includes('data-metric="missingSpotifyNoImage">1<'));
  assert.ok(html.includes('object-position: 50% 20%'));
  assert.ok(html.includes('256×256'));
  assert.ok(html.includes('96×96 circle'));
  assert.ok(html.includes('https://musicbrainz.org/artist/11111111-1111-4111-8111-111111111111'));
  assert.ok(html.includes('https://open.spotify.com/artist/3dz0NnIZhtKKeXZxLOxCam'));
  assert.ok(html.includes('data:image/jpeg;base64,'));
  assert.ok(html.includes('data:image/png;base64,'));

  // Verify HTML escaping on hostile artist names
  const xssHtml = renderAuditHtml({
    mode: 'test',
    generatedAt: '2026-12-07T00:00:00.000Z',
    resolution: {
      spotifyCallsMade: 0,
      results: [
        {
          key: 'bad',
          name: '<script>alert("xss")</script>',
          status: 'missing',
          error: 'no_mbid',
          hasWikidataRel: false,
          steps: [],
        },
      ],
    },
  });
  assert.ok(!xssHtml.includes('<script>alert("xss")</script>'));
  assert.ok(xssHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));

  // Verify CLI flag parsing and diverse sampling
  assert.deepEqual(parseCliArgs(['--limit', '15', '--keys', 'a, b', '--out', '.tmp/x.html']), {
    limit: 15,
    keys: ['a', 'b'],
    fixtureMode: 'none',
    fixturePath: undefined,
    outPath: '.tmp/x.html',
  });
  assert.equal(parseCliArgs(['--fixture']).fixtureMode, 'builtin');
  assert.deepEqual(parseCliArgs(['--fixture', 'data/sample.json']), {
    limit: 20,
    keys: undefined,
    fixtureMode: 'file',
    fixturePath: 'data/sample.json',
    outPath: '.tmp/portrait-sample-audit.html',
  });
  assert.deepEqual(sampleDiverseRows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 4), [0, 3, 6, 9]);
});

test('Stage B: strict workerd-style tokenFetch succeeds without Illegal invocation and job logs redacted failure detail', async () => {
  clearSpotifyTokenCache();
  const spId = makeSpotifyId(777);
  let strictCalls = 0;

  async function strictWorkerdFetch(this: unknown): Promise<Response> {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError('Illegal invocation');
    }
    strictCalls++;
    return new Response(JSON.stringify({ access_token: 'tok-strict-ok', expires_in: 3600 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  const fetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mbid-strict')) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              {
                type: 'free streaming',
                'target-type': 'url',
                url: { resource: `https://open.spotify.com/artist/${spId}` },
              },
            ],
          }),
        };
      }
      if (url === `https://api.spotify.com/v1/artists/${spId}`) {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            id: spId,
            name: 'Strict Artist',
            images: [{ url: 'https://i.scdn.co/image/strict320', width: 320, height: 320 }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };

  const now = new Date('2026-12-07T18:00:00.000Z');
  const direct = await fetchSpotifyArtistsBatch([spId], {
    fetcher,
    clientId: 'cid-strict',
    clientSecret: 'csec-strict',
    tokenFetch: strictWorkerdFetch as typeof fetch,
    waitTurn: NO_WAIT,
    now: () => now,
  });
  assert.equal(direct.status, 'ok');
  assert.equal(strictCalls, 1);
  assert.equal(direct.artists.get(spId)?.image?.url, 'https://i.scdn.co/image/strict320');

  clearSpotifyTokenCache();
  const batch = await resolveArtistPortraitBatch(
    [{ key: 'strict-artist', name: 'Strict Artist', mbid: 'mbid-strict' }],
    {
      fetcher,
      downloadImages: false,
      spotifyClientId: 'cid-strict',
      spotifyClientSecret: 'csec-strict',
      tokenFetch: strictWorkerdFetch as typeof fetch,
      waitTurn: NO_WAIT,
      now: () => now,
    },
  );
  assert.equal(strictCalls, 2);
  assert.equal(batch.results[0].status, 'ready');
  assert.equal(batch.results[0].imageUrl, 'https://i.scdn.co/image/strict320');

  // Also verify defaultTokenFetch invokes globalThis.fetch with globalThis receiver when tokenFetch is omitted
  clearSpotifyTokenCache();
  const origGlobalFetch = globalThis.fetch;
  let defaultReceiverOk = false;
  try {
    globalThis.fetch = (async function (this: unknown): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      defaultReceiverOk = true;
      return new Response(JSON.stringify({ access_token: 'tok-default-ok', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const viaDefault = await fetchSpotifyArtistsBatch([spId], {
      fetcher,
      clientId: 'cid-default-strict',
      clientSecret: 'csec-default-strict',
      waitTurn: NO_WAIT,
      now: () => now,
    });
    assert.equal(viaDefault.status, 'ok');
    assert.equal(defaultReceiverOk, true);
  } finally {
    globalThis.fetch = origGlobalFetch;
  }

  // Verify runResolvePortraits surfaces first redacted failure error/detail in job log when failedCount > 0
  clearSpotifyTokenCache();
  const prevSecret = process.env.SPOTIFY_CLIENT_SECRET;
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-job-fail-log-'));
  const store = new FileLineupStore(dir);
  await store.upsertArtist({
    key: 'strict-artist',
    name: 'Strict Artist',
    mbid: 'mbid-strict',
  });
  const stubStorage: PortraitStorage = {
    get: async () => null,
    put: async () => {},
    delete: async () => {},
  };
  try {
    process.env.SPOTIFY_CLIENT_SECRET = 'top-secret-spotify-token-xyz';
    const job = await enqueuePortraitResolution(store, now);
    const done = await runResolvePortraits(job, {
      store,
      fetcher,
      now: () => now,
      portraitStorage: stubStorage,
      spotifyClientId: 'cid-fail-log',
      spotifyClientSecret: 'top-secret-spotify-token-xyz',
      tokenFetch: (async () => {
        throw new Error('token boom top-secret-spotify-token-xyz');
      }) as typeof fetch,
      waitTurn: NO_WAIT,
      useResponseCache: false,
    });
    const lastLog = done.log[done.log.length - 1]?.message ?? '';
    assert.ok(
      lastLog.includes('Resolved 0 portrait(s), 0 missing, 1 failed (spotify_error: Spotify token request failed: token boom REDACTED).'),
      `Expected redacted failure detail in job log, got: ${lastLog}`,
    );
    assert.ok(!lastLog.includes('top-secret-spotify-token-xyz'));
  } finally {
    if (prevSecret === undefined) delete process.env.SPOTIFY_CLIENT_SECRET;
    else process.env.SPOTIFY_CLIENT_SECRET = prevSecret;
  }
});
