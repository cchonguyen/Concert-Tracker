import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  artistIdsByKey,
  blockedCleanupRows,
  differentIdsReason,
  editDistance,
  runGuardedArtistCleanup,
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

test('different IDs: the rule reads MusicBrainz first, then Spotify; same ID or one side empty is fine', () => {
  assert.match(differentIdsReason({ mbid: 'a' }, { mbid: 'b' }) ?? '', /MusicBrainz/);
  assert.match(differentIdsReason({ spotifyId: 's1' }, { spotifyId: 's2' }) ?? '', /Spotify/);
  assert.equal(differentIdsReason({ mbid: 'A' }, { mbid: 'a ' }), null);
  assert.equal(differentIdsReason({ mbid: 'a' }, {}), null);
  assert.equal(differentIdsReason({ mbid: 'a', spotifyId: 's1' }, { mbid: 'a', spotifyId: 's1' }), null);
  assert.equal(differentIdsReason(undefined, { mbid: 'b' }), null);
  const ids = artistIdsByKey([{ key: 'x', mbid: 'mb-x' }, { key: 'y' }], [{ artistKey: 'y', mbid: 'mb-y', spotifyId: 'sp-y' }, { artistKey: 'x', mbid: 'mb-portrait', spotifyId: 'sp-x' }]);
  assert.deepEqual(ids.get('x'), { mbid: 'mb-x', spotifyId: 'sp-x' }, 'the catalog MBID wins over the picture record');
  assert.deepEqual(ids.get('y'), { mbid: 'mb-y', spotifyId: 'sp-y' });
});

test('the finder never proposes a near-name pair whose artists hold different IDs', () => {
  const artists = [
    { key: 'fisher', name: 'FISHER', mbid: 'mb-1' },
    { key: 'fischer', name: 'Fischer', mbid: 'mb-2' },
    { key: 'don toliver', name: 'Don Toliver' },
    { key: 'don tolliver', name: 'Don Tolliver', mbid: 'mb-3' },
    { key: 'chris stussy', name: 'Chris Stussy' },
    { key: 'chris stassy', name: 'Chris Stassy' },
  ];
  const ids = artistIdsByKey(artists, [{ artistKey: 'chris stussy', spotifyId: 'sp-a' }, { artistKey: 'chris stassy', spotifyId: 'sp-b' }]);
  const pairs = findSameArtistChecks(artists, { ids }).map((c) => c.keys.join('|')).sort();
  assert.deepEqual(pairs, ['don toliver|don tolliver']);
  // Without an ids map the catalog MBIDs alone still hold the rule.
  assert.deepEqual(findSameArtistChecks(artists).map((c) => c.keys.join('|')).sort(), ['chris stassy|chris stussy', 'don toliver|don tolliver']);
});

test('cleanup rows that would join two artists with different IDs are held back, by key, MBID, name or rename', () => {
  const artists = [
    { key: 'yellow claw', name: 'YELLOW CLAW', mbid: 'mb-yc' },
    { key: 'uro tra h', name: '€URO TRA$H', mbid: 'mb-et' },
    { key: 'seven lion', name: 'Seven Lion' },
    { key: 'seven lions', name: 'Seven Lions', mbid: 'mb-7' },
  ];
  const ids = artistIdsByKey(artists, []);
  const byKey = mergeCleanupRow(artists[1], artists[0]);
  const byMbid = { ...byKey, line: 2, canonicalKey: 'mbid:mb-yc', canonicalTargetKey: '' };
  const byName = { ...byKey, line: 3, artistKey: '', mbid: 'mb-et', canonicalKey: 'artist:YELLOW CLAW', canonicalTargetKey: '' };
  const rename = { ...byKey, line: 4, status: 'rename' as const, canonicalKey: '', canonicalNewKey: 'yellow claw' };
  const fine = { ...mergeCleanupRow(artists[2], artists[3]), line: 5 };
  const blocked = blockedCleanupRows([byKey, byMbid, byName, rename, fine], artists, ids);
  assert.deepEqual(blocked.map((b) => b.line), [1, 2, 3, 4]);
  assert.ok(blocked.every((b) => b.targetKey === 'yellow claw' && /MusicBrainz ID/.test(b.reason)));
});

test('a guarded cleanup refuses a different-ID merge and still runs the rest', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'same-artist-ids-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertArtist({ key: 'fisher', name: 'FISHER', mbid: 'mb-fisher' });
    await store.upsertArtist({ key: 'fischer', name: 'Fischer', mbid: 'mb-fischer' });
    await store.upsertArtist({ key: 'fishr', name: 'Fishr' });
    const by = { dryRun: false, actor: 'owner', reason: 'test' };
    const refused = await runGuardedArtistCleanup(store, [mergeCleanupRow({ key: 'fischer', name: 'Fischer', mbid: 'mb-fischer' }, { key: 'fisher', name: 'FISHER' })], by);
    assert.equal(refused.failedResolutions.length, 1);
    assert.match(refused.failedResolutions[0].reason, /MusicBrainz ID/);
    assert.ok(await store.getArtist('fischer'), 'Fischer stays its own artist');

    const rows = [
      mergeCleanupRow({ key: 'fischer', name: 'Fischer' }, { key: 'fisher', name: 'FISHER' }),
      { ...mergeCleanupRow({ key: 'fishr', name: 'Fishr' }, { key: 'fisher', name: 'FISHER' }), line: 2 },
    ];
    const mixed = await runGuardedArtistCleanup(store, rows, by);
    assert.deepEqual(mixed.failedResolutions.map((f) => f.line), [1]);
    assert.equal(await store.getArtist('fishr'), null, 'the row with no ID of its own merged');
    assert.ok(await store.getArtist('fischer'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('migration 0082 splits the €URO TRA$H set out of YELLOW CLAW through one logged change, and only when nothing moved', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../supabase/migrations/0082_euro_trash_alter_ego.sql', import.meta.url), 'utf8');
  // One owner history entry, written before the rows change, so Manage can undo it.
  assert.match(sql, /insert into public\.user_entity_history[\s\S]*perform public\.canonical_artist_write\(v_entry, 'before', 'after', v_uid\)/);
  // The same state check canonical_apply_artist_change makes; a drifted catalog writes nothing.
  assert.match(sql, /canonical_artist_state\(v_entry, 'db', v_uid\) is distinct from public\.canonical_artist_state\(v_entry, 'before', v_uid\)/);
  assert.equal((sql.match(/nothing written/g) ?? []).length, 2);
  // Keyed by the merged spelling, with no artist records on either side: no artist row is deleted and re-inserted.
  assert.match(sql, /'key', 'uro tra h'/);
  assert.match(sql, /'artists', jsonb_build_object\('before', '\[\]'::jsonb, 'after', '\[\]'::jsonb\)/);
  // The set keeps its verbatim source, the alias moves, and the alter-ego link is set.
  assert.match(sql, /'name', '€URO TRA\$H'/);
  assert.match(sql, /'alias', 'uro tra h', 'name', 'Euro Tra\$h'/);
  assert.match(sql, /set alter_ego_of = 'yellow claw' where key = 'euro tra h'/);
  assert.doesNotMatch(sql, /delete from public\.canonical_artists/);
});
