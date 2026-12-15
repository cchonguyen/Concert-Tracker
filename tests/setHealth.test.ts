import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { fixSetNote, setNotesToFix } from '../src/server/entities/setHealth.ts';
import type { Edition, EditionPerformance } from '../src/server/lineup/types.ts';

const act = (artistKey: string, set?: string, quote = artistKey): EditionPerformance => ({
  artistKey, name: artistKey, days: [], stages: [], status: 'billed', confidence: 1,
  sources: [{ sourceType: 'lineup page', sourceUrl: 'https://example.com', quotedSpan: quote, evidence: 'billed', extractor: 'test' }],
  ...(set ? { set } : {}),
} as unknown as EditionPerformance);

async function withStore(fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'set-health-'));
  try {
    const store = new FileLineupStore(dir);
    const edition: Edition = {
      id: 'ed-1', key: 'warped/2025', year: 2025, name: 'Warped Tour', startDate: '2025-07-01', status: 'verified', updatedAt: '2025-07-02T00:00:00Z',
      performances: [
        act('fury', 'w/ MC Dino'),
        act('jaret', 'Bowling For Soup'),
        act('prydz', 'HOLO', 'Eric Prydz presents HOLO'),
        act('bolo', 'Sunrise Set'),
        act('excision', 'Detox', 'Excision'),
        act('plain'),
      ],
    };
    await writeEdition(store, { edition, actor: 'owner', reason: 'create' });
    await fn(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('the store lists every act with a set note, with its quote', async () => {
  await withStore(async (store) => {
    const rows = await store.listActSets();
    assert.equal(rows.length, 5);
    assert.equal(rows.find((r) => r.artistKey === 'prydz')?.quote, 'Eric Prydz presents HOLO');
  });
});

test('only notes that name no set type are listed', async () => {
  await withStore(async (store) => {
    const notes = await setNotesToFix(store);
    assert.deepEqual(notes.map((n) => n.set), ['Bowling For Soup', 'Detox', 'w/ MC Dino']);
    assert.equal(notes[0].editionName, 'Warped Tour');
  });
});

test('Clear removes a note and Named show keeps it as a show; both undo', async () => {
  await withStore(async (store) => {
    assert.deepEqual(await fixSetNote(store, { editionId: 'ed-1', artistKey: 'fury', fix: 'clear' }), { ok: true });
    assert.deepEqual(await fixSetNote(store, { editionId: 'ed-1', artistKey: 'excision', fix: 'show' }), { ok: true });
    const ed = (await store.getEdition('ed-1'))!;
    assert.equal(ed.performances.find((p) => p.artistKey === 'fury')?.set, undefined);
    assert.equal(ed.performances.find((p) => p.artistKey === 'excision')?.set, 'presents Detox');
    assert.deepEqual((await setNotesToFix(store)).map((n) => n.set), ['Bowling For Soup']);
    const clear = (await store.listEditionChanges('ed-1')).find((c) => (c.after as any)?.actSet?.artistKey === 'fury')!;
    assert.equal((await undoEditionChange(store, 'ed-1', clear.id, 'owner')).ok, true);
    assert.equal((await store.getEdition('ed-1'))!.performances.find((p) => p.artistKey === 'fury')?.set, 'w/ MC Dino');
  });
});
