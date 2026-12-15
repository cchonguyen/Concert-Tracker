import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { suggestEditionMatches } from '../src/server/lineup/store/types.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { setEditionCancelled } from '../src/server/canon/editionCancel.ts';
import { autoLinkEdition } from '../src/server/canon/autoLink.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const base = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed-1',
  key: 'winter-fest/2021',
  year: 2021,
  name: 'Winter Fest 2021',
  startDate: '2021-03-20',
  venue: 'Snow Park',
  city: 'Alpe d Huez',
  country: 'France',
  status: 'verified',
  performances: [],
  updatedAt: '2021-01-01T00:00:00Z',
  ...over,
});

async function withStore(fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'edition-cancelled-'));
  try {
    await fn(new FileLineupStore(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('marking an edition cancelled is logged, keeps its status, and undoes', async () => {
  await withStore(async (store) => {
    await writeEdition(store, { edition: base(), actor: 'owner', reason: 'create' });
    const r = await setEditionCancelled(store, { editionId: 'ed-1', cancelled: true, actor: 'owner' });
    assert.equal(r.ok, true);
    assert.ok(r.ok && r.changeId);
    const saved = await store.getEdition('ed-1');
    assert.equal(saved?.cancelled, true);
    assert.equal(saved?.status, 'verified');
    // A later save without the key keeps the mark.
    await writeEdition(store, { edition: { ...saved!, cancelled: undefined, name: 'Winter Fest' }, actor: 'owner', reason: 'rename' });
    assert.equal((await store.getEdition('ed-1'))?.cancelled, true);
    // Marking twice changes nothing.
    const again = await setEditionCancelled(store, { editionId: 'ed-1', cancelled: true, actor: 'owner' });
    assert.equal(again.ok && again.changed, false);
    assert.equal((await undoEditionChange(store, 'ed-1', r.ok ? r.changeId! : '', 'owner')).ok, true);
    assert.ok(!(await store.getEdition('ed-1'))?.cancelled);
  });
});

test('an unknown edition is reported', async () => {
  await withStore(async (store) => {
    const r = await setEditionCancelled(store, { editionId: 'nope', cancelled: true, actor: 'owner' });
    assert.deepEqual(r, { ok: false, reason: 'unknown' });
  });
});

test('a cancelled edition is never suggested or auto-linked', () => {
  const live = base({ id: 'ed-2', key: 'winter-fest/2022', name: 'Winter Fest 2022', year: 2022, startDate: '2022-03-19' });
  const gone = base({ cancelled: true });
  const ids = suggestEditionMatches([gone, live], 'winter fest', { excludeIds: [], limit: 10 }).map((s) => s.id);
  assert.deepEqual(ids, ['ed-2']);
  const event = { id: 'ev', name: 'Winter Fest 2021', startDate: '2021-03-20', venue: 'Snow Park', city: 'Alpe d Huez' } as any;
  assert.equal(autoLinkEdition(event, [gone]), null);
  assert.equal(autoLinkEdition(event, [{ ...gone, cancelled: undefined }])?.id, 'ed-1');
});
