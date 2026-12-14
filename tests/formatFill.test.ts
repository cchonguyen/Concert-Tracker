import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { applyFormatFill, FORMAT_FILL_BATCH, FORMAT_GUESS_ACTOR, FORMAT_WRITE_COST, guessForEdition, planFormatFill } from '../src/server/events/formatFill.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import type { Entity } from '../src/server/entities/types.ts';

const ed = (id: string, over: Partial<Edition> = {}): Edition => ({
  id,
  key: `${id}/2025`,
  year: 2025,
  name: id,
  startDate: '2025-03-01',
  status: 'verified',
  performances: [],
  updatedAt: '2025-03-02T00:00:00Z',
  ...over,
});
const entity = (id: string, kind: Entity['kind'], name: string): Entity =>
  ({ id, kind, name, nameNormalized: name.toLowerCase(), attrs: {}, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z' }) as Entity;

async function setup(fn: (store: FileLineupStore) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'format-fill-'));
  try {
    const store = new FileLineupStore(dir);
    await store.addEntities([entity('v1', 'venue', 'Exchange LA'), entity('l1', 'label', 'Nightclub')]);
    await store.addEntityLinks([{ fromId: 'v1', toId: 'l1', role: 'has_label', createdAt: '2025-01-01T00:00:00Z' }]);
    for (const e of [
      ed('club', { name: 'Eric Prydz', venue: 'Exchange LA' }),
      ed('after', { name: 'Dreamstate Afterparty', venue: 'Exchange LA' }),
      ed('fest', { name: 'Dirtybird Campout', endDate: '2025-03-03' }),
      ed('set', { name: 'Rooftop thing', format: 'concert' }),
      ed('none', { name: 'Kaskade' }),
    ])
      await writeEdition(store, { edition: e, actor: 'owner', reason: 'create' });
    await fn(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('plan lists rule guesses for empty Formats only, with reasons, and counts no-clue editions', async () => {
  await setup(async (store) => {
    const plan = await planFormatFill(store);
    const got = Object.fromEntries(plan.fills.map((f) => [f.editionId, `${f.guess.format}|${f.guess.reason}`]));
    assert.deepEqual(got, {
      club: 'club_night|The venue is labelled Nightclub',
      after: 'afterparty|The name says "Afterparty"',
      fest: 'festival|Festival: 3 days',
    });
    assert.equal(plan.noClue, 1);
  });
});

test('apply writes through writeEdition under the guess actor and never over a set Format', async () => {
  await setup(async (store) => {
    const r = await applyFormatFill(store, { editionIds: ['club', 'set', 'none'] });
    assert.deepEqual(r.filled.map((f) => f.editionId), ['club']);
    assert.equal(r.skipped, 2);
    const club = await store.getEdition('club');
    assert.equal(club?.format, 'club_night');
    assert.deepEqual(club?.formatReason, { by: 'venue-label', reason: 'The venue is labelled Nightclub', inputs: ['venue label: Nightclub'] });
    assert.equal((await store.getEdition('set'))?.format, 'concert');
    const changes = await store.listEditionChanges('club');
    assert.ok(changes.some((c) => c.actor === FORMAT_GUESS_ACTOR));
  });
});

test('a production-sized batch fits the Workers Free budget, and a short budget leaves the rest for later', async () => {
  // 45 usable calls: labels (2) plus a full batch must fit.
  assert.ok(2 + FORMAT_FILL_BATCH * FORMAT_WRITE_COST <= 45);
  await setup(async (store) => {
    let left = 2 + FORMAT_WRITE_COST; // room for the labels and one write
    const r = await applyFormatFill(store, {
      editionIds: ['club', 'after', 'fest'],
      budgetLeft: () => {
        const now = left;
        left -= FORMAT_WRITE_COST;
        return now;
      },
    });
    assert.equal(r.filled.length + r.left, 3);
    assert.ok(r.left >= 1);
  });
});

test('a multi-night tour edition is never guessed a Festival (same order as scale.ts)', () => {
  const two = { name: 'Some Artist Live', startDate: '2025-05-02', endDate: '2025-05-03' };
  assert.equal(guessForEdition({ ...two, seriesKind: 'tour' }, new Map())?.format === 'festival', false);
  assert.equal(guessForEdition({ ...two }, new Map())?.format, 'festival');
});
