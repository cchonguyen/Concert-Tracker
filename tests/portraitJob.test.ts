import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { runWithBudget, type Budget } from '../src/server/lineup/budget.ts';
import {
  enqueueArtistResolution,
  runJob,
  type PipelineDeps,
} from '../src/server/lineup/pipeline.ts';
import type { ArtistPortrait, FetchResponse, Fetcher } from '../src/server/lineup/types.ts';
import {
  PORTRAITS_PER_RUN,
  enqueuePortraitResolution,
  nextPortraitRetryAfter,
  runResolvePortraits,
} from '../src/server/portraits/job.ts';
import {
  SPOTIFY_BREAKER_MIN_COOLDOWN_SEC,
  clearSpotifyTokenCache,
} from '../src/server/portraits/spotify.ts';
import { createR2PortraitStorage, type R2BucketLike } from '../src/server/portraits/storage.ts';
import {
  addArtistAka,
  mergeArtists,
  planArtistChange,
  removeArtistAka,
  renameArtist,
  undoHistory,
  type SqlCanonicalEntry,
} from '../src/server/entities/canonicalManage.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import type { ArtistCleanupRow } from '../src/server/entities/artistCleanupCsv.ts';

const NO_WAIT = async () => {};

function makeSpotifyId(n: number): string {
  return `sp${String(n).padStart(20, '0')}`;
}

function makeValidJpeg(width = 320, height = 320, salt = 0): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x0b, // length 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01,
    0x01, 0x11, salt & 0xff,
    0xff, 0xd9, // EOI
  ]);
}

function makeTokenFetch(): typeof fetch {
  return async () =>
    new Response(JSON.stringify({ access_token: 'tok-job-test', expires_in: 3600 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

function makeMockR2() {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const bucket: R2BucketLike = {
    async get(key) {
      const hit = objects.get(key);
      if (!hit) return null;
      return {
        etag: 'etag-1',
        size: hit.bytes.byteLength,
        async arrayBuffer() {
          return hit.bytes.slice().buffer;
        },
      };
    },
    async put(key, value, options) {
      const bytes =
        value instanceof Uint8Array
          ? new Uint8Array(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array();
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
  return { objects, storage: createR2PortraitStorage(bucket) };
}

function makePortrait(artistKey: string, overrides: Partial<ArtistPortrait> = {}): ArtistPortrait {
  return {
    artistKey,
    mbid: `mbid-${artistKey}`,
    portraitStatus: 'ready',
    portraitKey: `artists/${artistKey.padEnd(16, '0').slice(0, 16)}.jpg`,
    portraitSource: 'spotify',
    spotifyId: makeSpotifyId(1),
    portraitLocked: false,
    portraitFetchedAt: '2026-12-07T00:00:00.000Z',
    sourceUrl: 'https://i.scdn.co/image/test',
    width: 320,
    height: 320,
    mime: 'image/jpeg',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

function makeCleanupRow(partial: Partial<ArtistCleanupRow> & Pick<ArtistCleanupRow, 'line' | 'artist' | 'artistKey' | 'status'>): ArtistCleanupRow {
  return {
    mbid: '',
    source: 'canonical',
    version: '1',
    invalidReason: '',
    canonicalArtist: '',
    canonicalKey: '',
    canonicalTargetKey: '',
    canonicalNewKey: '',
    setQualifier: '',
    splitItems: [],
    comboAlias: '',
    alterEgoOf: '',
    alterEgoOfKey: '',
    alterEgoTargetKey: '',
    cleanupNotes: '',
    ...partial,
  };
}

// Simulates Postgres canonical_artists + canonical_artist_portraits (ON DELETE CASCADE) + entity_history + 0037/0061 RPCs.
function createMockSupabaseCascadeClient() {
  const artists = new Map<string, { key: string; name: string; mbid: string | null; resolved_at: string | null; alter_ego_of: string | null }>();
  const portraits = new Map<string, Record<string, any>>();
  const history = new Map<string, { id: string; operation: string; manifest: any; undone_at: string | null }>();
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  let upsertCalls = 0;

  function makeTableQuery(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    const getAll = () => {
      if (table === 'canonical_artist_portraits') return [...portraits.values()];
      if (table === 'canonical_artists') return [...artists.values()];
      if (table === 'entity_history' || table === 'user_entity_history') return [...history.values()];
      return [];
    };
    const q: any = {
      select() {
        return q;
      },
      eq(col: string, val: any) {
        filters.push((r) => r[col] === val);
        return q;
      },
      in(col: string, vals: any[]) {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return q;
      },
      order() {
        return q;
      },
      range() {
        return q;
      },
      async maybeSingle() {
        const rows = getAll().filter((r) => filters.every((f) => f(r)));
        return { data: rows[0] ?? null, error: null };
      },
      then(resolve: any) {
        const rows = getAll().filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
      async upsert(payload: any) {
        const list = Array.isArray(payload) ? payload : [payload];
        if (table === 'canonical_artist_portraits') {
          upsertCalls++;
          for (const row of list) {
            if (!artists.has(row.artist_key)) {
              return { data: null, error: { message: `FK violation: missing artist ${row.artist_key}` } };
            }
            portraits.set(row.artist_key, { ...row });
          }
        } else if (table === 'canonical_artists') {
          for (const row of list) {
            artists.set(row.key, {
              key: row.key,
              name: row.name,
              mbid: row.mbid ?? null,
              resolved_at: row.resolved_at ?? null,
              alter_ego_of: row.alter_ego_of ?? null,
            });
          }
        }
        return { data: null, error: null };
      },
      delete() {
        const delFilters: Array<(row: any) => boolean> = [];
        const dq: any = {
          eq(col: string, val: any) {
            delFilters.push((r) => r[col] === val);
            return dq;
          },
          in(col: string, vals: any[]) {
            const set = new Set(vals);
            delFilters.push((r) => set.has(r[col]));
            return dq;
          },
          then(resolve: any) {
            if (table === 'canonical_artist_portraits') {
              for (const [k, row] of portraits) {
                if (delFilters.every((f) => f(row))) portraits.delete(k);
              }
            }
            return Promise.resolve({ data: null, error: null }).then(resolve);
          },
        };
        return dq;
      },
    };
    return q;
  }

  const db = {
    from(table: string) {
      return makeTableQuery(table);
    },
    async rpc(fn: string, args: any) {
      rpcCalls.push({ fn, args });
      if (fn === 'canonical_apply_artist_change') {
        const entry = args.p_entry as SqlCanonicalEntry;
        // Simulate 0037 canonical_artist_write: DELETE every key in artists.before (triggering ON DELETE CASCADE!)
        for (const b of entry.canonical.artists.before) {
          artists.delete(b.key);
          portraits.delete(b.key); // ON DELETE CASCADE
        }
        for (const a of entry.canonical.artists.after) {
          artists.set(a.key, {
            key: a.key,
            name: a.name,
            mbid: a.mbid,
            resolved_at: a.resolved_at,
            alter_ego_of: null,
          });
        }
        history.set(entry.id, { id: entry.id, operation: entry.operation, manifest: entry, undone_at: null });
        return { data: { id: entry.id, operation: entry.operation }, error: null };
      }
      if (fn === 'canonical_undo_artist_change') {
        const h = history.get(args.p_history_id);
        if (!h) return { data: null, error: { code: 'P0001', message: 'No such change.' } };
        const entry = h.manifest as SqlCanonicalEntry;
        // Simulate 0037 undo: DELETE every key in artists.after (triggering ON DELETE CASCADE!) and re-insert artists.before
        for (const a of entry.canonical.artists.after) {
          artists.delete(a.key);
          portraits.delete(a.key); // ON DELETE CASCADE
        }
        for (const b of entry.canonical.artists.before) {
          artists.set(b.key, {
            key: b.key,
            name: b.name,
            mbid: b.mbid,
            resolved_at: b.resolved_at,
            alter_ego_of: null,
          });
        }
        h.undone_at = new Date().toISOString();
        return { data: { id: entry.id, undone: true }, error: null };
      }
      if (fn === 'canonical_artist_cleanup') {
        const rows = (args.p_rows ?? []) as ArtistCleanupRow[];
        if (!args.p_dry_run) {
          for (const r of rows) {
            if (r.status === 'invalid_non_artist' || r.status === 'split_multi_artist') {
              artists.delete(r.artistKey);
              portraits.delete(r.artistKey); // ON DELETE CASCADE
            } else if (r.status === 'merge_duplicate' || r.status === 'remap_set') {
              artists.delete(r.artistKey);
              portraits.delete(r.artistKey); // ON DELETE CASCADE
            } else if (r.status === 'rename' && r.canonicalNewKey && r.canonicalNewKey !== r.artistKey) {
              const old = artists.get(r.artistKey);
              artists.delete(r.artistKey);
              portraits.delete(r.artistKey); // ON DELETE CASCADE
              artists.set(r.canonicalNewKey, {
                key: r.canonicalNewKey,
                name: r.canonicalArtist,
                mbid: old?.mbid ?? null,
                resolved_at: old?.resolved_at ?? null,
                alter_ego_of: old?.alter_ego_of ?? null,
              });
            }
          }
        }
        return {
          data: {
            dryRun: Boolean(args.p_dry_run),
            counts: {
              invalid_non_artist: 0,
              merge_duplicate: 0,
              remap_set: 0,
              split_multi_artist: 0,
              rename: 0,
              link_alter_ego: 0,
            },
            totalRows: rows.length,
            performancesMigrated: 0,
            performancesDeduped: 0,
            newArtistsInserted: 0,
            parentStubsInserted: 0,
            ownerEventsUpdated: 0,
            failedResolutions: [],
            assertions: { remainingDeprecatedActive: 0, orphanedPerformances: 0, missingBlocklistEntries: 0 },
          },
          error: null,
        };
      }
      return { data: null, error: { message: `Unhandled rpc: ${fn}` } };
    },
  } as unknown as SupabaseClient;

  return { db, artists, portraits, history, rpcCalls, getUpsertCalls: () => upsertCalls };
}

test('enqueuePortraitResolution is idempotent for queued, running, and waiting_quota jobs', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-enq-')));
  const now = new Date('2026-12-07T10:00:00.000Z');

  const first = await enqueuePortraitResolution(store, now);
  assert.equal(first.kind, 'resolve_portraits');
  assert.equal(first.status, 'queued');

  // Reuses queued job
  const second = await enqueuePortraitResolution(store, now);
  assert.equal(second.id, first.id);

  // Reuses running job
  await store.updateJob({ ...first, status: 'running' });
  const third = await enqueuePortraitResolution(store, now);
  assert.equal(third.id, first.id);

  // Reuses waiting_quota job
  await store.updateJob({ ...first, status: 'waiting_quota', nextAttemptAt: '2026-12-07T11:00:00.000Z' });
  const fourth = await enqueuePortraitResolution(store, now);
  assert.equal(fourth.id, first.id);

  // Creates a new job once the prior job is confirmed
  await store.updateJob({ ...first, status: 'confirmed', stage: 'done' });
  const fifth = await enqueuePortraitResolution(store, now);
  assert.notEqual(fifth.id, first.id);
  assert.equal(fifth.status, 'queued');
});

test('runResolvePortraits happy path: 5-artist batch writes R2 + DB, self-requeues when >=5 remain, marks done when <5', async () => {
  clearSpotifyTokenCache();
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-happy-')));
  const now = new Date('2026-12-07T12:00:00.000Z');

  // Seed 6 eligible artists (sorted by key: artist-1 .. artist-6)
  for (let i = 1; i <= 6; i++) {
    await store.upsertArtist({
      key: `artist-${i}`,
      name: `Artist ${i}`,
      mbid: `mbid-${i}`,
      resolvedAt: now.toISOString(),
    });
  }

  const fetcher: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.startsWith('https://musicbrainz.org/ws/2/artist/')) {
        const m = /mbid-(\d+)/.exec(url);
        const n = Number(m?.[1] ?? 0);
        // Artist 4 has no Spotify URL relation -> missing (no_spotify_rel)
        if (n === 4) {
          return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [] }) };
        }
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            relations: [
              {
                type: 'free streaming',
                'target-type': 'url',
                url: { resource: `https://open.spotify.com/artist/${makeSpotifyId(n)}` },
              },
            ],
          }),
        };
      }
      if (url.startsWith('https://api.spotify.com/v1/artists/')) {
        const id = url.slice('https://api.spotify.com/v1/artists/'.length);
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            id,
            images: [{ url: `https://i.scdn.co/image/${id}`, width: 320, height: 320 }],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };

  let imgSeq = 0;
  const { objects, storage } = makeMockR2();
  const requeued: string[] = [];

  const job = await enqueuePortraitResolution(store, now);
  const afterFirst = await runResolvePortraits(job, {
    store,
    fetcher,
    now: () => now,
    portraitStorage: storage,
    spotifyClientId: 'cid-happy',
    spotifyClientSecret: 'csec-happy',
    tokenFetch: makeTokenFetch(),
    waitTurn: NO_WAIT,
    binaryFetcher: async (url) => ({
      url,
      status: 200,
      contentType: 'image/jpeg',
      bytes: makeValidJpeg(320, 320, ++imgSeq),
    }),
    onRequeue: async (id) => {
      requeued.push(id);
    },
  });

  // Batch 1 processed 5 artists (4 ready + 1 missing), self-requeued because artist-6 remains
  assert.equal(PORTRAITS_PER_RUN, 5);
  assert.equal(afterFirst.status, 'queued');
  assert.equal(afterFirst.nextAttemptAt, undefined);
  assert.deepEqual(requeued, [job.id]);
  assert.equal(objects.size, 4);

  const p1 = await store.getArtistPortrait('artist-1');
  assert.equal(p1?.portraitStatus, 'ready');
  assert.equal(p1?.portraitSource, 'spotify');
  assert.equal(p1?.portraitLocked, false);
  assert.equal(p1?.width, 320);
  assert.equal(p1?.height, 320);
  assert.equal(p1?.mime, 'image/jpeg');
  assert.ok(p1?.portraitKey && objects.has(p1.portraitKey));

  const p4 = await store.getArtistPortrait('artist-4');
  assert.equal(p4?.portraitStatus, 'missing');
  assert.equal(p4?.portraitSource, 'none');
  assert.equal(p4?.portraitError, 'no_spotify_rel');

  assert.equal(await store.getArtistPortrait('artist-6'), null);

  // Batch 2 processes the remaining 1 artist (< 5) and marks job done (confirmed / done)
  requeued.length = 0;
  const loaded = (await store.getJob(job.id))!;
  const afterSecond = await runResolvePortraits(loaded, {
    store,
    fetcher,
    now: () => now,
    portraitStorage: storage,
    spotifyClientId: 'cid-happy',
    spotifyClientSecret: 'csec-happy',
    tokenFetch: makeTokenFetch(),
    waitTurn: NO_WAIT,
    binaryFetcher: async (url) => ({
      url,
      status: 200,
      contentType: 'image/jpeg',
      bytes: makeValidJpeg(320, 320, ++imgSeq),
    }),
    onRequeue: async (id) => {
      requeued.push(id);
    },
  });

  assert.equal(afterSecond.status, 'confirmed');
  assert.equal(afterSecond.stage, 'done');
  assert.deepEqual(requeued, []);
  const p6 = await store.getArtistPortrait('artist-6');
  assert.equal(p6?.portraitStatus, 'ready');
  assert.equal(objects.size, 5);
});

test('runResolvePortraits parks cleanly when portraitStorage is null (PR preview) without marking artists missing', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-nostorage-')));
  const now = new Date('2026-12-07T12:00:00.000Z');
  await store.upsertArtist({ key: 'porter', name: 'Porter Robinson', mbid: 'mbid-p', resolvedAt: now.toISOString() });

  const job = await enqueuePortraitResolution(store, now);
  const res = await runResolvePortraits(job, {
    store,
    fetcher: {
      async get() {
        throw new Error('Should not fetch when portraitStorage is null');
      },
    },
    now: () => now,
    portraitStorage: null,
  });

  assert.equal(res.status, 'waiting_quota');
  assert.ok(res.nextAttemptAt);
  assert.equal(await store.getArtistPortrait('porter'), null);
});

test('runResolvePortraits escalates failed retryAfter backoff (1h -> 6h -> 24h)', () => {
  const t0 = new Date('2026-12-07T00:00:00.000Z');
  const r1 = nextPortraitRetryAfter(t0, null);
  assert.equal(r1, '2026-12-07T01:00:00.000Z');

  const prior1 = makePortrait('a', { portraitStatus: 'failed', updatedAt: t0.toISOString(), retryAfter: r1 });
  const t1 = new Date('2026-12-07T01:05:00.000Z');
  const r2 = nextPortraitRetryAfter(t1, prior1);
  assert.equal(r2, '2026-12-07T07:05:00.000Z');

  const prior2 = makePortrait('a', { portraitStatus: 'failed', updatedAt: t1.toISOString(), retryAfter: r2 });
  const t2 = new Date('2026-12-07T07:10:00.000Z');
  const r3 = nextPortraitRetryAfter(t2, prior2);
  assert.equal(r3, '2026-12-08T07:10:00.000Z');
});

test('runResolvePortraits partial-batch Spotify 429 & daily budget pause save earlier artists, park job, and never mark remaining missing', async () => {
  clearSpotifyTokenCache();
  const now = new Date('2026-12-07T14:00:00.000Z');

  // Case A: Mid-batch Spotify 429
  const store429 = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-429-')));
  await store429.upsertArtist({ key: 'a-1', name: 'A1', mbid: 'mb-1', resolvedAt: now.toISOString() });
  await store429.upsertArtist({ key: 'a-2', name: 'A2', mbid: 'mb-2', resolvedAt: now.toISOString() });
  await store429.upsertArtist({ key: 'a-3', name: 'A3', mbid: 'mb-3', resolvedAt: now.toISOString() });
  const sp1 = makeSpotifyId(11);
  const sp2 = makeSpotifyId(12);
  const sp3 = makeSpotifyId(13);

  const fetcher429: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mb-1')) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${sp1}` } }] }) };
      }
      if (url.includes('mb-2')) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${sp2}` } }] }) };
      }
      if (url.includes('mb-3')) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${sp3}` } }] }) };
      }
      if (url.endsWith(`/${sp1}`)) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ id: sp1, images: [{ url: 'https://i.scdn.co/ok1', width: 320, height: 320 }] }) };
      }
      if (url.endsWith(`/${sp2}`)) {
        return { url, status: 429, headers: { 'retry-after': '45' }, body: 'Rate limited' };
      }
      throw new Error(`Should not fetch after 429: ${url}`);
    },
  };

  const { storage: storage429 } = makeMockR2();
  const job429 = await enqueuePortraitResolution(store429, now);
  const res429 = await runResolvePortraits(job429, {
    store: store429,
    fetcher: fetcher429,
    now: () => now,
    portraitStorage: storage429,
    spotifyClientId: 'cid-429',
    spotifyClientSecret: 'csec-429',
    tokenFetch: makeTokenFetch(),
    waitTurn: NO_WAIT,
    binaryFetcher: async (url) => ({ url, status: 200, contentType: 'image/jpeg', bytes: makeValidJpeg(320, 320, 1) }),
  });

  assert.equal(res429.status, 'waiting_quota');
  const expectedBreakerUntil = new Date(now.getTime() + SPOTIFY_BREAKER_MIN_COOLDOWN_SEC * 1000).toISOString();
  assert.equal(res429.nextAttemptAt, expectedBreakerUntil);
  assert.equal((await store429.getArtistPortrait('a-1'))?.portraitStatus, 'ready');
  assert.equal(await store429.getArtistPortrait('a-2'), null);
  assert.equal(await store429.getArtistPortrait('a-3'), null);

  // Case B: Mid-batch daily budget exhaustion
  clearSpotifyTokenCache();
  const storeBudget = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-budget-')));
  await storeBudget.upsertArtist({ key: 'b-1', name: 'B1', mbid: 'mb-b1', resolvedAt: now.toISOString() });
  await storeBudget.upsertArtist({ key: 'b-2', name: 'B2', mbid: 'mb-b2', resolvedAt: now.toISOString() });
  const spb1 = makeSpotifyId(21);
  const spb2 = makeSpotifyId(22);

  const fetcherBudget: Fetcher = {
    async get(url): Promise<FetchResponse> {
      if (url.includes('mb-b1')) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${spb1}` } }] }) };
      }
      if (url.includes('mb-b2')) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [{ type: 'free streaming', 'target-type': 'url', url: { resource: `https://open.spotify.com/artist/${spb2}` } }] }) };
      }
      if (url.endsWith(`/${spb1}`)) {
        return { url, status: 200, headers: {}, body: JSON.stringify({ id: spb1, images: [{ url: 'https://i.scdn.co/b1', width: 320, height: 320 }] }) };
      }
      throw new Error(`Should not exceed daily budget: ${url}`);
    },
  };

  const { storage: storageB } = makeMockR2();
  const jobB = await enqueuePortraitResolution(storeBudget, now);
  const resB = await runResolvePortraits(jobB, {
    store: storeBudget,
    fetcher: fetcherBudget,
    now: () => now,
    portraitStorage: storageB,
    spotifyClientId: 'cid-b',
    spotifyClientSecret: 'csec-b',
    spotifyDailyBudget: 1,
    tokenFetch: makeTokenFetch(),
    waitTurn: NO_WAIT,
    binaryFetcher: async (url) => ({ url, status: 200, contentType: 'image/jpeg', bytes: makeValidJpeg(320, 320, 2) }),
  });

  assert.equal(resB.status, 'waiting_quota');
  assert.equal(resB.nextAttemptAt, '2026-12-08T00:00:00.000Z');
  assert.equal((await storeBudget.getArtistPortrait('b-1'))?.portraitStatus, 'ready');
  assert.equal(await storeBudget.getArtistPortrait('b-2'), null);
});

test('runResolvePortraits handles BudgetExhausted gracefully by flushing in runReserved() and self-requeueing', async () => {
  clearSpotifyTokenCache();
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-subreq-')));
  const now = new Date('2026-12-07T15:00:00.000Z');
  await store.upsertArtist({ key: 'c-1', name: 'C1', mbid: 'mb-c1', resolvedAt: now.toISOString() });
  await store.upsertArtist({ key: 'c-2', name: 'C2', mbid: 'mb-c2', resolvedAt: now.toISOString() });

  let calls = 0;
  const tightBudget: Budget = {
    limit: 6,
    reserve: 4,
    used: 0,
    take(n = 1, opts = {}) {
      const ceiling = opts.reserved ? this.limit : this.limit - this.reserve;
      if (this.used + n > ceiling) {
        const err = new Error(`Subrequest budget exhausted: ${this.used} of ${this.limit} used.`);
        err.name = 'BudgetExhausted';
        throw err;
      }
      this.used += n;
    },
  };

  const { storage } = makeMockR2();
  const job = await enqueuePortraitResolution(store, now);
  let requeued = false;

  const res = await runWithBudget(tightBudget, () =>
    runResolvePortraits(job, {
      store,
      fetcher: {
        async get(url): Promise<FetchResponse> {
          calls++;
          if (calls === 1) {
            return { url, status: 200, headers: {}, body: JSON.stringify({ relations: [] }) };
          }
          // 2nd artist hits BudgetExhausted inside fetcher
          tightBudget.take(10);
          return { url, status: 200, headers: {}, body: '{}' };
        },
      },
      now: () => now,
      portraitStorage: storage,
      spotifyClientId: 'cid-sub',
      spotifyClientSecret: 'csec-sub',
      useResponseCache: false,
      waitTurn: NO_WAIT,
      onRequeue: async () => {
        requeued = true;
      },
    }),
  );

  assert.equal(res.status, 'queued');
  assert.equal(requeued, true);
  // First artist was saved despite second hitting BudgetExhausted, and second was NOT marked failed/missing!
  assert.equal((await store.getArtistPortrait('c-1'))?.portraitStatus, 'missing');
  assert.equal(await store.getArtistPortrait('c-2'), null);
});

test('runResolveArtists enqueues resolve_portraits when at least one artist newly receives an mbid', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-postmbid-')));
  const now = new Date('2026-12-07T16:00:00.000Z');
  await store.upsertArtist({ key: 'madeon', name: 'Madeon' });

  const deps: PipelineDeps = {
    store,
    fetcher: {
      async get(url): Promise<FetchResponse> {
        return {
          url,
          status: 200,
          headers: {},
          body: JSON.stringify({
            artists: [{ id: 'mbid-madeon-123', name: 'Madeon', score: 100 }],
          }),
        };
      },
    },
    adapters: [],
    lateAdapters: [],
    gemini: null,
    quota: null,
    search: null,
    now: () => now,
  };

  await enqueueArtistResolution(deps);
  const jobsBefore = await store.listJobs(20);
  const resolveJob = jobsBefore.find((j) => j.kind === 'resolve_artists')!;
  assert.equal(jobsBefore.filter((j) => j.kind === 'resolve_portraits').length, 0);

  const ran = await runJob(deps, resolveJob.id);
  assert.equal(ran?.status, 'confirmed');

  const artist = await store.getArtist('madeon');
  assert.equal(artist?.mbid, 'mbid-madeon-123');

  const jobsAfter = await store.listJobs(20);
  const portraitJobs = jobsAfter.filter((j) => j.kind === 'resolve_portraits');
  assert.equal(portraitJobs.length, 1);
  assert.equal(portraitJobs[0].status, 'queued');
});

test('Cascade protection (FileLineupStore + canonicalManage): alias, rename+undo, merge precedence+undo, and cleanup', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'portrait-cascade-file-')));
  const owner = { userId: 'owner-1', email: 'owner@example.com', role: 'owner' as const };

  // 1. Alias add & remove preserve portrait (via both canonicalManage and applyCanonicalArtistChange)
  await store.upsertArtist({ key: 'illenium', name: 'Illenium', mbid: 'mb-illenium' });
  await store.upsertArtistPortrait(makePortrait('illenium', { portraitKey: 'artists/aaaa1111aaaa1111.jpg', portraitLocked: true }));

  await runAsMember(owner, store, async () => {
    const aliasPlan = await planArtistChange(store, 'illenium', { op: 'alias-add', name: 'Nick Miller' }, '2026-12-07T10:00:00.000Z', { communityCounts: false });
    const fp = await store.canonicalArtistFingerprint(aliasPlan.entry);
    await store.applyCanonicalArtistChange(aliasPlan.entry, fp);
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitLocked, true);

    await store.undoCanonicalArtistChange(aliasPlan.entry.id);
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');

    await addArtistAka(store, 'illenium', 'Illenium Live');
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');
    await removeArtistAka(store, 'illenium', 'Illenium Live');
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');

    // 2. Rename re-keys portrait to newKey and undo restores oldKey (applyCanonicalArtistChange + canonicalManage)
    const renamePlan = await planArtistChange(store, 'illenium', { op: 'rename', name: 'ILLENIUM' }, '2026-12-07T10:05:00.000Z', { communityCounts: false });
    // Same key casing rename preserves portrait
    const fpRenameSame = await store.canonicalArtistFingerprint(renamePlan.entry);
    await store.applyCanonicalArtistChange(renamePlan.entry, fpRenameSame);
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');
    await store.undoCanonicalArtistChange(renamePlan.entry.id);

    const renameDiffPlan = await planArtistChange(store, 'illenium', { op: 'rename', name: 'Illenium Official' }, '2026-12-07T10:06:00.000Z', { communityCounts: false });
    const fpRenameDiff = await store.canonicalArtistFingerprint(renameDiffPlan.entry);
    await store.applyCanonicalArtistChange(renameDiffPlan.entry, fpRenameDiff);
    assert.equal(await store.getArtistPortrait('illenium'), null);
    assert.equal((await store.getArtistPortrait('illenium official'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');
    assert.equal((await store.getArtistPortrait('illenium official'))?.portraitLocked, true);

    await store.undoCanonicalArtistChange(renameDiffPlan.entry.id);
    assert.equal(await store.getArtistPortrait('illenium official'), null);
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');

    // Via canonicalManage renameArtist + undoHistory
    const histRename = await renameArtist(store, 'illenium', 'Illenium Renamed');
    assert.equal((await store.getArtistPortrait('illenium renamed'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');
    await undoHistory(store, histRename.id);
    assert.equal((await store.getArtistPortrait('illenium'))?.portraitKey, 'artists/aaaa1111aaaa1111.jpg');

    // 3. Merge precedence: ready/locked target wins over source
    await store.upsertArtist({ key: 'src-1', name: 'Src One' });
    await store.upsertArtist({ key: 'tgt-1', name: 'Tgt One', mbid: 'mb-tgt1' });
    await store.upsertArtistPortrait(makePortrait('src-1', { mbid: undefined, portraitKey: 'artists/1111111111111111.jpg', portraitStatus: 'ready' }));
    await store.upsertArtistPortrait(makePortrait('tgt-1', { portraitKey: 'artists/2222222222222222.jpg', portraitStatus: 'ready', portraitLocked: true }));

    const mergePlan1 = await planArtistChange(store, 'src-1', { op: 'merge', into: 'tgt-1' }, '2026-12-07T10:10:00.000Z', { communityCounts: false });
    await store.applyCanonicalArtistChange(mergePlan1.entry, await store.canonicalArtistFingerprint(mergePlan1.entry));
    assert.equal(await store.getArtistPortrait('src-1'), null);
    assert.equal((await store.getArtistPortrait('tgt-1'))?.portraitKey, 'artists/2222222222222222.jpg');

    // Undo restores BOTH src-1 and tgt-1 portraits!
    await store.undoCanonicalArtistChange(mergePlan1.entry.id);
    assert.equal((await store.getArtistPortrait('src-1'))?.portraitKey, 'artists/1111111111111111.jpg');
    assert.equal((await store.getArtistPortrait('tgt-1'))?.portraitKey, 'artists/2222222222222222.jpg');

    // 4. Merge precedence: source carries over when target has missing / no portrait
    await store.upsertArtist({ key: 'src-2', name: 'Src Two' });
    await store.upsertArtist({ key: 'tgt-2', name: 'Tgt Two', mbid: 'mb-tgt2' });
    await store.upsertArtistPortrait(makePortrait('src-2', { mbid: undefined, portraitKey: 'artists/3333333333333333.jpg', portraitStatus: 'ready' }));
    await store.upsertArtistPortrait(makePortrait('tgt-2', { portraitKey: undefined, portraitStatus: 'missing', portraitSource: 'none', portraitLocked: false }));

    const histMerge2 = await mergeArtists(store, 'src-2', 'tgt-2');
    assert.equal(await store.getArtistPortrait('src-2'), null);
    assert.equal((await store.getArtistPortrait('tgt-2'))?.portraitKey, 'artists/3333333333333333.jpg');
    assert.equal((await store.getArtistPortrait('tgt-2'))?.portraitStatus, 'ready');
    await undoHistory(store, histMerge2.id);
    assert.equal((await store.getArtistPortrait('src-2'))?.portraitKey, 'artists/3333333333333333.jpg');
    assert.equal((await store.getArtistPortrait('tgt-2'))?.portraitStatus, 'missing');
  });

  // 5. runArtistCleanup preserves & re-keys portraits on rename and merge, drops on blocklist, skips on dryRun
  await store.upsertArtist({ key: 'old-clean', name: 'Old Clean', mbid: 'mb-oldc' });
  await store.upsertArtistPortrait(makePortrait('old-clean', { portraitKey: 'artists/4444444444444444.jpg' }));

  await store.upsertArtist({ key: 'dup-src', name: 'Dup Src', mbid: 'mb-dups' });
  await store.upsertArtist({ key: 'dup-tgt', name: 'Dup Tgt', mbid: 'mb-dupt' });
  await store.upsertArtistPortrait(makePortrait('dup-src', { portraitKey: 'artists/5555555555555555.jpg' }));

  await store.upsertArtist({ key: 'dup-src2', name: 'Dup Src 2', mbid: 'mb-dups2' });
  await store.upsertArtist({ key: 'dup-tgt2', name: 'Dup Tgt 2', mbid: 'mb-dupt2' });
  await store.upsertArtistPortrait(makePortrait('dup-src2', { portraitKey: 'artists/6666666666666666.jpg' }));
  await store.upsertArtistPortrait(makePortrait('dup-tgt2', { portraitKey: 'artists/7777777777777777.jpg', portraitLocked: true }));

  await store.upsertArtist({ key: 'bad-act', name: 'Bad Act' });
  await store.upsertArtistPortrait(makePortrait('bad-act', { portraitKey: 'artists/8888888888888888.jpg' }));

  const cleanupRows: ArtistCleanupRow[] = [
    makeCleanupRow({ line: 1, artist: 'Old Clean', artistKey: 'old-clean', status: 'rename', canonicalArtist: 'New Clean', canonicalNewKey: 'new clean' }),
    makeCleanupRow({ line: 2, artist: 'Dup Src', artistKey: 'dup-src', status: 'merge_duplicate', canonicalKey: 'artist:Dup Tgt', canonicalTargetKey: 'dup-tgt' }),
    makeCleanupRow({ line: 3, artist: 'Dup Src 2', artistKey: 'dup-src2', status: 'merge_duplicate', canonicalKey: 'artist:Dup Tgt 2', canonicalTargetKey: 'dup-tgt2' }),
    makeCleanupRow({ line: 4, artist: 'Bad Act', artistKey: 'bad-act', status: 'invalid_non_artist', invalidReason: 'not an artist' }),
  ];

  // Dry run must not mutate portraits
  await store.runArtistCleanup(cleanupRows, { dryRun: true, actor: 'owner', reason: 'dry test' });
  assert.equal((await store.getArtistPortrait('old-clean'))?.portraitKey, 'artists/4444444444444444.jpg');
  assert.equal(await store.getArtistPortrait('new clean'), null);

  // Real cleanup
  await store.runArtistCleanup(cleanupRows, { dryRun: false, actor: 'owner', reason: 'real test' });
  assert.equal(await store.getArtistPortrait('old-clean'), null);
  assert.equal((await store.getArtistPortrait('new clean'))?.portraitKey, 'artists/4444444444444444.jpg');
  assert.equal(await store.getArtistPortrait('dup-src'), null);
  assert.equal((await store.getArtistPortrait('dup-tgt'))?.portraitKey, 'artists/5555555555555555.jpg');
  assert.equal(await store.getArtistPortrait('dup-src2'), null);
  assert.equal((await store.getArtistPortrait('dup-tgt2'))?.portraitKey, 'artists/7777777777777777.jpg');
  assert.equal(await store.getArtistPortrait('bad-act'), null);
});

test('Cascade protection (mocked SupabaseLineupStore): restores portraits after 0037 and 0061/0062 ON DELETE CASCADE', async () => {
  const mock = createMockSupabaseCascadeClient();
  const store = new SupabaseLineupStore(mock.db);

  // Seed canonical_artists & portraits
  await store.upsertArtist({ key: 'skrillex', name: 'Skrillex', mbid: 'mb-skrillex' });
  await store.upsertArtistPortrait(makePortrait('skrillex', { portraitKey: 'artists/aaaa0000aaaa0000.jpg', portraitLocked: true }));

  // 1. Alias-add (0037 deletes & re-inserts skrillex -> CASCADE wipes portrait -> store restores it!)
  const aliasEntry: SqlCanonicalEntry = {
    id: 'hist-alias-1',
    operation: 'canonical-alias-add',
    summary: 'Added AKA',
    createdAt: '2026-12-07T12:00:00.000Z',
    canonical: {
      key: 'skrillex',
      artists: {
        before: [{ key: 'skrillex', name: 'Skrillex', mbid: 'mb-skrillex', resolved_at: null }],
        after: [{ key: 'skrillex', name: 'Skrillex', mbid: 'mb-skrillex', resolved_at: null }],
      },
      performances: { before: [], after: [] },
      aliases: { before: [], after: [{ alias: 'sonny', name: 'Skrillex' }] },
      owner: { before: [], after: [] },
      ownerTouched: [],
      ownerAliases: { before: [], after: [] },
      ownerLinks: { before: [], after: [] },
      events: { before: [], after: [] },
      activity: [],
    },
  };
  await store.applyCanonicalArtistChange(aliasEntry, 'fp-alias');
  assert.equal((await store.getArtistPortrait('skrillex'))?.portraitKey, 'artists/aaaa0000aaaa0000.jpg');
  assert.equal((await store.getArtistPortrait('skrillex'))?.portraitLocked, true);

  // 2. Rename (0037 deletes skrillex, inserts sonny moore -> portrait re-keyed; undo reverses it!)
  const renameEntry: SqlCanonicalEntry = {
    ...aliasEntry,
    id: 'hist-rename-1',
    operation: 'canonical-rename',
    canonical: {
      ...aliasEntry.canonical,
      key: 'skrillex',
      artists: {
        before: [{ key: 'skrillex', name: 'Skrillex', mbid: 'mb-skrillex', resolved_at: null }],
        after: [{ key: 'sonny moore', name: 'Sonny Moore', mbid: 'mb-skrillex', resolved_at: null }],
      },
    },
  };
  await store.applyCanonicalArtistChange(renameEntry, 'fp-rename');
  assert.equal(await store.getArtistPortrait('skrillex'), null);
  assert.equal((await store.getArtistPortrait('sonny moore'))?.portraitKey, 'artists/aaaa0000aaaa0000.jpg');

  await store.undoCanonicalArtistChange('hist-rename-1');
  assert.equal(await store.getArtistPortrait('sonny moore'), null);
  assert.equal((await store.getArtistPortrait('skrillex'))?.portraitKey, 'artists/aaaa0000aaaa0000.jpg');

  // 3. Merge: locked/ready target wins; undo restores both!
  await store.upsertArtist({ key: 'fred-src', name: 'Fred Src', mbid: 'mb-fsrc' });
  await store.upsertArtist({ key: 'fred-tgt', name: 'Fred Tgt', mbid: 'mb-ftgt' });
  await store.upsertArtistPortrait(makePortrait('fred-src', { portraitKey: 'artists/bbbb0000bbbb0000.jpg' }));
  await store.upsertArtistPortrait(makePortrait('fred-tgt', { portraitKey: 'artists/cccc0000cccc0000.jpg', portraitLocked: true }));

  const mergeEntry1: SqlCanonicalEntry = {
    ...aliasEntry,
    id: 'hist-merge-1',
    operation: 'canonical-merge',
    canonical: {
      ...aliasEntry.canonical,
      key: 'fred-src',
      artists: {
        before: [
          { key: 'fred-src', name: 'Fred Src', mbid: 'mb-fsrc', resolved_at: null },
          { key: 'fred-tgt', name: 'Fred Tgt', mbid: 'mb-ftgt', resolved_at: null },
        ],
        after: [{ key: 'fred-tgt', name: 'Fred Tgt', mbid: 'mb-ftgt', resolved_at: null }],
      },
    },
  };
  await store.applyCanonicalArtistChange(mergeEntry1, 'fp-merge1');
  assert.equal(await store.getArtistPortrait('fred-src'), null);
  assert.equal((await store.getArtistPortrait('fred-tgt'))?.portraitKey, 'artists/cccc0000cccc0000.jpg');

  await store.undoCanonicalArtistChange('hist-merge-1');
  assert.equal((await store.getArtistPortrait('fred-src'))?.portraitKey, 'artists/bbbb0000bbbb0000.jpg');
  assert.equal((await store.getArtistPortrait('fred-tgt'))?.portraitKey, 'artists/cccc0000cccc0000.jpg');

  // 4. Merge: source carries over when target has missing portrait
  await store.upsertArtist({ key: 'carry-src', name: 'Carry Src' });
  await store.upsertArtist({ key: 'carry-tgt', name: 'Carry Tgt' });
  await store.upsertArtistPortrait(makePortrait('carry-src', { portraitKey: 'artists/dddd0000dddd0000.jpg' }));
  await store.upsertArtistPortrait(makePortrait('carry-tgt', { portraitKey: undefined, portraitStatus: 'missing', portraitSource: 'none', portraitLocked: false }));

  const mergeEntry2: SqlCanonicalEntry = {
    ...aliasEntry,
    id: 'hist-merge-2',
    operation: 'canonical-merge',
    canonical: {
      ...aliasEntry.canonical,
      key: 'carry-src',
      artists: {
        before: [
          { key: 'carry-src', name: 'Carry Src', mbid: null, resolved_at: null },
          { key: 'carry-tgt', name: 'Carry Tgt', mbid: null, resolved_at: null },
        ],
        after: [{ key: 'carry-tgt', name: 'Carry Tgt', mbid: null, resolved_at: null }],
      },
    },
  };
  await store.applyCanonicalArtistChange(mergeEntry2, 'fp-merge2');
  assert.equal((await store.getArtistPortrait('carry-tgt'))?.portraitKey, 'artists/dddd0000dddd0000.jpg');
  assert.equal((await store.getArtistPortrait('carry-tgt'))?.portraitStatus, 'ready');

  // 5. runArtistCleanup (0061/0062) preserves & re-keys portraits on rename and merge!
  await store.upsertArtist({ key: 'clean-old', name: 'Clean Old', mbid: 'mb-co' });
  await store.upsertArtistPortrait(makePortrait('clean-old', { portraitKey: 'artists/eeee0000eeee0000.jpg' }));
  await store.upsertArtist({ key: 'clean-msrc', name: 'Clean MSrc' });
  await store.upsertArtist({ key: 'clean-mtgt', name: 'Clean MTgt' });
  await store.upsertArtistPortrait(makePortrait('clean-msrc', { portraitKey: 'artists/ffff0000ffff0000.jpg' }));

  const upsertsBeforeDry = mock.getUpsertCalls();
  await store.runArtistCleanup(
    [
      makeCleanupRow({ line: 1, artist: 'Clean Old', artistKey: 'clean-old', status: 'rename', canonicalArtist: 'Clean New', canonicalNewKey: 'clean new' }),
      makeCleanupRow({ line: 2, artist: 'Clean MSrc', artistKey: 'clean-msrc', status: 'merge_duplicate', canonicalKey: 'artist:Clean MTgt', canonicalTargetKey: 'clean-mtgt' }),
    ],
    { dryRun: true, actor: 'owner', reason: 'dry' },
  );
  assert.equal(mock.getUpsertCalls(), upsertsBeforeDry);

  await store.runArtistCleanup(
    [
      makeCleanupRow({ line: 1, artist: 'Clean Old', artistKey: 'clean-old', status: 'rename', canonicalArtist: 'Clean New', canonicalNewKey: 'clean new' }),
      makeCleanupRow({ line: 2, artist: 'Clean MSrc', artistKey: 'clean-msrc', status: 'merge_duplicate', canonicalKey: 'artist:Clean MTgt', canonicalTargetKey: 'clean-mtgt' }),
    ],
    { dryRun: false, actor: 'owner', reason: 'apply' },
  );
  assert.equal(await store.getArtistPortrait('clean-old'), null);
  assert.equal((await store.getArtistPortrait('clean new'))?.portraitKey, 'artists/eeee0000eeee0000.jpg');
  assert.equal(await store.getArtistPortrait('clean-msrc'), null);
  assert.equal((await store.getArtistPortrait('clean-mtgt'))?.portraitKey, 'artists/ffff0000ffff0000.jpg');
});
