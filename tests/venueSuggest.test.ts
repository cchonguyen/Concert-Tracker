import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { suggestVenueNames } from '../src/server/canon/venueSuggest.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'cb-')));

test('venue suggestions match every typed word from the start of a word of the name', () => {
  const venues = [{ name: 'The Forum' }, { name: 'Forum Theatre' }, { name: 'Brixton Academy' }, { name: 'Fabric' }];
  assert.deepEqual(suggestVenueNames(venues, 'for'), ['Forum Theatre', 'The Forum']);
  assert.deepEqual(suggestVenueNames(venues, 'brix ac'), ['Brixton Academy']);
  assert.deepEqual(suggestVenueNames(venues, 'acad'), ['Brixton Academy']);
  assert.deepEqual(suggestVenueNames(venues, 'xyz'), []);
});

test('the same name spelled two ways is offered once; an empty query lists every name', () => {
  const venues = [{ name: 'Fabric' }, { name: 'FABRIC' }, { name: 'Printworks' }];
  assert.deepEqual(suggestVenueNames(venues, ''), ['Fabric', 'Printworks']);
});

test('a store lists every shared venue record, and the suggestions find a saved venue by name', async () => {
  const s = await fresh();
  await s.upsertVenue({ name: 'The Hall', city: 'Austin', region: 'TX', country: 'US' });
  await s.upsertVenue({ name: 'Hall of Fame Arena', city: 'Cleveland' });
  const all = await s.listCanonicalVenues();
  assert.equal(all.length, 2);
  assert.deepEqual(suggestVenueNames(all, 'hall'), ['Hall of Fame Arena', 'The Hall']);
});
