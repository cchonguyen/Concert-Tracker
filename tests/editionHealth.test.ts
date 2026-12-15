import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDuplicateEditions } from '../src/server/entities/editionHealth.ts';

const h = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, key: id, name: `Show ${id}`, year: 2024, startDate: '2024-05-01', status: 'verified', updatedAt: '', ...over }) as any;

test('editions on one day at one venue are grouped; other days, venues, drafts and cancelled ones are not', () => {
  const groups = findDuplicateEditions([
    h('a', { venue: 'The Shrine Expo Hall' }),
    h('b', { venue: 'Shrine Expo Hall' }),
    h('c', { venue: 'Hollywood Palladium' }),
    h('d', { venue: 'Somewhere', venueId: 'v1' }),
    h('e', { venue: 'Somewhere Else', venueId: 'v1' }),
    h('f', { venue: 'Shrine Expo Hall', startDate: '2024-05-02' }),
    h('g', { venue: 'Shrine Expo Hall', status: 'draft' }),
    h('i', { venue: 'Shrine Expo Hall', cancelled: true }),
  ]);
  assert.deepEqual(
    groups.map((g) => g.editions.map((e) => e.id)),
    [['a', 'b'], ['d', 'e']],
  );
  assert.equal(groups[0].date, '2024-05-01');
});

test('no venue on either side is never a duplicate', () => {
  assert.deepEqual(findDuplicateEditions([h('a'), h('b')]), []);
});
