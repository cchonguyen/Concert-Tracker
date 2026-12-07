import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ArtistIdentity, ArtistPortrait, Edition, EditionPerformance } from '../src/server/lineup/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { CanonicalStoreError, PersonalFieldError } from '../src/server/lineup/store/types.ts';

const sql = readFileSync(new URL('../supabase/migrations/0071_artist_portraits.sql', import.meta.url), 'utf8');
const code = sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

const sql0073 = readFileSync(
  new URL('../supabase/migrations/0073_prioritize_portrait_backfill.sql', import.meta.url),
  'utf8',
);
const code0073 = sql0073
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

const freshFileStore = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-store-'));
  return { dir, store: new FileLineupStore(dir) };
};

const samplePortrait = (artistKey: string, overrides: Partial<ArtistPortrait> = {}): ArtistPortrait => ({
  artistKey,
  mbid: `mbid-${artistKey}`,
  portraitStatus: 'ready',
  portraitKey: `artists/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`,
  portraitSource: 'spotify',
  spotifyId: '1234567890123456789012',
  portraitLocked: false,
  portraitFetchedAt: '2026-12-07T08:00:00.000Z',
  sourceUrl: 'https://i.scdn.co/image/ab67616100005174example',
  width: 320,
  height: 320,
  mime: 'image/jpeg',
  updatedAt: '2026-12-07T08:00:00.000Z',
  ...overrides,
});

// 1. Migration 0071 schema validation --------------------------------------------------------------------

test('0071 creates canonical_artist_portraits with checks, cascade FK, indexes, and members_read RLS', () => {
  assert.match(code, /create table if not exists public\.canonical_artist_portraits/i);
  assert.match(
    code,
    /artist_key text primary key references public\.canonical_artists\(key\) on delete cascade/i,
  );
  assert.match(
    code,
    /portrait_status text not null check \(portrait_status in \('ready', 'missing', 'failed', 'suppressed'\)\)/i,
  );
  assert.match(
    code,
    /portrait_source text check \(portrait_source in \('spotify', 'manual', 'none'\)\)/i,
  );
  for (const col of [
    'mbid text',
    'portrait_key text',
    'portrait_key_96 text',
    'spotify_id text',
    'portrait_locked boolean not null default false',
    'portrait_fetched_at timestamptz',
    'portrait_error text',
    'source_url text',
    'width int',
    'height int',
    'mime text',
    'retry_after timestamptz',
    'updated_at timestamptz not null default now()',
  ]) {
    assert.ok(code.toLowerCase().includes(col), `expected column definition: ${col}`);
  }
  assert.match(
    code,
    /create index if not exists canonical_artist_portraits_status_idx[\s\S]*on public\.canonical_artist_portraits \(portrait_status\)/i,
  );
  assert.match(
    code,
    /create index if not exists canonical_artist_portraits_retry_idx[\s\S]*on public\.canonical_artist_portraits \(retry_after\)[\s\S]*where retry_after is not null and not portrait_locked/i,
  );
  assert.match(code, /alter table public\.canonical_artist_portraits enable row level security/i);
  assert.match(
    code,
    /create policy "members_read"[\s\S]*on public\.canonical_artist_portraits[\s\S]*for select to authenticated[\s\S]*using \(true\)/i,
  );
  assert.doesNotMatch(code, /for (insert|update|delete|all)/i, 'no member write policy');
  for (const forbidden of ['companions', 'notes', 'rating', 'price', 'attendance', 'user_id']) {
    assert.ok(!new RegExp(`\\b${forbidden}\\b`, 'i').test(code), `must not contain personal column ${forbidden}`);
  }
});

test('0073 creates prioritized artists_needing_portraits RPC with search_path and service_role lockdown', () => {
  assert.match(code0073, /create or replace function public\.artists_needing_portraits\s*\(/i);
  assert.match(code0073, /p_limit int/i);
  assert.match(code0073, /p_now timestamptz default now\(\)/i);
  assert.match(
    code0073,
    /returns table\s*\(\s*key text,\s*name text,\s*mbid text,\s*resolved_at timestamptz,\s*alter_ego_of text\s*\)/i,
  );
  assert.match(code0073, /language sql/i);
  assert.match(code0073, /\bstable\b/i);
  assert.match(code0073, /set search_path\s*=\s*''/i);
  assert.match(code0073, /from public\.canonical_artists/i);
  assert.match(code0073, /left join public\.canonical_artist_portraits/i);
  assert.match(code0073, /from public\.performances/i);
  assert.match(code0073, /count\s*\(\s*distinct edition_id\s*\)/i);
  assert.match(code0073, /order by coalesce\s*\(\s*perf\.edition_count\s*,\s*0\s*\)\s*desc\s*,\s*a\.key asc/i);
  assert.match(code0073, /limit greatest\s*\(\s*coalesce\s*\(\s*p_limit\s*,\s*0\s*\)\s*,\s*0\s*\)/i);
  assert.match(
    code0073,
    /revoke all on function public\.artists_needing_portraits\(int, timestamptz\) from public, anon, authenticated/i,
  );
  assert.match(
    code0073,
    /grant execute on function public\.artists_needing_portraits\(int, timestamptz\) to service_role/i,
  );
  for (const forbidden of ['companions', 'notes', 'rating', 'price', 'attendance', 'user_id']) {
    assert.ok(!new RegExp(`\\b${forbidden}\\b`, 'i').test(code0073), `must not contain personal column ${forbidden}`);
  }
});

// 2. FileLineupStore unit tests --------------------------------------------------------------------------

test('FileLineupStore: portrait CRUD, batch upsert, personal-field guard, and disk reload persistence', async () => {
  const { dir, store } = await freshFileStore();

  assert.equal(await store.getArtistPortrait('porter robinson'), null);
  assert.deepEqual(await store.getArtistPortraits(['porter robinson']), []);
  assert.deepEqual(await store.listArtistPortraits(), []);

  const p1 = samplePortrait('porter robinson', {
    portraitKey: 'artists/11111111111111111111111111111111-256.webp',
    portraitKey96: 'artists/11111111111111111111111111111111-96.webp',
    mime: 'image/webp',
    width: 256,
    height: 256,
  });
  await store.upsertArtistPortrait(p1);
  assert.deepEqual(await store.getArtistPortrait('porter robinson'), p1);

  const p2 = samplePortrait('madeon');
  const p3 = samplePortrait('virtual self', {
    portraitStatus: 'missing',
    portraitKey: undefined,
    portraitSource: 'none',
    spotifyId: undefined,
    sourceUrl: undefined,
    width: undefined,
    height: undefined,
    mime: undefined,
    portraitError: 'no_spotify_rel',
  });
  await store.upsertArtistPortraits([p2, p3]);
  // Empty batch is a safe no-op.
  await store.upsertArtistPortraits([]);

  assert.deepEqual(
    (await store.getArtistPortraits(['madeon', 'porter robinson', 'madeon', 'unknown'])).map((p) => p.artistKey),
    ['madeon', 'porter robinson'],
  );
  assert.deepEqual(
    (await store.listArtistPortraits()).map((p) => p.artistKey),
    ['madeon', 'porter robinson', 'virtual self'],
  );

  // Personal fields are rejected on single and batch writes.
  for (const field of ['companions', 'notes', 'rating', 'price', 'attendance']) {
    await assert.rejects(
      () => store.upsertArtistPortrait({ ...samplePortrait('bad'), [field]: 'secret' } as any),
      PersonalFieldError,
    );
    await assert.rejects(
      () => store.upsertArtistPortraits([{ ...samplePortrait('bad'), [field]: 'secret' } as any]),
      PersonalFieldError,
    );
  }
  assert.equal(await store.getArtistPortrait('bad'), null);

  // Member scope can read portraits but cannot mutate or delete them.
  const memberStore = store.forUser({ userId: 'member-1', role: 'member' });
  assert.equal((await memberStore.getArtistPortrait('madeon'))?.artistKey, 'madeon');
  await assert.rejects(
    () => memberStore.upsertArtistPortrait(samplePortrait('madeon')),
    (err: unknown) => err instanceof CanonicalStoreError && err.code === 'forbidden',
  );
  await assert.rejects(
    () => memberStore.upsertArtistPortraits([samplePortrait('madeon')]),
    (err: unknown) => err instanceof CanonicalStoreError && err.code === 'forbidden',
  );
  await assert.rejects(
    () => memberStore.deleteArtistPortrait('madeon'),
    (err: unknown) => err instanceof CanonicalStoreError && err.code === 'forbidden',
  );

  // Reload from disk in a brand-new FileLineupStore instance.
  const reloaded = new FileLineupStore(dir);
  assert.deepEqual(await reloaded.getArtistPortrait('porter robinson'), p1);
  assert.deepEqual(
    (await reloaded.listArtistPortraits()).map((p) => p.artistKey),
    ['madeon', 'porter robinson', 'virtual self'],
  );

  // Delete portrait and verify persistence across reload.
  await reloaded.deleteArtistPortrait('madeon');
  await reloaded.deleteArtistPortrait('nonexistent');
  const reloaded2 = new FileLineupStore(dir);
  assert.equal(await reloaded2.getArtistPortrait('madeon'), null);
  assert.deepEqual(
    (await reloaded2.listArtistPortraits()).map((p) => p.artistKey),
    ['porter robinson', 'virtual self'],
  );
});

test('FileLineupStore: loads legacy JSON file without artistPortraits cleanly and cascades deleteArtists', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'portrait-legacy-'));
  await writeFile(
    path.join(dir, 'lineup-store.json'),
    JSON.stringify({
      artists: {
        'virtual self': { key: 'virtual self', name: 'Virtual Self', mbid: 'mb-vs', alterEgoOf: 'porter robinson' },
      },
    }),
  );
  const store = new FileLineupStore(dir);
  assert.deepEqual(await store.listArtistPortraits(), []);

  // upsertArtist without alterEgoOf keeps existing alterEgoOf intact.
  await store.upsertArtist({ key: 'virtual self', name: 'Virtual Self', mbid: 'mb-vs', resolvedAt: '2026-12-07T00:00:00.000Z' });
  assert.equal((await store.getArtist('virtual self'))?.alterEgoOf, 'porter robinson');

  // deleteArtists cascades portrait deletion (matching Postgres ON DELETE CASCADE).
  await store.upsertArtistPortrait(samplePortrait('virtual self', { mbid: 'mb-vs' }));
  await store.deleteArtists(['virtual self']);
  assert.equal(await store.getArtistPortrait('virtual self'), null);
});

test('FileLineupStore: listArtistsNeedingPortraits eligibility rules and portraitHealthCounts', async () => {
  const { store } = await freshFileStore();
  const now = new Date('2026-12-07T12:00:00.000Z');

  const artists: ArtistIdentity[] = [
    { key: 'a-no-mbid', name: 'No MBID' },
    { key: 'b-unfetched', name: 'Unfetched', mbid: 'mb-b' },
    { key: 'c-ready', name: 'Ready', mbid: 'mb-c' },
    { key: 'd-missing', name: 'Missing', mbid: 'mb-d' },
    { key: 'e-suppressed', name: 'Suppressed', mbid: 'mb-e' },
    { key: 'f-failed-due', name: 'Failed Due', mbid: 'mb-f' },
    { key: 'g-failed-future', name: 'Failed Future', mbid: 'mb-g' },
    { key: 'h-failed-no-retry', name: 'Failed No Retry', mbid: 'mb-h' },
    { key: 'i-failed-locked', name: 'Failed Locked', mbid: 'mb-i' },
    { key: 'j-mbid-changed', name: 'MBID Changed', mbid: 'mb-j-new' },
    { key: 'k-mbid-changed-locked', name: 'MBID Changed Locked', mbid: 'mb-k-new' },
    { key: 'l-manual-no-mbid', name: 'Manual No MBID' },
  ];
  for (const a of artists) await store.upsertArtist(a);

  await store.upsertArtistPortraits([
    samplePortrait('c-ready', { mbid: 'mb-c', portraitStatus: 'ready', portraitLocked: false }),
    samplePortrait('d-missing', { mbid: 'mb-d', portraitStatus: 'missing', portraitSource: 'none', portraitLocked: false }),
    samplePortrait('e-suppressed', { mbid: 'mb-e', portraitStatus: 'suppressed', portraitSource: 'none', portraitLocked: true }),
    samplePortrait('f-failed-due', {
      mbid: 'mb-f',
      portraitStatus: 'failed',
      portraitSource: 'none',
      portraitLocked: false,
      retryAfter: '2026-12-07T12:00:00.000Z',
    }),
    samplePortrait('g-failed-future', {
      mbid: 'mb-g',
      portraitStatus: 'failed',
      portraitSource: 'none',
      portraitLocked: false,
      retryAfter: '2026-12-07T13:00:00.000Z',
    }),
    samplePortrait('h-failed-no-retry', {
      mbid: 'mb-h',
      portraitStatus: 'failed',
      portraitSource: 'none',
      portraitLocked: false,
      retryAfter: undefined,
    }),
    samplePortrait('i-failed-locked', {
      mbid: 'mb-i',
      portraitStatus: 'failed',
      portraitSource: 'none',
      portraitLocked: true,
      retryAfter: '2026-12-07T10:00:00.000Z',
    }),
    samplePortrait('j-mbid-changed', { mbid: 'mb-j-old', portraitStatus: 'ready', portraitLocked: false }),
    samplePortrait('k-mbid-changed-locked', {
      mbid: 'mb-k-old',
      portraitStatus: 'ready',
      portraitSource: 'manual',
      portraitLocked: true,
    }),
    samplePortrait('l-manual-no-mbid', {
      mbid: undefined,
      portraitStatus: 'ready',
      portraitSource: 'manual',
      portraitLocked: true,
    }),
  ]);

  const needingAll = await store.listArtistsNeedingPortraits(20, now);
  assert.deepEqual(
    needingAll.map((a) => a.key),
    ['b-unfetched', 'f-failed-due', 'h-failed-no-retry', 'j-mbid-changed'],
  );

  // Limit caps the result set in deterministic key order.
  const needingTwo = await store.listArtistsNeedingPortraits(2, now);
  assert.deepEqual(
    needingTwo.map((a) => a.key),
    ['b-unfetched', 'f-failed-due'],
  );
  assert.deepEqual(await store.listArtistsNeedingPortraits(0, now), []);

  const counts = await store.portraitHealthCounts();
  assert.deepEqual(counts, {
    eligibleWithMbid: 10,
    ready: 4, // c-ready, j-mbid-changed, k-mbid-changed-locked, l-manual-no-mbid
    missing: 1, // d-missing
    failed: 4, // f, g, h, i
    suppressed: 1, // e-suppressed
    manual: 2, // k-mbid-changed-locked, l-manual-no-mbid
    unfetched: 1, // b-unfetched
  });
});

test('FileLineupStore: listArtistsNeedingPortraits prioritizes distinct edition appearances DESC then key ASC', async () => {
  const { store } = await freshFileStore();
  const now = new Date('2026-12-07T12:00:00.000Z');

  const perf = (artistKey: string, slotId?: string): EditionPerformance => ({
    artistKey,
    ...(slotId ? { slotId } : {}),
    name: artistKey,
    days: [],
    stages: [],
    status: 'performed',
    confidence: 1,
    sources: [],
  });
  const edition = (id: string, performances: EditionPerformance[]): Edition => ({
    id,
    key: `ed-${id}`,
    year: 2026,
    name: `Show ${id}`,
    status: 'verified',
    updatedAt: '2026-12-07T00:00:00.000Z',
    performances,
  });

  for (const key of ['a-zero', 'b-one', 'c-ready-three', 'm-dup-same-edition', 'y-two', 'z-three']) {
    await store.upsertArtist({ key, name: key, mbid: `mb-${key}` });
  }
  await store.upsertArtistPortrait(samplePortrait('c-ready-three', { mbid: 'mb-c-ready-three', portraitStatus: 'ready' }));

  // z-three: 3 distinct editions
  // y-two: 2 distinct editions
  // b-one: 1 distinct edition
  // m-dup-same-edition: 2 performances on the SAME edition (counts as 1 distinct edition, NOT 2)
  // a-zero: 0 editions (alphabetically first, must still come last)
  // c-ready-three: 3 distinct editions, already ready (must be excluded)
  await store.upsertEdition(
    edition('ed-1', [
      perf('z-three'),
      perf('y-two'),
      perf('b-one'),
      perf('m-dup-same-edition', 'slot-1'),
      perf('m-dup-same-edition', 'slot-2'),
      perf('c-ready-three'),
    ]),
  );
  await store.upsertEdition(edition('ed-2', [perf('z-three'), perf('y-two'), perf('c-ready-three')]));
  await store.upsertEdition(edition('ed-3', [perf('z-three'), perf('c-ready-three')]));

  const all = await store.listArtistsNeedingPortraits(10, now);
  assert.deepEqual(
    all.map((a) => a.key),
    ['z-three', 'y-two', 'b-one', 'm-dup-same-edition', 'a-zero'],
  );

  const topTwo = await store.listArtistsNeedingPortraits(2, now);
  assert.deepEqual(
    topTwo.map((a) => a.key),
    ['z-three', 'y-two'],
  );
});

// 3. SupabaseLineupStore unit tests (mocked client) ------------------------------------------------------

interface RecordedQuery {
  table: string;
  ops: Array<[string, ...unknown[]]>;
}

interface RecordedRpc {
  fn: string;
  params: Record<string, unknown> | undefined;
}

function fakeSupabase(
  handler: (q: RecordedQuery) => { data: unknown; error: { message: string; code?: string } | null },
  rpcHandler?: (call: RecordedRpc) => { data: unknown; error: { message: string; code?: string } | null },
) {
  const log: RecordedQuery[] = [];
  const rpcLog: RecordedRpc[] = [];
  const db: Record<string, unknown> = {
    from(table: string) {
      const entry: RecordedQuery = { table, ops: [] };
      const builder: any = new Proxy(
        {},
        {
          get: (_target, op: string) => {
            if (op === 'then') {
              return (resolve: any, reject: any) => {
                log.push(entry);
                Promise.resolve(handler(entry)).then(resolve, reject);
              };
            }
            return (...args: unknown[]) => {
              entry.ops.push([op, ...args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
  if (rpcHandler) {
    db.rpc = (fn: string, params?: Record<string, unknown>) => {
      const call: RecordedRpc = { fn, params };
      rpcLog.push(call);
      return Promise.resolve(rpcHandler(call));
    };
  }
  return { db: db as any, log, rpcLog };
}

test('SupabaseLineupStore: alter_ego_of read mapping across all 4 readers and non-destructive upsertArtist', async () => {
  const rawArtist = {
    key: 'virtual self',
    name: 'Virtual Self',
    mbid: 'mb-vs',
    resolved_at: '2026-12-01T00:00:00.000Z',
    alter_ego_of: 'porter robinson',
  };
  const rawPlain = {
    key: 'madeon',
    name: 'Madeon',
    mbid: null,
    resolved_at: null,
    alter_ego_of: null,
  };

  // getArtist
  {
    const { db } = fakeSupabase(() => ({ data: rawArtist, error: null }));
    const a = await new SupabaseLineupStore(db).getArtist('virtual self');
    assert.deepEqual(a, {
      key: 'virtual self',
      name: 'Virtual Self',
      mbid: 'mb-vs',
      resolvedAt: '2026-12-01T00:00:00.000Z',
      alterEgoOf: 'porter robinson',
    });
  }

  // getArtists
  {
    const { db } = fakeSupabase(() => ({ data: [rawArtist, rawPlain], error: null }));
    const list = await new SupabaseLineupStore(db).getArtists(['virtual self', 'madeon']);
    assert.equal(list[0].alterEgoOf, 'porter robinson');
    assert.equal('alterEgoOf' in list[1], false);
  }

  // listArtists
  {
    const { db } = fakeSupabase(() => ({ data: [rawArtist, rawPlain], error: null }));
    const list = await new SupabaseLineupStore(db).listArtists();
    assert.equal(list[0].alterEgoOf, 'porter robinson');
    assert.equal('alterEgoOf' in list[1], false);
  }

  // listUnresolvedArtists
  {
    const { db } = fakeSupabase(() => ({
      data: [{ ...rawArtist, resolved_at: null }, rawPlain],
      error: null,
    }));
    const list = await new SupabaseLineupStore(db).listUnresolvedArtists(50);
    assert.deepEqual(list[0], {
      key: 'virtual self',
      name: 'Virtual Self',
      mbid: 'mb-vs',
      alterEgoOf: 'porter robinson',
    });
    assert.deepEqual(list[1], {
      key: 'madeon',
      name: 'Madeon',
      mbid: undefined,
    });
  }

  // upsertArtist: omits alter_ego_of when undefined (non-destructive), writes when provided, clears on ''
  {
    const { db, log } = fakeSupabase(() => ({ data: null, error: null }));
    const store = new SupabaseLineupStore(db);

    await store.upsertArtist({ key: 'virtual self', name: 'Virtual Self', mbid: 'mb-vs', resolvedAt: '2026-12-07T00:00:00.000Z' });
    const row1 = log[0].ops.find((o) => o[0] === 'upsert')![1] as Record<string, unknown>;
    assert.equal('alter_ego_of' in row1, false, 'omitting alterEgoOf must not overwrite alter_ego_of');

    await store.upsertArtist({ key: 'virtual self', name: 'Virtual Self', alterEgoOf: 'porter robinson' });
    const row2 = log[1].ops.find((o) => o[0] === 'upsert')![1] as Record<string, unknown>;
    assert.equal(row2.alter_ego_of, 'porter robinson');

    await store.upsertArtist({ key: 'virtual self', name: 'Virtual Self', alterEgoOf: '' });
    const row3 = log[2].ops.find((o) => o[0] === 'upsert')![1] as Record<string, unknown>;
    assert.equal(row3.alter_ego_of, null);
  }
});

test('SupabaseLineupStore: portrait CRUD, 200-key chunking, 1000-row paging, batch upsert, and guards', async () => {
  const dbRow = {
    artist_key: 'porter robinson',
    mbid: 'mb-pr',
    portrait_status: 'ready',
    portrait_key: 'artists/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
    portrait_key_96: 'artists/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-96.webp',
    portrait_source: 'spotify',
    spotify_id: '3dz0NnIZhtKKeXZxLOxCam',
    portrait_locked: false,
    portrait_fetched_at: '2026-12-07T08:00:00.000Z',
    portrait_error: null,
    source_url: 'https://i.scdn.co/image/abc',
    width: 320,
    height: 320,
    mime: 'image/jpeg',
    retry_after: null,
    updated_at: '2026-12-07T08:00:00.000Z',
  };

  // getArtistPortrait
  {
    const { db, log } = fakeSupabase(() => ({ data: dbRow, error: null }));
    const got = await new SupabaseLineupStore(db).getArtistPortrait('porter robinson');
    assert.deepEqual(got, {
      artistKey: 'porter robinson',
      mbid: 'mb-pr',
      portraitStatus: 'ready',
      portraitKey: 'artists/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg',
      portraitKey96: 'artists/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-96.webp',
      portraitSource: 'spotify',
      spotifyId: '3dz0NnIZhtKKeXZxLOxCam',
      portraitLocked: false,
      portraitFetchedAt: '2026-12-07T08:00:00.000Z',
      sourceUrl: 'https://i.scdn.co/image/abc',
      width: 320,
      height: 320,
      mime: 'image/jpeg',
      updatedAt: '2026-12-07T08:00:00.000Z',
    });
    assert.equal(log[0].table, 'canonical_artist_portraits');
    assert.deepEqual(log[0].ops.find((o) => o[0] === 'eq'), ['eq', 'artist_key', 'porter robinson']);
  }

  // getArtistPortraits chunks by 200 keys
  {
    const { db, log } = fakeSupabase((q) => {
      const inOp = q.ops.find((o) => o[0] === 'in')!;
      const chunk = inOp[2] as string[];
      return {
        data: chunk.slice(0, 1).map((k) => ({ ...dbRow, artist_key: k })),
        error: null,
      };
    });
    const keys = Array.from({ length: 205 }, (_, i) => `artist-${i}`);
    const out = await new SupabaseLineupStore(db).getArtistPortraits([...keys, 'artist-0']);
    assert.equal(log.length, 2);
    assert.equal((log[0].ops.find((o) => o[0] === 'in')![2] as string[]).length, 200);
    assert.equal((log[1].ops.find((o) => o[0] === 'in')![2] as string[]).length, 5);
    assert.equal(out.length, 2);
  }

  // listArtistPortraits pages by 1000
  {
    let calls = 0;
    const { db, log } = fakeSupabase(() => {
      calls++;
      if (calls === 1) {
        return {
          data: Array.from({ length: 1000 }, (_, i) => ({ ...dbRow, artist_key: `k-${String(i).padStart(4, '0')}` })),
          error: null,
        };
      }
      return { data: [{ ...dbRow, artist_key: 'k-1000' }], error: null };
    });
    const all = await new SupabaseLineupStore(db).listArtistPortraits();
    assert.equal(log.length, 2);
    assert.deepEqual(log[0].ops.find((o) => o[0] === 'range'), ['range', 0, 999]);
    assert.deepEqual(log[1].ops.find((o) => o[0] === 'range'), ['range', 1000, 1999]);
    assert.equal(all.length, 1001);
  }

  // upsertArtistPortrait & upsertArtistPortraits (single batch upsert, deduped, personal fields rejected)
  {
    const { db, log } = fakeSupabase(() => ({ data: null, error: null }));
    const store = new SupabaseLineupStore(db);
    await store.upsertArtistPortrait(samplePortrait('porter robinson'));
    assert.equal(log.length, 1);
    assert.equal(log[0].table, 'canonical_artist_portraits');
    const upsertOp = log[0].ops.find((o) => o[0] === 'upsert')!;
    assert.equal((upsertOp[1] as any).artist_key, 'porter robinson');
    assert.deepEqual(upsertOp[2], { onConflict: 'artist_key' });

    await store.upsertArtistPortraits([
      samplePortrait('a', { width: 100 }),
      samplePortrait('b'),
      samplePortrait('a', { width: 320 }),
    ]);
    assert.equal(log.length, 2);
    const batchRows = log[1].ops.find((o) => o[0] === 'upsert')![1] as any[];
    assert.equal(batchRows.length, 2);
    assert.equal(batchRows.find((r) => r.artist_key === 'a').width, 320);

    await assert.rejects(
      () => store.upsertArtistPortrait({ ...samplePortrait('bad'), notes: 'nope' } as any),
      PersonalFieldError,
    );
    await assert.rejects(
      () => store.upsertArtistPortraits([{ ...samplePortrait('bad'), rating: 5 } as any]),
      PersonalFieldError,
    );
    assert.equal(log.length, 2, 'rejected personal-field writes never hit Supabase');
  }

  // deleteArtistPortrait & member forbidden guard & error propagation
  {
    const { db, log } = fakeSupabase(() => ({ data: null, error: null }));
    const store = new SupabaseLineupStore(db);
    await store.deleteArtistPortrait('porter robinson');
    assert.equal(log.length, 1);
    assert.equal(log[0].table, 'canonical_artist_portraits');
    assert.deepEqual(log[0].ops.find((o) => o[0] === 'eq'), ['eq', 'artist_key', 'porter robinson']);

    const memberStore = store.forUser({ userId: 'member-1', role: 'member' });
    await assert.rejects(
      () => memberStore.upsertArtistPortrait(samplePortrait('porter robinson')),
      (err: unknown) => err instanceof CanonicalStoreError && err.code === 'forbidden',
    );
    await assert.rejects(
      () => memberStore.deleteArtistPortrait('porter robinson'),
      (err: unknown) => err instanceof CanonicalStoreError && err.code === 'forbidden',
    );
  }

  // DB errors surface cleanly
  {
    const { db } = fakeSupabase(() => ({ data: null, error: { message: 'relation missing' } }));
    await assert.rejects(() => new SupabaseLineupStore(db).getArtistPortrait('x'), /relation missing/);
  }
});

test('SupabaseLineupStore: listArtistsNeedingPortraits and portraitHealthCounts', async () => {
  const now = new Date('2026-12-07T12:00:00.000Z');

  // listArtistsNeedingPortraits supports both object and array PostgREST FK join shapes
  {
    const { db } = fakeSupabase(() => ({
      data: [
        { key: 'a-unfetched', name: 'A', mbid: 'mb-a', resolved_at: null, alter_ego_of: null, canonical_artist_portraits: null },
        {
          key: 'b-ready',
          name: 'B',
          mbid: 'mb-b',
          resolved_at: null,
          alter_ego_of: null,
          canonical_artist_portraits: { mbid: 'mb-b', portrait_status: 'ready', portrait_locked: false, retry_after: null },
        },
        {
          key: 'c-failed-due',
          name: 'C',
          mbid: 'mb-c',
          resolved_at: null,
          alter_ego_of: 'a-unfetched',
          canonical_artist_portraits: [{ mbid: 'mb-c', portrait_status: 'failed', portrait_locked: false, retry_after: '2026-12-07T11:00:00Z' }],
        },
        {
          key: 'd-failed-future',
          name: 'D',
          mbid: 'mb-d',
          resolved_at: null,
          alter_ego_of: null,
          canonical_artist_portraits: { mbid: 'mb-d', portrait_status: 'failed', portrait_locked: false, retry_after: '2026-12-07T15:00:00Z' },
        },
        {
          key: 'e-mbid-changed',
          name: 'E',
          mbid: 'mb-e-2',
          resolved_at: null,
          alter_ego_of: null,
          canonical_artist_portraits: { mbid: 'mb-e-1', portrait_status: 'missing', portrait_locked: false, retry_after: null },
        },
        {
          key: 'f-locked',
          name: 'F',
          mbid: 'mb-f-2',
          resolved_at: null,
          alter_ego_of: null,
          canonical_artist_portraits: { mbid: 'mb-f-1', portrait_status: 'ready', portrait_locked: true, retry_after: null },
        },
      ],
      error: null,
    }));

    const out = await new SupabaseLineupStore(db).listArtistsNeedingPortraits(5, now);
    assert.deepEqual(
      out.map((a) => ({ key: a.key, alterEgoOf: a.alterEgoOf })),
      [
        { key: 'a-unfetched', alterEgoOf: undefined },
        { key: 'c-failed-due', alterEgoOf: 'a-unfetched' },
        { key: 'e-mbid-changed', alterEgoOf: undefined },
      ],
    );
  }

  // portraitHealthCounts
  {
    const { db } = fakeSupabase((q) => {
      if (q.table === 'canonical_artists') {
        return {
          data: [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }, { key: 'e' }],
          error: null,
        };
      }
      if (q.table === 'canonical_artist_portraits') {
        return {
          data: [
            { artist_key: 'a', portrait_status: 'ready', portrait_source: 'spotify' },
            { artist_key: 'b', portrait_status: 'missing', portrait_source: 'none' },
            { artist_key: 'c', portrait_status: 'failed', portrait_source: 'none' },
            { artist_key: 'd', portrait_status: 'suppressed', portrait_source: 'none' },
            { artist_key: 'manual-only', portrait_status: 'ready', portrait_source: 'manual' },
          ],
          error: null,
        };
      }
      throw new Error(`Unexpected table ${q.table}`);
    });

    const counts = await new SupabaseLineupStore(db).portraitHealthCounts();
    assert.deepEqual(counts, {
      eligibleWithMbid: 5,
      ready: 2,
      missing: 1,
      failed: 1,
      suppressed: 1,
      manual: 1,
      unfetched: 1, // 'e'
    });
  }
});

test('SupabaseLineupStore: listArtistsNeedingPortraits uses artists_needing_portraits RPC in 1 call and falls back cleanly before 0073', async () => {
  const now = new Date('2026-12-07T12:00:00.000Z');

  // 1. RPC succeeds: returns prioritized order in 1 RPC call without touching table scan.
  {
    const { db, log, rpcLog } = fakeSupabase(
      () => {
        throw new Error('fallback table query must not run when RPC succeeds');
      },
      () => ({
        data: [
          { key: 'z-top', name: 'Z Top', mbid: 'mb-z', resolved_at: '2026-12-01T00:00:00.000Z', alter_ego_of: null },
          { key: 'a-next', name: 'A Next', mbid: 'mb-a', resolved_at: null, alter_ego_of: 'z-top' },
        ],
        error: null,
      }),
    );

    const out = await new SupabaseLineupStore(db).listArtistsNeedingPortraits(5, now);
    assert.equal(rpcLog.length, 1);
    assert.deepEqual(rpcLog[0], {
      fn: 'artists_needing_portraits',
      params: { p_limit: 5, p_now: now.toISOString() },
    });
    assert.equal(log.length, 0);
    assert.deepEqual(out, [
      { key: 'z-top', name: 'Z Top', mbid: 'mb-z', resolvedAt: '2026-12-01T00:00:00.000Z' },
      { key: 'a-next', name: 'A Next', mbid: 'mb-a', resolvedAt: undefined, alterEgoOf: 'z-top' },
    ]);
  }

  // 2. RPC missing (PGRST202 and 42883): falls back cleanly to canonical_artists table scan.
  for (const missingErr of [
    { code: 'PGRST202', message: 'Could not find the function public.artists_needing_portraits(p_limit, p_now) in the schema cache' },
    { code: '42883', message: 'function public.artists_needing_portraits(integer, timestamp with time zone) does not exist' },
  ]) {
    const { db, log, rpcLog } = fakeSupabase(
      () => ({
        data: [
          { key: 'a-unfetched', name: 'A', mbid: 'mb-a', resolved_at: null, alter_ego_of: null, canonical_artist_portraits: null },
          {
            key: 'b-ready',
            name: 'B',
            mbid: 'mb-b',
            resolved_at: null,
            alter_ego_of: null,
            canonical_artist_portraits: { mbid: 'mb-b', portrait_status: 'ready', portrait_locked: false, retry_after: null },
          },
        ],
        error: null,
      }),
      () => ({ data: null, error: missingErr }),
    );

    const out = await new SupabaseLineupStore(db).listArtistsNeedingPortraits(5, now);
    assert.equal(rpcLog.length, 1);
    assert.equal(log.length, 1);
    assert.equal(log[0].table, 'canonical_artists');
    assert.deepEqual(
      out.map((a) => a.key),
      ['a-unfetched'],
    );
  }

  // 3. Unexpected DB errors from RPC propagate cleanly instead of falling back silently.
  {
    const { db, log } = fakeSupabase(
      () => {
        throw new Error('must not fall back on unexpected DB error');
      },
      () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }),
    );
    await assert.rejects(
      () => new SupabaseLineupStore(db).listArtistsNeedingPortraits(5, now),
      /statement timeout/,
    );
    assert.equal(log.length, 0);
  }
});
