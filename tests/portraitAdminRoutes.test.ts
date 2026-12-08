import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { entitiesRouter } from '../src/server/entities/routes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { portraitAdminRouter, MAX_PORTRAIT_UPLOAD_BYTES } from '../src/server/portraits/adminRoutes.ts';
import { clearSpotifyTokenCache } from '../src/server/portraits/spotify.ts';
import { createDiskPortraitStorage } from '../src/server/portraits/storage.ts';
import type {
  PortraitImageOutputOptions,
  PortraitImageTransform,
  PortraitImagesBinding,
} from '../src/server/portraits/resize.ts';
import type { FetchResponse, Fetcher } from '../src/server/lineup/types.ts';
import type { FetchBinaryResponse } from '../src/server/lineup/http.ts';

const NO_WAIT = async () => {};
const FIXED_NOW = new Date('2026-12-07T10:00:00.000Z');
const SPOTIFY_ID_A = '4tZwfgrHOc3mvqYlEYSvVi';
const SPOTIFY_ID_B = '1vCWHaC5f2uS3yhpwWbIA6';

function makeValidJpeg(width = 320, height = 320, salt = 1): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x0b, // length 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    salt & 0xff,
    0xff, 0xd9, // EOI
  ]);
}

function makeValidPng(width = 256, height = 256): Uint8Array {
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false);
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function makeValidWebpVp8(width = 256, height = 256): Uint8Array {
  const buf = new Uint8Array(30);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8);
  buf.set([0x56, 0x50, 0x38, 0x20], 12);
  view.setUint32(16, 10, true);
  buf.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a], 20);
  view.setUint16(26, width & 0x3fff, true);
  view.setUint16(28, height & 0x3fff, true);
  return buf;
}

function makeTokenFetch(): typeof fetch {
  return async () =>
    new Response(JSON.stringify({ access_token: 'tok-admin-test', expires_in: 3600 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

function makeMockImagesBinding() {
  const calls: Array<{ transform: PortraitImageTransform; output: PortraitImageOutputOptions }> = [];
  const binding: PortraitImagesBinding = {
    input(_stream) {
      let lastTransform: PortraitImageTransform = {};
      return {
        transform(opts) {
          lastTransform = opts;
          return this;
        },
        async output(outOpts) {
          calls.push({ transform: lastTransform, output: outOpts });
          const size = lastTransform.width ?? 256;
          const bytes = makeValidWebpVp8(size, size);
          return {
            response: () => ({
              ok: true,
              status: 200,
              async arrayBuffer() {
                return bytes.slice().buffer;
              },
            }),
          };
        },
      };
    },
  };
  return { binding, calls };
}

async function setup(opts: {
  role?: 'owner' | 'member';
  mbResponses?: Record<string, FetchResponse>;
  spotifyResponses?: Record<string, FetchResponse>;
  binaryBytes?: Uint8Array;
  images?: PortraitImagesBinding | null;
} = {}) {
  clearSpotifyTokenCache();
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-admin-'));
  const store = withEntityLinks(new FileLineupStore(dir));
  const portraitStorage = createDiskPortraitStorage(dir);
  const kickedJobs: string[] = [];

  const fetcher: Fetcher = {
    async get(url: string): Promise<FetchResponse> {
      if (opts.mbResponses?.[url]) return opts.mbResponses[url];
      if (opts.spotifyResponses?.[url]) return opts.spotifyResponses[url];
      return { url, status: 404, headers: {}, body: '{}' };
    },
  };

  const binaryFetcher = async (url: string): Promise<FetchBinaryResponse> => ({
    url,
    status: 200,
    contentType: 'image/jpeg',
    bytes: opts.binaryBytes ?? makeValidJpeg(320, 320),
  });

  const app = express();
  app.use(/^\/api\/manage\/canonical\/artists\/[^/]+\/portrait\/upload$/, (req, res, next) => {
    express.json({ limit: '8mb' })(req, res, (err) => {
      if (!err) return next();
      const status = (err as { status?: number }).status ?? 400;
      return res.status(status).json({ error: err instanceof Error ? err.message : 'Invalid JSON' });
    });
  });
  app.use(express.json());
  app.use((_req, _res, next) =>
    runAsMember({ role: opts.role ?? 'owner', userId: 'u1', email: 'owner@test.local' } as any, store, next),
  );
  app.use('/api', entitiesRouter({ store, fetcher, now: () => FIXED_NOW } as any));
  app.use(
    '/api',
    portraitAdminRouter({
      store,
      fetcher,
      now: () => FIXED_NOW,
      portraitStorage,
      portraitImages: opts.images ?? null,
      spotifyClientId: 'sp-client',
      spotifyClientSecret: 'sp-secret',
      spotifyDailyBudget: 100,
      kickPortraits: async (jobId) => {
        kickedJobs.push(jobId);
      },
      binaryFetcher,
      tokenFetch: makeTokenFetch(),
      waitTurn: NO_WAIT,
    }),
  );

  const get = (url: string) => dispatch(app, { method: 'GET', url: `/api${url}` });
  const post = (url: string, body: unknown = {}) =>
    dispatch(app, { method: 'POST', url: `/api${url}`, headers: { 'content-type': 'application/json' }, body });

  return { store, portraitStorage, kickedJobs, get, post };
}

test('non-owner member receives 403 on all 6 owner portrait endpoints', async () => {
  const { store, get, post } = await setup({ role: 'member' });
  await store.upsertArtist({ key: 'daft punk', name: 'Daft Punk', mbid: 'mb-dp' });

  const checks = await Promise.all([
    get('/manage/canonical/portraits/health'),
    post('/manage/canonical/portraits/backfill'),
    post('/manage/canonical/artists/daft%20punk/portrait/refetch'),
    post('/manage/canonical/artists/daft%20punk/portrait/spotify', { url: SPOTIFY_ID_A }),
    post('/manage/canonical/artists/daft%20punk/portrait/upload', {
      base64: Buffer.from(makeValidJpeg()).toString('base64'),
      mime: 'image/jpeg',
    }),
    post('/manage/canonical/artists/daft%20punk/portrait/suppress', { suppressed: true }),
  ]);

  for (const res of checks) {
    assert.equal(res.status, 403);
  }
});

test('refetch resolves MB url-rels -> Spotify -> stores in storage and DB, enforces MBID/404/lock', async () => {
  const mbid = '056e4f3e-d505-4dad-8ec1-d04f521cbb56';
  const mbUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(mbid)}?inc=url-rels&fmt=json`;
  const spUrl = `https://api.spotify.com/v1/artists/${SPOTIFY_ID_A}`;

  const { store, portraitStorage, post } = await setup({
    mbResponses: {
      [mbUrl]: {
        url: mbUrl,
        status: 200,
        headers: {},
        body: JSON.stringify({
          relations: [{ 'target-type': 'url', type: 'streaming', url: { resource: `https://open.spotify.com/artist/${SPOTIFY_ID_A}` } }],
        }),
      },
    },
    spotifyResponses: {
      [spUrl]: {
        url: spUrl,
        status: 200,
        headers: {},
        body: JSON.stringify({
          id: SPOTIFY_ID_A,
          name: 'Daft Punk',
          external_urls: { spotify: `https://open.spotify.com/artist/${SPOTIFY_ID_A}` },
          images: [{ url: 'https://i.scdn.co/image/dp320', width: 320, height: 320 }],
        }),
      },
    },
  });

  await store.upsertArtist({ key: 'daft punk', name: 'Daft Punk', mbid });
  await store.upsertArtist({ key: 'no mbid act', name: 'No MBID Act' });

  // 404 on unknown artist
  const missingRes = await post('/manage/canonical/artists/unknown%20act/portrait/refetch');
  assert.equal(missingRes.status, 404);

  // 400 on artist without MBID
  const noMbidRes = await post('/manage/canonical/artists/no%20mbid%20act/portrait/refetch');
  assert.equal(noMbidRes.status, 400);

  // Happy path refetch
  const okRes = await post('/manage/canonical/artists/daft%20punk/portrait/refetch');
  assert.equal(okRes.status, 200);
  const body = (await okRes.json()) as any;
  assert.equal(body.portrait.portraitStatus, 'ready');
  assert.equal(body.portrait.portraitSource, 'spotify');
  assert.equal(body.portrait.portraitLocked, false);
  assert.equal(body.portrait.spotifyId, SPOTIFY_ID_A);
  assert.equal(body.portrait.mbid, mbid);
  assert.ok(body.portrait.portraitKey);

  // Verify persisted in DB & disk storage
  const storedRow = await store.getArtistPortrait('daft punk');
  assert.equal(storedRow?.portraitKey, body.portrait.portraitKey);
  const storedObj = await portraitStorage.get(body.portrait.portraitKey);
  assert.ok(storedObj);
  assert.equal(storedObj.contentType, 'image/jpeg');

  // Locked portrait rejects without unlock: true, succeeds with unlock: true
  await store.upsertArtistPortrait({ ...storedRow!, portraitLocked: true });
  const conflictRes = await post('/manage/canonical/artists/daft%20punk/portrait/refetch', {});
  assert.equal(conflictRes.status, 409);

  const unlockedRes = await post('/manage/canonical/artists/daft%20punk/portrait/refetch', { unlock: true });
  assert.equal(unlockedRes.status, 200);
  const unlockedBody = (await unlockedRes.json()) as any;
  assert.equal(unlockedBody.portrait.portraitLocked, false);
});

test('spotify endpoint accepts URL, play URL, URI, and bare 22-char ID, locks portrait, rejects bad inputs', async () => {
  const spUrlA = `https://api.spotify.com/v1/artists/${SPOTIFY_ID_A}`;
  const spUrlB = `https://api.spotify.com/v1/artists/${SPOTIFY_ID_B}`;

  const { store, post } = await setup({
    spotifyResponses: {
      [spUrlA]: {
        url: spUrlA,
        status: 200,
        headers: {},
        body: JSON.stringify({
          id: SPOTIFY_ID_A,
          images: [{ url: 'https://i.scdn.co/image/a320', width: 320, height: 320 }],
        }),
      },
      [spUrlB]: {
        url: spUrlB,
        status: 200,
        headers: {},
        body: JSON.stringify({
          id: SPOTIFY_ID_B,
          images: [{ url: 'https://i.scdn.co/image/b320', width: 320, height: 320 }],
        }),
      },
    },
  });

  await store.upsertArtist({ key: 'avicii', name: 'Avicii' });

  // Bad URLs rejected with 400
  assert.equal((await post('/manage/canonical/artists/avicii/portrait/spotify', { url: 'not-a-spotify-url' })).status, 400);
  assert.equal((await post('/manage/canonical/artists/avicii/portrait/spotify', { url: 'https://open.spotify.com/track/1234567890123456789012' })).status, 400);
  assert.equal((await post('/manage/canonical/artists/avicii/portrait/spotify', {})).status, 400);

  // Full open.spotify.com URL
  const res1 = await post('/manage/canonical/artists/avicii/portrait/spotify', {
    url: `https://open.spotify.com/artist/${SPOTIFY_ID_A}?si=abc`,
  });
  assert.equal(res1.status, 200);
  const b1 = (await res1.json()) as any;
  assert.equal(b1.portrait.portraitStatus, 'ready');
  assert.equal(b1.portrait.portraitSource, 'spotify');
  assert.equal(b1.portrait.portraitLocked, true);
  assert.equal(b1.portrait.spotifyId, SPOTIFY_ID_A);
  assert.equal(b1.portrait.sourceUrl, `https://open.spotify.com/artist/${SPOTIFY_ID_A}`);

  // spotify:artist: URI
  const res2 = await post('/manage/canonical/artists/avicii/portrait/spotify', {
    url: `spotify:artist:${SPOTIFY_ID_B}`,
  });
  assert.equal(res2.status, 200);
  assert.equal(((await res2.json()) as any).portrait.spotifyId, SPOTIFY_ID_B);

  // Bare 22-char base62 ID
  const res3 = await post('/manage/canonical/artists/avicii/portrait/spotify', {
    url: SPOTIFY_ID_A,
  });
  assert.equal(res3.status, 200);
  assert.equal(((await res3.json()) as any).portrait.spotifyId, SPOTIFY_ID_A);
});

test('upload validates magic bytes, >=64x64, <=5 MiB, invokes env.IMAGES, and locks as manual', async () => {
  const { binding, calls } = makeMockImagesBinding();
  const { store, portraitStorage, post } = await setup({ images: binding });
  await store.upsertArtist({ key: 'porter robinson', name: 'Porter Robinson', mbid: 'mb-pr' });

  // Valid PNG dataUrl -> invokes env.IMAGES for 256 & 96 WebP
  const pngBytes = makeValidPng(400, 300);
  const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
  const res = await post('/manage/canonical/artists/porter%20robinson/portrait/upload', { dataUrl });
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.portrait.portraitStatus, 'ready');
  assert.equal(body.portrait.portraitSource, 'manual');
  assert.equal(body.portrait.portraitLocked, true);
  assert.equal(body.portrait.mime, 'image/webp');
  assert.equal(body.portrait.width, 256);
  assert.equal(body.portrait.height, 256);
  assert.match(body.portrait.portraitKey, /-256\.webp$/);
  assert.match(body.portrait.portraitKey96, /-96\.webp$/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].transform.gravity, { x: 0.5, y: 0.2 });
  assert.ok(await portraitStorage.get(body.portrait.portraitKey));
  assert.ok(await portraitStorage.get(body.portrait.portraitKey96));

  // Magic bytes mismatch (claims image/png, actually JPEG) -> 400
  const mismatchRes = await post('/manage/canonical/artists/porter%20robinson/portrait/upload', {
    base64: Buffer.from(makeValidJpeg(256, 256)).toString('base64'),
    mime: 'image/png',
  });
  assert.equal(mismatchRes.status, 400);

  // Unsupported MIME -> 400
  const badMimeRes = await post('/manage/canonical/artists/porter%20robinson/portrait/upload', {
    dataUrl: `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`,
  });
  assert.equal(badMimeRes.status, 400);

  // Too small (< 64x64) -> 400
  const tinyRes = await post('/manage/canonical/artists/porter%20robinson/portrait/upload', {
    base64: Buffer.from(makeValidPng(32, 32)).toString('base64'),
    mime: 'image/png',
  });
  assert.equal(tinyRes.status, 400);

  // Oversized (> 5 MiB) -> 413
  const huge = Buffer.alloc(MAX_PORTRAIT_UPLOAD_BYTES + 32, 0xff);
  const hugeRes = await post('/manage/canonical/artists/porter%20robinson/portrait/upload', {
    base64: huge.toString('base64'),
    mime: 'image/jpeg',
  });
  assert.equal(hugeRes.status, 413);
});

test('suppress locks to monogram and restore clears row so backfill picks artist back up', async () => {
  const { store, post } = await setup();
  await store.upsertArtist({ key: 'flume', name: 'Flume', mbid: 'mb-flume' });
  await store.upsertArtistPortrait({
    artistKey: 'flume',
    mbid: 'mb-flume',
    portraitStatus: 'failed',
    portraitSource: 'none',
    spotifyId: SPOTIFY_ID_A,
    portraitLocked: false,
    portraitError: 'download_timeout',
    updatedAt: FIXED_NOW.toISOString(),
  });

  const supRes = await post('/manage/canonical/artists/flume/portrait/suppress', { suppressed: true });
  assert.equal(supRes.status, 200);
  const supBody = (await supRes.json()) as any;
  assert.equal(supBody.portrait.portraitStatus, 'suppressed');
  assert.equal(supBody.portrait.portraitLocked, true);
  assert.equal(supBody.portrait.portraitSource, 'none');
  assert.equal(supBody.portrait.portraitError, undefined);
  assert.equal(supBody.portrait.spotifyId, SPOTIFY_ID_A);

  // Suppressed artist is skipped by automated backfill eligibility
  const needingWhileSuppressed = await store.listArtistsNeedingPortraits(10, FIXED_NOW);
  assert.equal(needingWhileSuppressed.length, 0);

  // Restore auto-fetch deletes the suppressed row
  const restoreRes = await post('/manage/canonical/artists/flume/portrait/suppress', { suppressed: false });
  assert.equal(restoreRes.status, 200);
  assert.deepEqual(await restoreRes.json(), { portrait: null });
  assert.equal(await store.getArtistPortrait('flume'), null);

  // Artist is eligible for auto-fetch again
  const needingAfterRestore = await store.listArtistsNeedingPortraits(10, FIXED_NOW);
  assert.deepEqual(
    needingAfterRestore.map((a) => a.key),
    ['flume'],
  );
});

test('backfill enqueues resolve_portraits job and calls kickPortraits', async () => {
  const { store, kickedJobs, post } = await setup();
  await store.upsertArtist({ key: 'madeon', name: 'Madeon', mbid: 'mb-madeon' });
  await store.upsertArtist({ key: 'fred again', name: 'Fred again..', mbid: 'mb-fred' });

  const res1 = await post('/manage/canonical/portraits/backfill');
  assert.equal(res1.status, 200);
  const b1 = (await res1.json()) as any;
  assert.equal(b1.queued, true);
  assert.equal(b1.eligibleCount, 2);
  assert.equal(b1.health.unfetched, 2);
  assert.equal(typeof b1.jobId, 'string');
  assert.deepEqual(kickedJobs, [b1.jobId]);

  const job = await store.getJob(b1.jobId);
  assert.equal(job?.kind, 'resolve_portraits');
  assert.equal(job?.status, 'queued');

  // Second call while active reuses same job with queued: false
  const res2 = await post('/manage/canonical/portraits/backfill');
  assert.equal(res2.status, 200);
  const b2 = (await res2.json()) as any;
  assert.equal(b2.jobId, b1.jobId);
  assert.equal(b2.queued, false);
});

test('GET /manage/canonical/artists, /:key, and /portraits/health return enriched portrait data', async () => {
  const { store, get } = await setup();
  await store.upsertArtist({ key: 'odesza', name: 'ODESZA', mbid: 'mb-odesza' });
  await store.upsertArtist({ key: 'illenium', name: 'ILLENIUM', mbid: 'mb-illenium' });
  await store.upsertArtist({ key: 'local opener', name: 'Local Opener' });
  await store.upsertArtistPortrait({
    artistKey: 'odesza',
    mbid: 'mb-odesza',
    portraitStatus: 'ready',
    portraitKey: 'artists/0123456789abcdef0123456789abcdef-256.webp',
    portraitKey96: 'artists/0123456789abcdef0123456789abcdef-96.webp',
    portraitSource: 'manual',
    portraitLocked: true,
    portraitFetchedAt: FIXED_NOW.toISOString(),
    width: 256,
    height: 256,
    mime: 'image/webp',
    updatedAt: FIXED_NOW.toISOString(),
  });

  const listRes = await get('/manage/canonical/artists');
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as any;
  assert.deepEqual(listBody.portraitHealth, {
    eligibleWithMbid: 2,
    ready: 1,
    missing: 0,
    failed: 0,
    suppressed: 0,
    manual: 1,
    unfetched: 1,
  });
  const odeszaRow = listBody.artists.find((a: any) => a.key === 'odesza');
  assert.deepEqual(odeszaRow.portrait, {
    portraitStatus: 'ready',
    portraitSource: 'manual',
    portraitKey: 'artists/0123456789abcdef0123456789abcdef-256.webp',
    portraitKey96: 'artists/0123456789abcdef0123456789abcdef-96.webp',
    portraitLocked: true,
  });
  const illeniumRow = listBody.artists.find((a: any) => a.key === 'illenium');
  assert.equal(illeniumRow.portrait, undefined);

  const detailRes = await get('/manage/canonical/artists/odesza');
  assert.equal(detailRes.status, 200);
  const detailBody = (await detailRes.json()) as any;
  assert.equal(detailBody.portrait?.artistKey, 'odesza');
  assert.equal(detailBody.portrait?.width, 256);

  const detailNullRes = await get('/manage/canonical/artists/illenium');
  assert.equal(detailNullRes.status, 200);
  assert.equal(((await detailNullRes.json()) as any).portrait, null);

  const healthRes = await get('/manage/canonical/portraits/health');
  assert.equal(healthRes.status, 200);
  assert.deepEqual(((await healthRes.json()) as any).health, listBody.portraitHealth);
});

test('keep-small: owner marks a ready portrait not-a-photo and back; members get 403 (Slice 62.1)', async () => {
  const member = await setup({ role: 'member' });
  await member.store.upsertArtist({ key: 'porter robinson', name: 'Porter Robinson', mbid: 'mb-pr' });
  const denied = await member.post('/manage/canonical/artists/porter%20robinson/portrait/keep-small', { keepSmall: true });
  assert.equal(denied.status, 403);

  const { store, post } = await setup();
  await store.upsertArtist({ key: 'porter robinson', name: 'Porter Robinson', mbid: 'mb-pr' });
  const missing = await post('/manage/canonical/artists/porter%20robinson/portrait/keep-small', { keepSmall: true });
  assert.equal(missing.status, 404);

  await store.upsertArtistPortrait({
    artistKey: 'porter robinson',
    mbid: 'mb-pr',
    portraitStatus: 'ready',
    portraitKey: 'artists/0123456789abcdef-256.webp',
    portraitKeyLg: 'artists/0123456789abcdef-640.webp',
    lgWidth: 640,
    portraitSource: 'spotify',
    spotifyId: SPOTIFY_ID_A,
    portraitLocked: false,
    updatedAt: FIXED_NOW.toISOString(),
  });
  const bad = await post('/manage/canonical/artists/porter%20robinson/portrait/keep-small', { keepSmall: 'yes' });
  assert.equal(bad.status, 400);

  const on = await post('/manage/canonical/artists/porter%20robinson/portrait/keep-small', { keepSmall: true });
  assert.equal(on.status, 200);
  const saved = await store.getArtistPortrait('porter robinson');
  assert.equal(saved?.portraitKeepSmall, true);
  assert.equal(saved?.portraitKey, 'artists/0123456789abcdef-256.webp');
  assert.equal(saved?.portraitKeyLg, 'artists/0123456789abcdef-640.webp');

  const off = await post('/manage/canonical/artists/porter%20robinson/portrait/keep-small', { keepSmall: false });
  assert.equal(off.status, 200);
  assert.equal((await store.getArtistPortrait('porter robinson'))?.portraitKeepSmall, undefined);
});

test('upload stores a 640 variant only when the upload is at least 600 px on its short side (Slice 62.1)', async () => {
  const { binding, calls } = makeMockImagesBinding();
  const { store, post, portraitStorage } = await setup({ images: binding });
  await store.upsertArtist({ key: 'odesza', name: 'ODESZA', mbid: 'mb-odesza' });

  const big = await post('/manage/canonical/artists/odesza/portrait/upload', {
    base64: Buffer.from(makeValidJpeg(1000, 800)).toString('base64'),
    mime: 'image/jpeg',
  });
  assert.equal(big.status, 200);
  const bigRow = await store.getArtistPortrait('odesza');
  assert.match(bigRow?.portraitKeyLg ?? '', /^artists\/[0-9a-f]+-640\.webp$/);
  assert.equal(bigRow?.lgWidth, 640);
  assert.ok(await portraitStorage.get(bigRow!.portraitKeyLg!));
  assert.ok(calls.some((c) => c.transform.width === 640 && c.output.quality === 80));

  const small = await post('/manage/canonical/artists/odesza/portrait/upload', {
    base64: Buffer.from(makeValidJpeg(400, 400, 9)).toString('base64'),
    mime: 'image/jpeg',
  });
  assert.equal(small.status, 200);
  const smallRow = await store.getArtistPortrait('odesza');
  assert.equal(smallRow?.portraitKeyLg, undefined);
  assert.equal(smallRow?.lgWidth, 0);
});
