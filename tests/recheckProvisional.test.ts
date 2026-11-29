import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { recheckProvisionalEditions } from '../src/server/canon/autoVerifyRun.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'recheck-')));
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-11-29T00:00:00.000Z');
const CURSOR = 'recheck_provisional_cursor';

// A provisional edition whose five facts were all written by `actor`.
async function seed(s: FileLineupStore, id: string, actor: string) {
  const edition = {
    id,
    key: `fest-${id}/2026`,
    seriesSlug: `fest-${id}`,
    year: 2026,
    name: 'Fest 2026',
    startDate: '2026-05-16',
    venue: 'Big Field',
    city: 'Austin',
    status: 'provisional',
    updatedAt: '2026-01-01T00:00:00.000Z',
    performances: [{ artistKey: 'kaskade', name: 'Kaskade', verification: 'verified' }],
  } as unknown as Edition;
  await writeEdition(s, { edition, before: null, actor, reason: 'seed' });
}

test('a provisional edition whose five facts come from verified writers becomes verified, logged as system:auto-verify', async () => {
  const s = await fresh();
  await seed(s, 'a1', 'owner:abc');
  const r = await recheckProvisionalEditions(s, { now: T0, budgetLeft: () => 1000 });
  assert.deepEqual(r, { checked: 1, verified: ['a1'] });
  assert.equal((await s.getEdition('a1'))?.status, 'verified');
  const change = (await s.listEditionChanges('a1')).find((c) => c.actor === 'system:auto-verify');
  assert.ok(change, 'a change row with the auto-verify actor exists');
});

test('an edition written only by a member entry stays provisional', async () => {
  const s = await fresh();
  await seed(s, 'm1', 'member:entry');
  const r = await recheckProvisionalEditions(s, { now: T0, budgetLeft: () => 1000 });
  assert.deepEqual(r, { checked: 1, verified: [] });
  assert.equal((await s.getEdition('m1'))?.status, 'provisional');
});

test('the cursor advances across runs, and a finished walk waits 24 hours', async () => {
  const s = await fresh();
  for (const id of ['c1', 'c2', 'c3']) await seed(s, id, 'owner');
  const first = await recheckProvisionalEditions(s, { now: T0, budgetLeft: () => 1000, limit: 2 });
  assert.deepEqual(first, { checked: 2, verified: ['c1', 'c2'] });
  assert.deepEqual(await s.getSetting(CURSOR), { after: 'c2', cycleDoneAt: null });
  const second = await recheckProvisionalEditions(s, { now: T0, budgetLeft: () => 1000, limit: 2 });
  assert.deepEqual(second, { checked: 1, verified: ['c3'] });
  assert.deepEqual(await s.getSetting(CURSOR), { after: null, cycleDoneAt: T0.toISOString() });
  assert.equal(await recheckProvisionalEditions(s, { now: new Date(T0.getTime() + DAY - 1), budgetLeft: () => 1000 }), null);
  await seed(s, 'd1', 'owner');
  const later = await recheckProvisionalEditions(s, { now: new Date(T0.getTime() + DAY), budgetLeft: () => 1000 });
  assert.deepEqual(later, { checked: 1, verified: ['d1'] });
});

test('no check runs when the budget is short, and the cursor is not moved past unchecked editions', async () => {
  const s = await fresh();
  await seed(s, 'b1', 'owner');
  const r = await recheckProvisionalEditions(s, { now: T0, budgetLeft: () => 0 });
  assert.deepEqual(r, { checked: 0, verified: [] });
  assert.equal((await s.getEdition('b1'))?.status, 'provisional');
  assert.deepEqual(await s.getSetting(CURSOR), { after: null, cycleDoneAt: null });
});
