import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFestivalImportStore, type NewImportChange } from '../src/server/festivals/store';

function clock() {
  let t = Date.parse('2026-12-09T08:00:00Z');
  return () => new Date((t += 1000)).toISOString();
}

const change = (name: string): NewImportChange => ({
  tableName: 'event_series',
  rowKey: { slug: name },
  action: 'created',
  oldValue: null,
  newValue: { name },
  editionChangeId: null,
});

test('creates a batch and lists batches newest first', async () => {
  const store = createMemoryFestivalImportStore({ now: clock() });
  const a = await store.createBatch({ actor: 'owner', filename: 'a.csv', rowCount: 3 });
  const b = await store.createBatch({ actor: 'owner', filename: 'b.csv', rowCount: -2 });
  assert.equal(b.rowCount, 0);
  const list = await store.listBatches();
  assert.deepEqual(list.map((x) => x.id), [b.id, a.id]);
  assert.equal(list[0].undoneAt, null);
});

test('appends changes and lists them newest first, per batch', async () => {
  const store = createMemoryFestivalImportStore({ now: clock() });
  const a = await store.createBatch({ actor: 'owner', filename: null, rowCount: 1 });
  const b = await store.createBatch({ actor: 'owner', filename: null, rowCount: 1 });
  await store.appendChanges(a.id, [change('one'), change('two')]);
  await store.appendChanges(b.id, [change('other')]);
  await store.appendChanges(a.id, [change('three')]);
  const list = await store.listChanges(a.id);
  assert.deepEqual(list.map((c) => (c.rowKey as any).slug), ['three', 'two', 'one']);
  assert.ok(list.every((c) => c.batchId === a.id && c.undoneAt === null));
});

test('same-time changes keep the later one first', async () => {
  const store = createMemoryFestivalImportStore({ now: () => '2026-12-09T08:00:00.000Z' });
  const a = await store.createBatch({ actor: 'owner', filename: null, rowCount: 1 });
  await store.appendChanges(a.id, [change('first'), change('second')]);
  const list = await store.listChanges(a.id);
  assert.deepEqual(list.map((c) => (c.rowKey as any).slug), ['second', 'first']);
});

test('appending to an unknown batch is refused', async () => {
  const store = createMemoryFestivalImportStore();
  await assert.rejects(() => store.appendChanges('nope', [change('x')]), /batch not found/);
});

test('marks a change undone once, and a batch undone', async () => {
  const store = createMemoryFestivalImportStore({ now: clock() });
  const a = await store.createBatch({ actor: 'owner', filename: null, rowCount: 1 });
  const [c] = await store.appendChanges(a.id, [change('one')]);
  await store.markChangeUndone(c.id, '2026-12-09T09:00:00Z');
  await assert.rejects(() => store.markChangeUndone(c.id, '2026-12-09T09:01:00Z'), /already undone/);
  assert.equal((await store.listChanges(a.id))[0].undoneAt, '2026-12-09T09:00:00Z');
  await store.markBatchUndone(a.id, '2026-12-09T09:02:00Z');
  await store.markBatchUndone(a.id, '2026-12-09T09:03:00Z');
  assert.equal((await store.getBatch(a.id))?.undoneAt, '2026-12-09T09:02:00Z');
});

test('summary keeps counts only and adds them up', async () => {
  const store = createMemoryFestivalImportStore();
  const a = await store.createBatch({ actor: 'owner', filename: null, rowCount: 2 });
  await store.addToSummary(a.id, { seriesCreated: 1, editionsCreated: 2 });
  await store.addToSummary(a.id, { editionsCreated: 1, bad: Number.NaN });
  assert.deepEqual((await store.getBatch(a.id))?.summary, { seriesCreated: 1, editionsCreated: 3 });
});
