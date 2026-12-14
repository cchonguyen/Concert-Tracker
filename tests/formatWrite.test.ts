import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { cleanChoice, setEditionFormat } from '../src/server/events/formatWrite.ts';
import { resolveEvent } from '../src/server/events/inherit.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const edition = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed-1',
  key: 'night/2025',
  year: 2025,
  name: 'Night',
  startDate: '2025-03-01',
  status: 'verified',
  performances: [],
  updatedAt: '2025-03-02T00:00:00Z',
  ...over,
});

async function withStore(over: Partial<Edition>, fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'format-write-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: edition(over), actor: 'owner', reason: 'create' });
    await fn(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('cleanChoice accepts only listed keys', () => {
  assert.deepEqual(cleanChoice({ format: 'boat' }), { format: 'boat' });
  assert.deepEqual(cleanChoice({ format: '' }), { format: null });
  assert.deepEqual(cleanChoice({ houseRules: ['free', 'no_phones', 'free'] }), { houseRules: ['free', 'no_phones'] });
  assert.equal(typeof cleanChoice({ format: 'Boat party' }), 'string');
  assert.equal(typeof cleanChoice({ houseRules: ['bring a towel'] }), 'string');
  assert.equal(typeof cleanChoice({}), 'string');
});

test('the owner writes over a set Format, logged with an owner reason', async () => {
  await withStore({ format: 'club_night' }, async (store) => {
    const r = await setEditionFormat(store, 'ed-1', { format: 'warehouse', houseRules: ['no_phones'] }, { role: 'owner' });
    assert.equal(r.ok && r.applied, true);
    const saved = await store.getEdition('ed-1');
    assert.equal(saved?.format, 'warehouse');
    assert.equal(saved?.formatReason?.by, 'owner');
    assert.deepEqual(saved?.houseRules, ['no_phones']);
    const changes = await store.listEditionChanges('ed-1');
    assert.equal(changes.some((c) => c.after?.format === 'warehouse' && c.actor === 'owner'), true);
  });
});

test('a member fills an empty Format', async () => {
  await withStore({}, async (store) => {
    const r = await setEditionFormat(store, 'ed-1', { format: 'boat' }, { role: 'member', userId: 'u2' });
    assert.equal(r.ok && r.applied, true);
    assert.equal((await store.getEdition('ed-1'))?.formatReason?.by, 'member');
  });
});

test('a member change to a set Format becomes one proposal, and a member cannot clear', async () => {
  await withStore({ format: 'club_night' }, async (store) => {
    const a = await setEditionFormat(store, 'ed-1', { format: 'warehouse' }, { role: 'member', userId: 'u2' });
    const b = await setEditionFormat(store, 'ed-1', { format: 'warehouse' }, { role: 'member', userId: 'u3' });
    assert.ok(a.ok && !a.applied && b.ok && !b.applied);
    const items = await store.listReviewItems({ status: 'open', kind: 'format_suggestion' });
    assert.equal(items.length, 1);
    assert.deepEqual(Object.keys(items[0].payload).sort(), ['by', 'editionName', 'format', 'houseRules']);
    assert.equal((await store.getEdition('ed-1'))?.format, 'club_night');
    const c = await setEditionFormat(store, 'ed-1', { format: null }, { role: 'member', userId: 'u2' });
    assert.equal(c.ok, false);
  });
});

test('linked events show the edition Format without storing it', () => {
  const e = { id: 'e1', editionId: 'ed-1', format: 'Indoor' } as unknown as LoggedEvent;
  const out = resolveEvent(e, edition({ format: 'rooftop', houseRules: ['age_21'], formatReason: { by: 'owner', reason: 'Set by the owner' } }));
  assert.equal(out.editionFormat, 'rooftop');
  assert.deepEqual(out.editionHouseRules, ['age_21']);
  assert.equal(out.format, 'Indoor');
  assert.equal(resolveEvent(e, edition()).editionFormat, undefined);
});

test('a member\'s different house-rule request is a new suggestion, not folded into another waiting one', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'format-write-dedupe-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: edition({ houseRules: ['age_21'] }), actor: 'owner', reason: 'create' });
    const first = await store.addReviewItem({ kind: 'format_suggestion', editionId: 'ed-1', payload: { editionName: 'Night', format: null, houseRules: ['no_phones'], by: 'quote' } });
    const r = await setEditionFormat(store, 'ed-1', { houseRules: ['age_21', 'free'] }, { role: 'member', userId: 'm1' });
    assert.equal(r.ok && !r.applied && r.itemId !== first.id, true, 'a new item for a different request');
    const again = await setEditionFormat(store, 'ed-1', { houseRules: ['free', 'age_21'] }, { role: 'member', userId: 'm2' });
    assert.equal(again.ok && !again.applied && r.ok && !r.applied && again.itemId === r.itemId, true, 'the same request waits once');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
