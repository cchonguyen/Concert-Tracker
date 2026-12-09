import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countNeedsYou } from '../src/services/needsYou.ts';

test('countNeedsYou is all zero when nothing is waiting', () => {
  assert.deepEqual(countNeedsYou({ inbox: [], lookups: [], sameArtist: [], health: { venuePlaces: [], duplicates: [] } }), {
    inbox: 0,
    lookups: 0,
    sameArtist: 0,
    health: 0,
    total: 0,
  });
});

test('countNeedsYou sums each list and the total', () => {
  const counts = countNeedsYou({
    inbox: [{}, {}, {}],
    lookups: [{ status: 'needs_review' }, { status: 'needs_review' }],
    sameArtist: [{}],
    health: { venuePlaces: [{}], duplicates: [[], []] },
  });
  assert.deepEqual(counts, { inbox: 3, lookups: 2, sameArtist: 1, health: 3, total: 9 });
});

test('countNeedsYou counts only lookups that need review', () => {
  const counts = countNeedsYou({
    lookups: [{ status: 'needs_review' }, { status: 'confirmed' }, { status: 'no_data' }, {}, { status: 'needs_review' }],
  });
  assert.equal(counts.lookups, 2);
  assert.equal(counts.total, 2);
});

test('countNeedsYou treats missing or null inputs as zero', () => {
  assert.deepEqual(countNeedsYou({}), { inbox: 0, lookups: 0, sameArtist: 0, health: 0, total: 0 });
  assert.deepEqual(
    countNeedsYou({ inbox: null, lookups: null, sameArtist: null, health: null }),
    { inbox: 0, lookups: 0, sameArtist: 0, health: 0, total: 0 },
  );
  assert.deepEqual(countNeedsYou({ health: { venuePlaces: [{}] } }), { inbox: 0, lookups: 0, sameArtist: 0, health: 1, total: 1 });
});
