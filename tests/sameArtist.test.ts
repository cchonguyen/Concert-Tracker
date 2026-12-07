import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editDistance, findSameArtistChecks } from '../src/server/entities/sameArtist.ts';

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
