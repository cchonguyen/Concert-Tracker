import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition, undoEditionChange } from '../src/server/canon/editions.ts';
import { applyVenueMerge, findVenueGroups, planVenueMerges } from '../src/server/canon/venueMerge.ts';
import { resolveVenue } from '../src/server/canon/venueResolve.ts';
import type { CanonicalVenue, Edition } from '../src/server/lineup/types.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'vm-')));
const v = (id: string, over: Partial<CanonicalVenue> = {}): CanonicalVenue => ({ id, name: 'Kia Forum', createdAt: '2026-01-01T00:00:00Z', ...over });
const edition = (id: string, over: Partial<Edition> = {}): Edition => ({
  id, key: `k/${id}`, seriesSlug: undefined as any, year: 2026, name: `Show ${id}`, startDate: '2026-06-01',
  status: 'verified', updatedAt: '2026-01-01T00:00:00.000Z', performances: [], ...over,
});

test('same-named venues in one place group; the fullest is kept; another city stays apart', () => {
  const venues = [
    v('a', { city: 'Inglewood, CA' }),
    v('b', { city: 'Inglewood', region: 'CA', country: 'US' }),
    v('c'),
    v('roxy-la', { name: 'The Roxy', city: 'Los Angeles' }),
    v('roxy-bos', { name: 'Roxy', city: 'Boston' }),
    v('unused', { name: 'Kia Forum ' }),
  ];
  const headers = [{ venueId: 'a' }, { venueId: 'b' }, { venueId: 'c' }, { venueId: 'roxy-la' }, { venueId: 'roxy-bos' }];
  const groups = findVenueGroups(venues, headers);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep.id, 'b');
  assert.deepEqual(groups[0].drop.map((d) => d.id).sort(), ['a', 'c']);
});

test('merging moves editions through logged writes, fills empty places, and can be undone', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Cow Palace', city: 'Daly City', region: 'CA', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Cow Palace' });
  const odd = await s.upsertVenue({ name: 'Cow Palace Arena', city: 'Daly City' });
  await writeEdition(s, { edition: edition('e1', { venue: 'Cow Palace', venueId: drop.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e2', { venue: 'Cow Palace', city: 'San Francisco', venueId: drop.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e3', { venue: 'Cow Palace Arena', venueId: odd.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e4', { venue: 'Cow Palace', venueId: keep.id }), actor: 'owner:x', reason: 't' });

  const plan = await planVenueMerges(s);
  assert.deepEqual(plan.map((g) => [g.keep.id, g.drop.map((d) => d.id)]), [[keep.id, [drop.id]]]);

  const r = await applyVenueMerge(s, { keepId: keep.id, dropIds: [drop.id, odd.id] });
  assert.equal(r.moved.length, 3);
  assert.equal(r.left, 0);
  const e1 = (await s.getEdition('e1'))!;
  assert.equal(e1.venueId, keep.id);
  assert.equal(e1.city, 'Daly City');
  assert.equal(e1.region, 'CA');
  const e2 = (await s.getEdition('e2'))!;
  assert.equal(e2.city, 'San Francisco', 'a city already there is never changed');
  assert.ok((await s.listVenuesByAlias('cow palace arena')).some((x) => x.id === keep.id), 'the dropped spelling now finds the kept venue');
  assert.deepEqual(await planVenueMerges(s), []);
  // The bare name now resolves to the kept venue, not the emptied copy.
  assert.equal((await resolveVenue(s, { name: 'Cow Palace' })).id, keep.id);

  const change = r.moved.find((m) => m.editionId === 'e1')!.changeId!;
  const undone = await undoEditionChange(s, 'e1', change, 'owner');
  assert.equal(undone.ok ?? true, true);
  assert.equal((await s.getEdition('e1'))!.venueId, drop.id);
});

test('a merge stops when the request budget runs low and reports what is left', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Grand Park', city: 'Los Angeles', region: 'CA', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Grand Park', city: 'Los Angeles, CA' });
  for (const id of ['g1', 'g2', 'g3']) await writeEdition(s, { edition: edition(id, { venueId: drop.id }), actor: 'owner:x', reason: 't' });
  let calls = 0;
  const r = await applyVenueMerge(s, { keepId: keep.id, dropIds: [drop.id], budgetLeft: () => (calls++ < 1 ? 100 : 0) });
  assert.equal(r.moved.length, 1);
  assert.equal(r.left, 2);
});

test('a merge needs a venue to keep and another to drop', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'X' });
  await assert.rejects(applyVenueMerge(s, { keepId: keep.id, dropIds: [keep.id] }), /at least one other venue/);
  await assert.rejects(applyVenueMerge(s, { keepId: 'nope', dropIds: ['x'] }), /not found/);
});
