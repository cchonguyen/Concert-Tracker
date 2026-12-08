import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  editDistance,
  findSameArtistChecks,
  mergeCleanupRow,
  notSamePairsFor,
  sameArtistRows,
  splitCleanupRow,
  xHalves,
} from '../src/server/entities/sameArtist.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';

const a = (...keys: string[]) => keys.map((key) => ({ key, name: key }));

test('editDistance counts swaps as one edit and stops early', () => {
  assert.equal(editDistance('toliver', 'tolliver'), 1);
  assert.equal(editDistance('akrilla', 'akriila'), 1);
  assert.equal(editDistance('ab', 'ba'), 1);
  assert.equal(editDistance('kaskade', 'deadmau5', 2), 3);
});

test('near names from the 2026-12-07 cleanup are found; short and distinct names are not', () => {
  const checks = findSameArtistChecks(a('don toliver', 'don tolliver', 'chris stussy', 'chris stassy', 'akriila', 'akrilla',
    'good neighbours', 'good neighbors', 'b', 'bk', 'bt', 'zedd', 'zeds dead', 'kaskade', 'alesso'));
  const pairs = checks.filter((c) => c.kind === 'near_name').map((c) => c.keys.join('|')).sort();
  assert.deepEqual(pairs, ['akriila|akrilla', 'chris stassy|chris stussy', 'don toliver|don tolliver', 'good neighbors|good neighbours']);
});

test('spacing alone counts as the same name', () => {
  const checks = findSameArtistChecks(a('d o d', 'dod'));
  assert.deepEqual(checks.map((c) => [c.kind, c.reason]), [['near_name', 'Same letters, different spacing.']]);
});

test('" x " names whose halves are stored on their own are listed once', () => {
  const checks = findSameArtistChecks(a('niiko x swae', 'swae', 'truth x lies', 'kaskade'));
  assert.deepEqual(checks.filter((c) => c.kind === 'x_name').map((c) => c.keys), [['niiko x swae', 'swae']]);
});

test('ID collisions are listed, and pairs answered "Different" never come back', () => {
  const checks = findSameArtistChecks(a('fisher', 'fischer', 'morten', 'morten granau'), {
    idCollisions: [['morten', 'morten granau']],
    notSame: [['fischer', 'fisher']],
  });
  assert.deepEqual(checks.map((c) => [c.kind, c.keys.join('|')]), [['id_collision', 'morten|morten granau']]);
});

test('migration 0074 creates the collision and "not same" tables, closed to members', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync('supabase/migrations/0074_artist_same_checks.sql', 'utf8');
  assert.match(sql, /create table if not exists public\.artist_id_collisions/);
  assert.match(sql, /create table if not exists public\.artist_not_same/);
  assert.match(sql, /check \(a_key < b_key\)/);
  assert.match(sql, /revoke all on public\.artist_not_same from anon, authenticated/);
});

test('"Different" on an x_name hides it until a new half is stored', () => {
  const pairs = notSamePairsFor({ kind: 'x_name', keys: ['truth x lies', 'truth', 'lies'] });
  assert.deepEqual(pairs, [['truth', 'truth x lies'], ['lies', 'truth x lies']]);
  assert.equal(findSameArtistChecks(a('truth x lies', 'truth', 'lies'), { notSame: pairs }).length, 0);
  assert.deepEqual(notSamePairsFor({ kind: 'near_name', keys: ['fisher', 'fischer'] }), [['fischer', 'fisher']]);
});

test('merge and split answers become cleanup rows that name existing artists by key', () => {
  const merge = mergeCleanupRow({ key: 'chris stassy', name: 'chris stassy' }, { key: 'chris stussy', name: 'Chris Stussy', mbid: 'm1' });
  assert.equal(merge.status, 'merge_duplicate');
  assert.equal(merge.artistKey, 'chris stassy');
  assert.equal(merge.canonicalKey, 'artist:chris stussy');
  assert.equal(merge.canonicalTargetKey, 'chris stussy');
  assert.throws(() => mergeCleanupRow({ key: 'x', name: 'X' }, { key: 'x', name: 'X' }));

  const combo = { key: 'niiko x swae', name: 'NIIKO X SWAE' };
  const halves = xHalves(combo, (k) => (k === 'swae' ? { key: 'swae', name: 'SWAE', mbid: 'm2' } : undefined));
  assert.deepEqual(halves.map((h) => [h.key, h.isNew]), [['niiko', true], ['swae', false]]);
  const split = splitCleanupRow(combo, halves);
  assert.equal(split.status, 'split_multi_artist');
  assert.deepEqual(split.splitItems.map((i) => i.key), ['NEW', 'artist:swae']);
  assert.throws(() => splitCleanupRow(combo, [halves[1]]));
});

test('sameArtistRows attaches names and IDs to each check', () => {
  const rows = sameArtistRows(
    [{ key: 'morten', name: 'MORTEN', mbid: 'm' }, { key: 'morten granau', name: 'Morten Granau' }],
    { idCollisions: [['morten granau', 'morten']] },
  );
  assert.deepEqual(rows, [
    { kind: 'id_collision', reason: 'MusicBrainz gives both the same artist ID.', artists: [{ key: 'morten', name: 'MORTEN', mbid: 'm' }, { key: 'morten granau', name: 'Morten Granau' }] },
  ]);
});

test('the store records ID collisions, remembers "Different" pairs and a merge answer runs through the cleanup', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'same-artist-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertArtist({ key: 'fisher', name: 'FISHER', mbid: 'mb-fisher' });
    await store.upsertArtist({ key: 'fischer', name: 'Fischer' });
    await store.upsertArtist({ key: 'morten', name: 'MORTEN' });

    await store.recordArtistIdCollision('fischer', 'mb-fisher');
    await store.recordArtistIdCollision('fischer', 'mb-fisher');
    await store.recordArtistIdCollision('morten', 'mb-unknown');
    assert.deepEqual(await store.listArtistIdCollisions(), [['fischer', 'fisher']]);

    await store.addArtistNotSame([['morten', 'fisher'], ['fisher', 'morten'], ['fisher', 'fisher']]);
    assert.deepEqual(await store.listArtistNotSame(), [['fisher', 'morten']]);

    const report = await store.runArtistCleanup([mergeCleanupRow({ key: 'fischer', name: 'Fischer' }, { key: 'fisher', name: 'FISHER' })], {
      dryRun: false,
      actor: 'owner',
      reason: 'test',
    });
    assert.deepEqual(report.failedResolutions, []);
    assert.equal(await store.getArtist('fischer'), null);
    assert.deepEqual(await store.listArtistIdCollisions(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('migration 0075 removes only the 9 listed junk lineup rows', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../supabase/migrations/0075_remove_self_b2b_rows.sql', import.meta.url), 'utf8');
  const ids = sql.match(/'[0-9a-f-]{36}'/g) ?? [];
  assert.equal(ids.length, 9);
  assert.equal(new Set(ids).size, 9);
  assert.match(sql, /delete from public\.performances\s+where id in \(/);
  assert.doesNotMatch(sql, /delete from public\.(canonical_artists|event_editions|logged_events)/);
});
