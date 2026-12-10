import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const base = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed-1',
  key: 'warehouse-night/2025',
  year: 2025,
  name: 'Warehouse Night',
  startDate: '2025-03-01',
  venue: 'Some Venue',
  city: 'Los Angeles',
  status: 'verified',
  performances: [],
  updatedAt: '2025-03-02T00:00:00Z',
  ...over,
});

async function withStore(fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'edition-format-'));
  try {
    await fn(new FileLineupStore(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const reason = { by: 'name' as const, reason: 'The name says "Warehouse"', inputs: ['name: Warehouse Night'] };

test('Format, its reason and house rules are written, logged and undone through writeEdition', async () => {
  await withStore(async (store) => {
    await writeEdition(store, { edition: base(), actor: 'owner', reason: 'create' });
    const first = await store.getEdition('ed-1');
    const r = await writeEdition(store, {
      edition: { ...first!, format: 'warehouse', formatReason: reason, houseRules: ['no_phones', 'age_21'] },
      actor: 'system:format-guess',
      reason: 'format guess',
    });
    assert.equal(r.changed, true);
    assert.equal(r.change?.before?.format, null);
    assert.equal(r.change?.after?.format, 'warehouse');
    assert.deepEqual(r.change?.after?.houseRules, ['age_21', 'no_phones']);
    const saved = await store.getEdition('ed-1');
    assert.equal(saved?.format, 'warehouse');
    assert.deepEqual(saved?.formatReason, reason);

    const undone = await undoEditionChange(store, 'ed-1', r.change!.id, 'owner');
    assert.equal(undone.ok, true);
    const back = await store.getEdition('ed-1');
    assert.equal(back?.format ?? null, null);
    assert.equal(back?.formatReason ?? null, null);
    assert.equal(back?.houseRules ?? null, null);
  });
});

test('an edition save without Format keys keeps the stored Format and records no removal', async () => {
  await withStore(async (store) => {
    await writeEdition(store, { edition: base({ format: 'club_night', formatReason: { by: 'owner', reason: 'Set by you' } }), actor: 'owner', reason: 'create' });
    const { format: _f, formatReason: _r, houseRules: _h, ...rest } = (await store.getEdition('ed-1'))!;
    const r = await writeEdition(store, { edition: { ...rest, city: 'Inglewood' }, actor: 'owner', reason: 'city' });
    assert.equal(r.changed, true);
    assert.equal('format' in (r.change?.after ?? {}), false);
    assert.equal((await store.getEdition('ed-1'))?.format, 'club_night');
  });
});

test('null clears the Format', async () => {
  await withStore(async (store) => {
    await writeEdition(store, { edition: base({ format: 'boat' }), actor: 'owner', reason: 'create' });
    const cur = (await store.getEdition('ed-1'))!;
    const r = await writeEdition(store, { edition: { ...cur, format: null, formatReason: null }, actor: 'owner', reason: 'clear' });
    assert.equal(r.change?.before?.format, 'boat');
    assert.equal(r.change?.after?.format, null);
    assert.equal((await store.getEdition('ed-1'))?.format, undefined);
  });
});
