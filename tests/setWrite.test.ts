import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { cleanSetChoice, setActSet } from '../src/server/events/setWrite.ts';
import type { Edition, EditionPerformance } from '../src/server/lineup/types.ts';

const act = (artistKey: string, over: Partial<EditionPerformance> = {}): EditionPerformance => ({
  artistKey, name: artistKey, days: [], stages: [], status: 'billed', confidence: 1,
  sources: [{ sourceType: 'lineup page', sourceUrl: 'https://example.com', quotedSpan: artistKey, evidence: 'billed', extractor: 'test' }],
  ...over,
} as EditionPerformance);

const edition = (performances: EditionPerformance[]): Edition => ({
  id: 'ed-1', key: 'night/2025', year: 2025, name: 'Night', startDate: '2025-03-01', status: 'verified',
  performances, updatedAt: '2025-03-02T00:00:00Z',
});

async function withStore(performances: EditionPerformance[], fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'set-write-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: edition(performances), actor: 'owner', reason: 'create' });
    await fn(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const setOf = async (store: FileLineupStore, key: string) => (await store.getEdition('ed-1'))!.performances.find((p) => p.artistKey === key)?.set;

test('cleanSetChoice takes only wordings that name a set type', () => {
  assert.deepEqual(cleanSetChoice({ artistKey: 'a', set: 'Sunrise Set' }), { artistKey: 'a', slotId: undefined, set: 'Sunrise Set' });
  assert.deepEqual(cleanSetChoice({ artistKey: 'a', set: null }), { artistKey: 'a', slotId: undefined, set: null });
  assert.deepEqual(cleanSetChoice({ artistKey: 'a', set: 'presents HOLO' }), { artistKey: 'a', slotId: undefined, set: 'presents HOLO' });
  assert.equal(typeof cleanSetChoice({ artistKey: 'a', set: 'Bowling For Soup' }), 'string');
  assert.equal(typeof cleanSetChoice({ set: 'DJ Set' }), 'string');
});

test('the owner sets and clears; each change is logged and undoable', async () => {
  await withStore([act('bolo')], async (store) => {
    const r = await setActSet(store, 'ed-1', { artistKey: 'bolo', set: 'Sunrise Set' }, { role: 'owner' });
    assert.equal(r.ok && r.applied, true);
    assert.equal(await setOf(store, 'bolo'), 'Sunrise Set');
    const change = (await store.listEditionChanges('ed-1')).find((c) => (c.after as Record<string, unknown>)?.actSet);
    assert.ok(change, 'change recorded');
    const undone = await undoEditionChange(store, 'ed-1', change!.id, 'owner');
    assert.equal(undone.ok, true);
    assert.equal(await setOf(store, 'bolo'), undefined);
  });
});

test('a member fills an empty set; a different pick on a set act stays personal', async () => {
  await withStore([act('bolo'), act('mk', { set: 'DJ Set' })], async (store) => {
    const filled = await setActSet(store, 'ed-1', { artistKey: 'bolo', set: 'Live' }, { role: 'member' });
    assert.equal(filled.ok && filled.applied, true);
    assert.equal(await setOf(store, 'bolo'), 'Live');
    const other = await setActSet(store, 'ed-1', { artistKey: 'mk', set: 'Live' }, { role: 'member' });
    assert.deepEqual(other, { ok: true, applied: false, personal: true });
    assert.equal(await setOf(store, 'mk'), 'DJ Set');
    const clear = await setActSet(store, 'ed-1', { artistKey: 'mk', set: null }, { role: 'member' });
    assert.equal(clear.ok, false);
  });
});

test('an act not on the lineup is refused', async () => {
  await withStore([act('bolo')], async (store) => {
    const r = await setActSet(store, 'ed-1', { artistKey: 'nobody', set: 'Live' }, { role: 'owner' });
    assert.equal(r.ok, false);
  });
});
