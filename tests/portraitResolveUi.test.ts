import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { requestScopedStore, runAsMember } from '../src/server/auth/requestScope.ts';
import {
  MAX_PORTRAIT_KEYS_QUERY,
  portraitMemberRouter,
  type MemberPortraitsResponse,
} from '../src/server/portraits/memberRoutes.ts';
import {
  artistHue,
  artistInitials,
  mergePortraitMaps,
  normalizePortraitKey,
  resolveArtistPortraits,
} from '../src/services/portraits.ts';
import {
  clearApiCache,
  fetchEditionPortraits,
  fetchMemberPortraits,
  fetchPortraitsByKeys,
} from '../src/services/lineupApi.ts';
import { activateSample } from '../src/services/sampleMode.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const NOW_ISO = '2026-12-07T12:00:00.000Z';

function makeEvent(id: string, seenNames: Array<{ name: string; key: string; b2b?: string[]; alias?: string }>): LoggedEvent {
  return {
    id,
    input: id,
    name: id,
    year: 2026,
    seen: seenNames.map((s) => ({
      name: s.name,
      key: s.key,
      from: 'you' as const,
      ...(s.b2b ? { b2b: s.b2b } : {}),
      ...(s.alias ? { alias: s.alias } : {}),
    })),
    companions: [],
    daysAttended: [],
    sources: {},
    details: { status: 'none', candidates: [], notes: [] },
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
}

// --- Pure helper unit tests ---

test('artistInitials strips leading The and DJ and handles edge cases deterministically', () => {
  assert.equal(artistInitials('The Chemical Brothers'), 'CB');
  assert.equal(artistInitials('The Blaze'), 'B');
  assert.equal(artistInitials('DJ Snake'), 'S');
  assert.equal(artistInitials('dj koze'), 'K');
  assert.equal(artistInitials('Four Tet'), 'FT');
  assert.equal(artistInitials('Above & Beyond'), 'AB');
  assert.equal(artistInitials('ODESZA'), 'O');
  assert.equal(artistInitials('DJ'), 'D');
  assert.equal(artistInitials('The'), 'T');
  assert.equal(artistInitials('   '), '?');
  assert.equal(artistInitials('!!!'), '?');
});

test('artistHue is deterministic and within 0..359', () => {
  const h1 = artistHue('four tet');
  const h2 = artistHue('four tet');
  assert.equal(h1, h2);
  assert.ok(h1 >= 0 && h1 < 360);
  assert.equal(normalizePortraitKey('Łaszewo'), 'laszewo');
});

test('resolveArtistPortraits: solo ready picks url96 for <=64px, url256 for >64px, falls back to url256 when url96 absent', () => {
  const map: MemberPortraitsResponse = {
    portraits: {
      odesza: {
        artistKey: 'odesza',
        status: 'ready',
        url256: '/portraits/artists/aaaa000011112222-256.webp',
        url96: '/portraits/artists/aaaa000011112222-96.webp',
        source: 'manual',
      },
      'daft punk': {
        artistKey: 'daft punk',
        status: 'ready',
        url256: '/portraits/artists/bbbb000011112222.jpg',
        source: 'spotify',
      },
    },
    alterEgoOf: {},
    aliases: {},
  };

  const small = resolveArtistPortraits({ name: 'ODESZA' }, map, { size: 40 });
  assert.equal(small.mode, 'single');
  assert.equal(small.overflow, 0);
  assert.equal(small.items.length, 1);
  assert.equal(small.items[0].url, '/portraits/artists/aaaa000011112222-96.webp');

  const exact64 = resolveArtistPortraits({ name: 'ODESZA' }, map, { size: 64 });
  assert.equal(exact64.items[0].url, '/portraits/artists/aaaa000011112222-96.webp');

  const large = resolveArtistPortraits({ name: 'ODESZA' }, map, { size: 96 });
  assert.equal(large.items[0].url, '/portraits/artists/aaaa000011112222-256.webp');

  // Compact fast-path image without url96 falls back cleanly to url256
  const fastPath = resolveArtistPortraits({ name: 'Daft Punk' }, map, { size: 28 });
  assert.equal(fastPath.items[0].url, '/portraits/artists/bbbb000011112222.jpg');
});

test('resolveArtistPortraits: explicit suppressed stops resolution and never inherits alter-ego parent', () => {
  const map: MemberPortraitsResponse = {
    portraits: {
      'cirez d': { artistKey: 'cirez d', status: 'suppressed' },
      'eric prydz': {
        artistKey: 'eric prydz',
        status: 'ready',
        url256: '/portraits/artists/1111222233334444.jpg',
        source: 'spotify',
      },
    },
    alterEgoOf: {
      'cirez d': 'eric prydz',
    },
    aliases: {},
  };

  const res = resolveArtistPortraits({ name: 'Cirez D' }, map, { size: 40 });
  assert.equal(res.mode, 'single');
  assert.equal(res.items[0].url, undefined);
  assert.equal(res.items[0].initials, 'CD');
});

test('resolveArtistPortraits: solo alias and alter-ego 1-hop fallback with self-cycle guard', () => {
  const map: MemberPortraitsResponse = {
    portraits: {
      'four tet': {
        artistKey: 'four tet',
        status: 'ready',
        url256: '/portraits/artists/cccc000011112222.jpg',
        source: 'spotify',
      },
      'eric prydz': {
        artistKey: 'eric prydz',
        status: 'ready',
        url256: '/portraits/artists/dddd000011112222.jpg',
        source: 'spotify',
      },
    },
    aliases: {
      '4tet': 'Four Tet',
    },
    alterEgoOf: {
      'cirez d': 'eric prydz',
      'self loop': 'self loop',
    },
  };

  const viaAlias = resolveArtistPortraits({ name: '4tet' }, map, { size: 40 });
  assert.equal(viaAlias.mode, 'single');
  assert.equal(viaAlias.items[0].url, '/portraits/artists/cccc000011112222.jpg');

  const viaAlterEgo = resolveArtistPortraits({ name: 'Cirez D' }, map, { size: 40 });
  assert.equal(viaAlterEgo.mode, 'single');
  assert.equal(viaAlterEgo.items[0].url, '/portraits/artists/dddd000011112222.jpg');

  // Self-cycle never loops and falls back to monogram
  const selfCycle = resolveArtistPortraits({ name: 'Self Loop' }, map, { size: 40 });
  assert.equal(selfCycle.mode, 'single');
  assert.equal(selfCycle.items[0].url, undefined);
  assert.equal(selfCycle.items[0].initials, 'SL');
});

test('resolveArtistPortraits: collaboration alias expands to B2B unless alias has its own ready portrait', () => {
  const map: MemberPortraitsResponse = {
    portraits: {
      'john summit': {
        artistKey: 'john summit',
        status: 'ready',
        url256: '/portraits/artists/1111111111111111.jpg',
      },
      subtronics: {
        artistKey: 'subtronics',
        status: 'ready',
        url256: '/portraits/artists/2222222222222222.jpg',
      },
      kx5: {
        artistKey: 'kx5',
        status: 'ready',
        url256: '/portraits/artists/3333333333333333.jpg',
      },
    },
    aliases: {
      subjohnics: 'John Summit b2b Subtronics',
      kx5: 'Kaskade b2b deadmau5',
    },
    alterEgoOf: {},
  };

  // No own portrait -> expands to B2B cluster
  const subjohnics = resolveArtistPortraits({ name: 'Subjohnics' }, map, { size: 28 });
  assert.equal(subjohnics.mode, 'b2b');
  assert.equal(subjohnics.overflow, 0);
  assert.deepEqual(
    subjohnics.items.map((i) => ({ key: i.key, url: i.url })),
    [
      { key: 'john summit', url: '/portraits/artists/1111111111111111.jpg' },
      { key: 'subtronics', url: '/portraits/artists/2222222222222222.jpg' },
    ],
  );

  // Has own ready portrait -> stays single
  const kx5 = resolveArtistPortraits({ name: 'Kx5' }, map, { size: 28 });
  assert.equal(kx5.mode, 'single');
  assert.equal(kx5.items.length, 1);
  assert.equal(kx5.items[0].url, '/portraits/artists/3333333333333333.jpg');
});

test('resolveArtistPortraits: explicit B2B and B3B/B4B stack cap at 3 + overflow in compact mode', () => {
  const map: MemberPortraitsResponse = {
    portraits: {
      'fred again': { artistKey: 'fred again', status: 'ready', url256: '/portraits/artists/f000000000000001.jpg' },
      'four tet': { artistKey: 'four tet', status: 'ready', url256: '/portraits/artists/f000000000000002.jpg' },
      skrillex: { artistKey: 'skrillex', status: 'ready', url256: '/portraits/artists/f000000000000003.jpg' },
    },
    aliases: {},
    alterEgoOf: {},
  };

  // Explicit 2-constituent B2B (with duplicate key deduped while preserving order)
  const b2b = resolveArtistPortraits(
    {
      name: 'Fred again.. b2b Four Tet',
      constituents: [
        { key: 'fred again', name: 'Fred again..' },
        { key: 'four tet', name: 'Four Tet' },
        { key: 'fred again', name: 'Fred again..' },
      ],
    },
    map,
    { size: 24 },
  );
  assert.equal(b2b.mode, 'b2b');
  assert.equal(b2b.overflow, 0);
  assert.deepEqual(
    b2b.items.map((i) => i.key),
    ['fred again', 'four tet'],
  );

  // 4-constituent B4B in compact mode (size <= 32) caps at 3 + overflow 1
  const constituents4 = [
    { key: 'fred again', name: 'Fred again..' },
    { key: 'four tet', name: 'Four Tet' },
    { key: 'skrillex', name: 'Skrillex' },
    { key: 'provisional opener', name: 'DJ Provisional' },
  ];
  const compact = resolveArtistPortraits({ name: 'Mega B4B', constituents: constituents4 }, map, { size: 24 });
  assert.equal(compact.mode, 'stack');
  assert.equal(compact.items.length, 3);
  assert.equal(compact.overflow, 1);

  // Larger size (> 32) shows all 4 with overflow 0, missing artist falls back to monogram
  const large = resolveArtistPortraits({ name: 'Mega B4B', constituents: constituents4 }, map, { size: 40 });
  assert.equal(large.mode, 'stack');
  assert.equal(large.items.length, 4);
  assert.equal(large.overflow, 0);
  assert.equal(large.items[3].url, undefined);
  assert.equal(large.items[3].initials, 'P');
});

test('mergePortraitMaps combines member and edition maps cleanly', () => {
  const merged = mergePortraitMaps(
    { portraits: { a: { artistKey: 'a', status: 'ready', url256: '/portraits/artists/000000000000000a.jpg' } }, alterEgoOf: { c: 'a' }, aliases: {} },
    { portraits: { b: { artistKey: 'b', status: 'suppressed' } }, alterEgoOf: {}, aliases: { d: 'B' } },
  );
  assert.equal(merged.portraits.a?.status, 'ready');
  assert.equal(merged.portraits.b?.status, 'suppressed');
  assert.equal(merged.alterEgoOf.c, 'a');
  assert.equal(merged.aliases.d, 'B');
});

// --- Member API route + isolation + sample mode tests ---

async function setupMemberApi() {
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-member-'));
  const baseStore = new FileLineupStore(dir);
  const scopedStore = requestScopedStore(baseStore);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = String(req.headers['x-test-user'] || 'member-a');
    runAsMember(
      { role: 'member', userId, email: `${userId}@test.local` } as any,
      baseStore.forUser({ userId, role: 'member' }),
      next,
    );
  });
  app.use('/api', portraitMemberRouter({ store: scopedStore }));

  const getAs = (userId: string, url: string) =>
    dispatch(app, { method: 'GET', url: `/api${url}`, headers: { 'x-test-user': userId } });

  return { baseStore, getAs };
}

test('GET /api/portraits enforces member scoping, omits missing/failed internal fields, and expands 1-hop aliases & alter_ego_of', async () => {
  const { baseStore, getAs } = await setupMemberApi();

  // Shared canonical catalog
  await baseStore.upsertArtist({ key: 'eric prydz', name: 'Eric Prydz', mbid: 'mb-ep' });
  await baseStore.upsertArtist({ key: 'cirez d', name: 'Cirez D', alterEgoOf: 'eric prydz' });
  await baseStore.upsertArtist({ key: 'four tet', name: 'Four Tet', mbid: 'mb-ft' });
  await baseStore.upsertArtist({ key: 'member b exclusive', name: 'Member B Exclusive', mbid: 'mb-b' });
  await baseStore.upsertArtist({ key: 'failed act', name: 'Failed Act', mbid: 'mb-fail' });
  await baseStore.upsertArtist({ key: 'missing act', name: 'Missing Act', mbid: 'mb-miss' });
  await baseStore.upsertArtist({ key: 'suppressed act', name: 'Suppressed Act', mbid: 'mb-sup' });
  await baseStore.putAliases({ '4tet': 'Four Tet' });

  await baseStore.upsertArtistPortraits([
    {
      artistKey: 'eric prydz',
      mbid: 'mb-ep',
      portraitStatus: 'ready',
      portraitKey: 'artists/1111222233334444-256.webp',
      portraitKey96: 'artists/1111222233334444-96.webp',
      portraitSource: 'manual',
      spotifyId: 'SECRET_SPOTIFY_ID',
      portraitLocked: true,
      sourceUrl: 'https://open.spotify.com/artist/SECRET',
      updatedAt: NOW_ISO,
    },
    {
      artistKey: 'four tet',
      mbid: 'mb-ft',
      portraitStatus: 'ready',
      portraitKey: 'artists/aaaa222233334444.jpg',
      portraitSource: 'spotify',
      portraitLocked: false,
      updatedAt: NOW_ISO,
    },
    {
      artistKey: 'member b exclusive',
      mbid: 'mb-b',
      portraitStatus: 'ready',
      portraitKey: 'artists/bbbb222233334444.jpg',
      portraitSource: 'spotify',
      portraitLocked: false,
      updatedAt: NOW_ISO,
    },
    {
      artistKey: 'failed act',
      mbid: 'mb-fail',
      portraitStatus: 'failed',
      portraitLocked: false,
      portraitError: 'download_timeout_internal',
      retryAfter: '2026-12-08T00:00:00.000Z',
      updatedAt: NOW_ISO,
    },
    {
      artistKey: 'missing act',
      mbid: 'mb-miss',
      portraitStatus: 'missing',
      portraitSource: 'none',
      portraitLocked: false,
      portraitError: 'no_spotify_rel',
      updatedAt: NOW_ISO,
    },
    {
      artistKey: 'suppressed act',
      mbid: 'mb-sup',
      portraitStatus: 'suppressed',
      portraitSource: 'none',
      portraitLocked: true,
      updatedAt: NOW_ISO,
    },
  ]);

  // Member A's events: Cirez D (alter ego of Eric Prydz), 4tet (alias of Four Tet), Failed Act, Missing Act, Suppressed Act
  const storeA = baseStore.forUser({ userId: 'member-a', role: 'member' });
  await storeA.putEvent(
    makeEvent('ev-a', [
      { name: 'Cirez D', key: 'cirez d' },
      { name: '4tet', key: '4tet' },
      { name: 'Failed Act', key: 'failed act' },
      { name: 'Missing Act', key: 'missing act' },
      { name: 'Suppressed Act', key: 'suppressed act' },
    ]),
  );

  // Member B's events: Member B Exclusive only
  const storeB = baseStore.forUser({ userId: 'member-b', role: 'member' });
  await storeB.putEvent(makeEvent('ev-b', [{ name: 'Member B Exclusive', key: 'member b exclusive' }]));

  // Request as Member A -> sees ONLY Member A's acts (+ 1-hop Eric Prydz & Four Tet), NEVER Member B's act!
  const resA = await getAs('member-a', '/portraits');
  assert.equal(resA.status, 200);
  const bodyA = (await resA.json()) as MemberPortraitsResponse;

  assert.equal(bodyA.portraits['member b exclusive'], undefined);
  assert.equal(bodyA.portraits['failed act'], undefined);
  assert.equal(bodyA.portraits['missing act'], undefined);

  assert.deepEqual(bodyA.portraits['eric prydz'], {
    artistKey: 'eric prydz',
    status: 'ready',
    url256: '/portraits/artists/1111222233334444-256.webp',
    url96: '/portraits/artists/1111222233334444-96.webp',
    source: 'manual',
  });
  assert.deepEqual(bodyA.portraits['four tet'], {
    artistKey: 'four tet',
    status: 'ready',
    url256: '/portraits/artists/aaaa222233334444.jpg',
    source: 'spotify',
  });
  assert.deepEqual(bodyA.portraits['suppressed act'], {
    artistKey: 'suppressed act',
    status: 'suppressed',
  });
  assert.equal(bodyA.alterEgoOf['cirez d'], 'eric prydz');
  assert.equal(bodyA.aliases['4tet'], 'Four Tet');

  // Verify no internal fields leaked anywhere in serialized JSON
  const serialized = JSON.stringify(bodyA);
  assert.ok(!serialized.includes('portraitError'));
  assert.ok(!serialized.includes('portraitLocked'));
  assert.ok(!serialized.includes('retryAfter'));
  assert.ok(!serialized.includes('SECRET_SPOTIFY_ID'));
  assert.ok(!serialized.includes('download_timeout_internal'));

  // Request as Member B -> sees ONLY Member B Exclusive
  const resB = await getAs('member-b', '/portraits');
  assert.equal(resB.status, 200);
  const bodyB = (await resB.json()) as MemberPortraitsResponse;
  assert.deepEqual(Object.keys(bodyB.portraits), ['member b exclusive']);
  assert.deepEqual(bodyB.alterEgoOf, {});
  assert.deepEqual(bodyB.aliases, {});
});

test('GET /api/portraits?editionId= returns edition performers and ?keys= caps at 50', async () => {
  const { baseStore, getAs } = await setupMemberApi();

  // Seed 60 artists with ready portraits
  const portraits = [];
  for (let i = 1; i <= 60; i++) {
    const key = `artist ${i}`;
    await baseStore.upsertArtist({ key, name: `Artist ${i}`, mbid: `mb-${i}` });
    portraits.push({
      artistKey: key,
      mbid: `mb-${i}`,
      portraitStatus: 'ready' as const,
      portraitKey: `artists/${String(i).padStart(16, '0')}.jpg`,
      portraitSource: 'spotify' as const,
      portraitLocked: false,
      updatedAt: NOW_ISO,
    });
  }
  await baseStore.upsertArtistPortraits(portraits);

  await baseStore.upsertEdition({
    id: 'ed-fest-1',
    key: 'fest/2026-06-01',
    seriesSlug: 'fest',
    year: 2026,
    name: 'Fest 2026',
    status: 'verified',
    performances: [
      { artistKey: 'artist 1', name: 'Artist 1', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
      { artistKey: 'artist 2', name: 'Artist 2', b2b: ['artist 3'], days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
      { artistKey: 'artist 3', name: 'Artist 3', b2b: ['artist 2'], days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
    ],
    updatedAt: NOW_ISO,
  });

  // ?editionId= returns all 3 performers even when member-a has zero logged events
  const edRes = await getAs('member-a', '/portraits?editionId=ed-fest-1');
  assert.equal(edRes.status, 200);
  const edBody = (await edRes.json()) as MemberPortraitsResponse;
  assert.deepEqual(Object.keys(edBody.portraits).sort(), ['artist 1', 'artist 2', 'artist 3']);

  // Unknown editionId returns clean empty map
  const missingEd = await getAs('member-a', '/portraits?editionId=does-not-exist');
  assert.equal(missingEd.status, 200);
  assert.deepEqual(await missingEd.json(), { portraits: {}, alterEgoOf: {}, aliases: {} });

  // ?keys= with 60 keys caps strictly at 50
  const sixtyKeys = Array.from({ length: 60 }, (_, idx) => `artist ${idx + 1}`).join(',');
  const keysRes = await getAs('member-a', `/portraits?keys=${encodeURIComponent(sixtyKeys)}`);
  assert.equal(keysRes.status, 200);
  const keysBody = (await keysRes.json()) as MemberPortraitsResponse;
  assert.equal(Object.keys(keysBody.portraits).length, MAX_PORTRAIT_KEYS_QUERY);
  assert.ok(keysBody.portraits['artist 1']);
  assert.ok(keysBody.portraits['artist 50']);
  assert.equal(keysBody.portraits['artist 51'], undefined);
});

test('lineupApi portrait helpers cache and deduplicate concurrent GET requests across query variants', async (t) => {
  clearApiCache();
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    return new Response(JSON.stringify({ portraits: {}, alterEgoOf: {}, aliases: {} }), { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    clearApiCache();
    globalThis.fetch = original;
  });

  await Promise.all([fetchMemberPortraits(), fetchMemberPortraits(), fetchMemberPortraits()]);
  assert.equal(calls.filter((u) => u === '/api/portraits').length, 1);

  await Promise.all([fetchEditionPortraits('ed-42'), fetchEditionPortraits('ed-42')]);
  assert.equal(calls.filter((u) => u === '/api/portraits?editionId=ed-42').length, 1);

  // Order-insensitive key sorting deduplicates cache hits
  await fetchPortraitsByKeys(['b', 'a']);
  await fetchPortraitsByKeys(['a', 'b']);
  assert.equal(calls.filter((u) => u.startsWith('/api/portraits?keys=')).length, 1);

  // Empty keys avoids network completely
  const emptyRes = await fetchPortraitsByKeys([]);
  assert.deepEqual(emptyRes, { portraits: {}, alterEgoOf: {}, aliases: {} });
  assert.equal(calls.length, 3);

  // Cache clear triggers fresh fetch
  clearApiCache();
  await fetchMemberPortraits();
  assert.equal(calls.filter((u) => u === '/api/portraits').length, 2);
});

// Runs last in this test file because activateSample turns sample mode on for the process.
test('sampleApi answers all /api/portraits variants with empty map and zero network calls', async (t) => {
  clearApiCache();
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('Sample mode must never invoke fetch()');
  }) as typeof fetch;
  t.after(() => {
    clearApiCache();
    globalThis.fetch = original;
  });

  const sample = await activateSample({ mode: 'demo', email: null });
  const empty = { portraits: {}, alterEgoOf: {}, aliases: {} };
  assert.deepEqual(sample.answer('/api/portraits'), empty);
  assert.deepEqual(sample.answer('/api/portraits?editionId=ed-1'), empty);
  assert.deepEqual(sample.answer('/api/portraits?keys=daft%20punk,odesza'), empty);

  // End-to-end through lineupApi with fetch throwing if touched:
  assert.deepEqual(await fetchMemberPortraits(), empty);
  assert.deepEqual(await fetchEditionPortraits('ed-1'), empty);
  assert.deepEqual(await fetchPortraitsByKeys(['daft punk', 'odesza']), empty);
});
