import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { needsVenueTie } from '../src/server/canon/venueResolve.ts';
import { findUntiedEditions, tieUntiedEditions, VENUE_TIE_ACTOR } from '../src/server/entities/editionHealth.ts';
import { makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(join(tmpdir(), 'venuetie-')));
const ed = (id: string, extra: Partial<Edition> = {}): Edition => ({
  id,
  key: `show-${id}/2026`,
  year: 2026,
  name: `Show ${id}`,
  startDate: '2026-11-12',
  status: 'verified',
  performances: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
const save = (s: FileLineupStore, e: Edition) => writeEdition(s, { edition: e, actor: 'test', reason: 'test' });

test('a new show is tied to the venue record that already holds shows, not a merged-away copy', async () => {
  const s = await fresh();
  // The Fonda case: the kept record has no city; a merged-away copy with "Los Angeles, CA" still answers the name.
  const kept = await s.upsertVenue({ name: 'The Fonda Theatre', region: 'CA' });
  await s.upsertVenue({ name: 'The Fonda Theatre', city: 'Los Angeles, CA' });
  await s.upsertEdition(ed('first', { venue: 'The Fonda Theatre', venueId: kept.id }));
  await save(s, ed('second', { startDate: '2026-11-13', venue: 'The Fonda Theatre', city: 'Los Angeles', region: 'CA' }));
  assert.equal((await s.getEdition('second'))?.venueId, kept.id);
});

test('a new show at a venue with no record gets one, and the tie is in its change record', async () => {
  const s = await fresh();
  await save(s, ed('a', { venue: 'Tacoma Dome', city: 'Tacoma', region: 'WA', country: 'United States' }));
  const a = await s.getEdition('a');
  assert.ok(a?.venueId);
  const [change] = await s.listEditionChanges('a');
  assert.equal(change.after?.venueId, a.venueId);
});

test('changing the venue text moves the show to the new venue record; same text leaves the record alone', async () => {
  const s = await fresh();
  await save(s, ed('a', { venue: 'Kia Forum', city: 'Inglewood' }));
  const first = (await s.getEdition('a'))!;
  await save(s, { ...first, name: 'Renamed' });
  assert.equal((await s.getEdition('a'))?.venueId, first.venueId);
  await save(s, { ...first, venue: 'Crypto.com Arena', city: 'Los Angeles' });
  const moved = (await s.getEdition('a'))!;
  assert.ok(moved.venueId && moved.venueId !== first.venueId);
});

test('undoing a tie stays undone: an unchanged venue text is never tied again by the undo save', async () => {
  const s = await fresh();
  const v = await s.upsertVenue({ name: 'Q Nightclub', city: 'Seattle' });
  await s.upsertEdition(ed('a', { venue: 'Q Nightclub', city: 'Seattle' }));
  const r = await tieUntiedEditions(s);
  assert.deepEqual(r.tied.map((t) => [t.editionId, t.venueId]), [['a', v.id]]);
  const undo = await undoEditionChange(s, 'a', r.tied[0].changeId!, 'owner');
  assert.equal(undo.ok, true);
  assert.equal((await s.getEdition('a'))?.venueId, undefined);
});

test('a tie that would make a second copy of another show on that date and venue is left untied', async () => {
  const s = await fresh();
  const v = await s.upsertVenue({ name: 'The Hall', city: 'Austin' });
  await s.upsertEdition(ed('kept', { venue: 'The Hall', city: 'Austin', venueId: v.id, subjectKey: 'band' }));
  await save(s, ed('copy', { venue: 'The Hall', city: 'Austin', subjectKey: 'band' }));
  assert.equal((await s.getEdition('copy'))?.venueId, undefined);
});

test('the Data health pass ties matches, lists names with no record, and creates no venue', async () => {
  const s = await fresh();
  await s.upsertVenue({ name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO', country: 'United States' });
  await s.upsertEdition(ed('a', { venue: 'Red Rocks Amphitheatre', city: 'Morrison' }));
  await s.upsertEdition(ed('b', { venue: 'WAMU Theatre', city: 'Seattle' }));
  await s.upsertEdition(ed('c', { venue: 'Somewhere', status: 'draft' }));
  assert.deepEqual(findUntiedEditions(await s.listEditionHeaders({ limit: 100 })).map((e) => e.id), ['a', 'b']);
  const before = (await s.listCanonicalVenues()).length;
  const r = await tieUntiedEditions(s);
  assert.deepEqual(r.tied.map((t) => t.editionId), ['a']);
  assert.deepEqual(r.noMatch.map((e) => e.id), ['b']);
  assert.equal((await s.listCanonicalVenues()).length, before);
  assert.equal((await s.listEditionChanges('a'))[0].actor, VENUE_TIE_ACTOR);
  assert.equal((await s.getEdition('c'))?.venueId, undefined);
});

test('with too little request budget left the show is saved untied, never refused', async () => {
  const s = await fresh();
  const budget = makeBudget();
  budget.used = budget.limit - budget.reserve - 2;
  await runWithBudget(budget, () => save(s, ed('a', { venue: 'Tacoma Dome', city: 'Tacoma' })));
  const a = await s.getEdition('a');
  assert.ok(a);
  assert.equal(a.venueId, undefined);
});

test('needsVenueTie: new shows, changed venue text, never an explicit new record', () => {
  assert.equal(needsVenueTie(ed('a', { venue: 'X' }), null), true);
  assert.equal(needsVenueTie(ed('a', { venue: 'X', venueId: 'v1' }), null), false);
  assert.equal(needsVenueTie(ed('a'), null), false);
  const old = ed('a', { venue: 'X', venueId: 'v1' });
  assert.equal(needsVenueTie({ ...old }, old), false);
  assert.equal(needsVenueTie({ ...old, venue: 'Y' }, old), true);
  assert.equal(needsVenueTie({ ...old, venue: 'Y', venueId: 'v2' }, old), false);
});

test('with create, the named shows get a new venue record and a second show with that name joins it', async () => {
  const s = await fresh();
  await s.upsertEdition(ed('a', { venue: 'Tacoma Dome', city: 'Tacoma', region: 'WA' }));
  await s.upsertEdition(ed('b', { startDate: '2026-11-14', venue: 'Tacoma Dome', city: 'Tacoma', region: 'WA' }));
  await s.upsertEdition(ed('c', { venue: 'WAMU Theatre', city: 'Seattle' }));
  const r = await tieUntiedEditions(s, { create: true, ids: ['a', 'b'] });
  assert.deepEqual(r.tied.map((t) => t.editionId).sort(), ['a', 'b']);
  assert.equal(r.tied[0].venueId, r.tied[1].venueId);
  assert.equal((await s.listCanonicalVenues()).length, 1);
  assert.equal((await s.getEdition('c'))?.venueId, undefined);
});
