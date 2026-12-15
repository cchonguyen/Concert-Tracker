import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { entitiesRouter } from '../src/server/entities/routes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { writeEdition, undoEditionChange } from '../src/server/canon/editions.ts';
import { applyVenueFill, inferVenuePlaces, leadingPlace, planVenueFill, VENUE_FILL_ACTOR, VENUE_INFER_ACTOR } from '../src/server/canon/venueFill.ts';
import { BudgetExhausted, countingFetch, makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(join(tmpdir(), 'venuefill-')));
const ed = (id: string, extra: Partial<Edition>): Edition => ({
  id,
  key: `show-${id}/2025`,
  year: 2025,
  name: `Show ${id}`,
  startDate: '2025-05-01',
  status: 'provisional',
  performances: [],
  updatedAt: '2025-01-01T00:00:00.000Z',
  ...extra,
});
const put = (s: FileLineupStore, e: Edition) => writeEdition(s, { edition: e, actor: 'test', reason: 'setup' });

async function seeded() {
  const s = await fresh();
  // Editions saved before saves tied shows to venues: seeded straight into the store, untied.
  await s.upsertVenue({ name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO', country: 'United States' });
  await s.upsertVenue({ name: 'Red Rocks Amphitheatre' });
  await s.upsertVenue({ name: 'The Fillmore', city: 'San Francisco', country: 'United States' });
  await s.upsertVenue({ name: 'The Fillmore', city: 'Denver', country: 'United States' });
  await s.upsertEdition(ed('a', { venue: 'Red Rocks Amphitheatre' })); // all empty: filled from the venue
  // A row saved before writeEdition tidied places: the state is still in the city box.
  await s.upsertEdition(ed('b', { venue: 'Somewhere', city: 'Austin, TX' })); // state split from the city
  await s.upsertEdition(ed('c', { venue: 'Red Rocks Amphitheatre', city: 'Denver' })); // another city: nothing filled
  await s.upsertEdition(ed('d', { venue: 'The Fillmore' })); // two places: a choice
  await s.upsertEdition(ed('e', { venue: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO', country: 'United States' })); // full
  return s;
}

test('the preview fills only empty fields, splits "City, ST", and lists venues with several places as choices', async () => {
  const s = await seeded();
  const plan = await planVenueFill(s, { budgetLeft: () => 1000 });
  const by = new Map(plan.fills.map((f) => [f.editionId, f]));
  assert.deepEqual(by.get('a')?.after, { city: 'Morrison', region: 'CO', country: 'United States' });
  assert.deepEqual(by.get('a')?.from, ['venue']);
  assert.deepEqual(by.get('b')?.after, { city: 'Austin', region: 'TX', country: 'United States' });
  assert.deepEqual(by.get('b')?.from, ['city']);
  assert.equal(by.has('c'), false);
  assert.equal(by.has('e'), false);
  assert.deepEqual(plan.choices.map((c) => c.editionId), ['d']);
  assert.equal(plan.choices[0].choices.length, 2);
});

test('apply writes one logged, undoable change per edition and ignores a pick the venue records do not hold', async () => {
  const s = await seeded();
  const r = await applyVenueFill(s, {
    editionIds: ['a', 'b', 'c', 'e'],
    picks: [{ editionId: 'd', location: { city: 'Denver' } }],
    budgetLeft: () => 1000,
  });
  assert.equal(r.filled.length, 3);
  assert.equal(r.skipped, 2);
  assert.equal((await s.getEdition('a'))?.region, 'CO');
  assert.equal((await s.getEdition('c'))?.city, 'Denver');
  assert.equal((await s.getEdition('c'))?.country, undefined);
  assert.equal((await s.getEdition('d'))?.city, 'Denver');
  const bad = await applyVenueFill(s, { picks: [{ editionId: 'a', location: { city: 'Nowhere' } }], budgetLeft: () => 1000 });
  assert.equal(bad.filled.length, 0);
  const changes = await s.listEditionChanges('a');
  const fill = changes.find((c) => c.actor === VENUE_FILL_ACTOR);
  assert.ok(fill, 'the fill is recorded');
  const undo = await undoEditionChange(s, 'a', fill!.id, 'owner');
  assert.equal(undo.ok, true);
  assert.equal((await s.getEdition('a'))?.city, undefined);
});

test('a run out of budget leaves the rest for the next press', async () => {
  const s = await seeded();
  const r = await applyVenueFill(s, { editionIds: ['a', 'b'], budgetLeft: () => 0 });
  assert.deepEqual(r, { filled: [], skipped: 0, left: 2 });
});

test('the routes are owner only', async () => {
  const s = await seeded();
  const app = (role: 'owner' | 'member') => {
    const a = express();
    a.use(express.json());
    a.use((_req, _res, next) => runAsMember({ role, uid: 'u1' } as any, s as any, next));
    a.use('/api', entitiesRouter({ store: s } as any));
    return a;
  };
  assert.equal((await dispatch(app('member'), { method: 'GET', url: '/api/manage/canonical/venue-fill' })).status, 403);
  const owner = await dispatch(app('owner'), { method: 'GET', url: '/api/manage/canonical/venue-fill' });
  assert.equal(owner.status, 200);
  assert.ok(owner.json().fills.length >= 2);
});

// A store whose calls each cost subrequests through countingFetch, as the Supabase store's do.
function costed(s: FileLineupStore, cost: Record<string, number>) {
  return new Proxy(s, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof v !== 'function' || !(String(prop) in cost)) return v;
      return async (...args: unknown[]) => {
        for (let i = 0; i < cost[String(prop)]; i++) await countingFetch('http://x.invalid/');
        return v.apply(target, args);
      };
    },
  });
}

test('a spent budget never leaves a saved edition without its change record', async () => {
  const s = await seeded();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  try {
    const budget = makeBudget();
    const store = costed(s, { upsertEdition: 5, recordEditionChange: 1 });
    // Only the edition save fits under the ordinary ceiling; the change record needs the reserve.
    budget.used = budget.limit - budget.reserve - 5;
    const edition = (await s.getEdition('a'))!;
    const w = await runWithBudget(budget, () =>
      writeEdition(store as any, { edition: { ...edition, city: 'Morrison' }, before: edition, actor: VENUE_FILL_ACTOR, reason: 'test' }),
    );
    assert.equal(w.changed, true);
    assert.ok(w.change);
    assert.equal(budget.used, budget.limit - budget.reserve + 1);
    // Outside the change record, the reserve stays closed.
    await assert.rejects(runWithBudget(budget, async () => countingFetch('http://x.invalid/')), BudgetExhausted);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('bulk fill counts the real cost of each write and stops before the budget runs out', async () => {
  const s = await seeded();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  try {
    const budget = makeBudget();
    // The Supabase store's worst case: edition + acts, alias + venues, a save that rewrites the acts, the record.
    const store = costed(s, { getEdition: 2, listVenuesByAlias: 2, upsertEdition: 5, recordEditionChange: 1 });
    budget.used = 10; // the request's own calls before the fill (sign-in, settings)
    const r = await runWithBudget(budget, () => applyVenueFill(store as any, { editionIds: ['a', 'b', 'c', 'd', 'e'] }));
    assert.equal(r.filled.length, 2);
    assert.ok(budget.used <= budget.limit - budget.reserve, `used ${budget.used}`);
    const changes = await s.listEditionChanges('a');
    assert.ok(changes.some((c) => c.actor === VENUE_FILL_ACTOR));
  } finally {
    globalThis.fetch = realFetch;
  }
});

const D = { city: 'Denver', region: 'CO', country: 'United States' };
const B = { city: 'Boulder', region: 'CO', country: 'United States' };
const at = (id: string, city?: string, region?: string) => ({ id, city, region, country: undefined });

test('leadingPlace needs a clear majority of at least two editions', () => {
  const won = leadingPlace([D, B], [at('1', 'Denver', 'CO'), at('2', 'Denver', 'CO'), at('3', 'Denver'), at('4', 'Boulder', 'CO'), at('5')]);
  assert.equal(won?.location.city, 'Denver');
  assert.equal(won?.count, 3);
  assert.equal(won?.total, 4); // the edition with no city counts for nothing
  assert.deepEqual(won?.editionIds, ['1', '2', '3']);
  assert.equal(leadingPlace([D, B], [at('1', 'Denver'), at('2', 'Denver'), at('3', 'Boulder'), at('4', 'Boulder')]), null);
  assert.equal(leadingPlace([D], [at('1', 'Denver')]), null);
  assert.equal(leadingPlace([D, B], [at('1', 'Austin', 'TX')]), null);
});

async function mileHall() {
  const s = await fresh();
  await s.upsertVenue({ name: 'Mile Hall', ...D });
  await s.upsertVenue({ name: 'Mile Hall', ...B });
  await put(s, ed('p1', { venue: 'Mile Hall', city: 'Denver' }));
  await put(s, ed('p2', { venue: 'Mile Hall', city: 'Denver', region: 'CO' }));
  await put(s, ed('p3', { venue: 'Mile Hall', city: 'Denver', region: 'CO', country: 'United States' }));
  await put(s, ed('p4', { venue: 'Mile Hall', city: 'Boulder', region: 'CO' }));
  await put(s, ed('q1', { venue: 'Mile Hall' })); // all place fields empty
  await put(s, ed('q2', { venue: 'Mile Hall', country: 'United States' })); // country set: not inferred
  return s;
}

test('inferVenuePlaces writes the leading place into empty fields as a verified location, labelled with the count', async () => {
  const s = await mileHall();
  const r = await inferVenuePlaces(s, { budgetLeft: () => 1000 });
  assert.deepEqual(r.inferred.map((x) => x.editionId).sort(), ['q1', 'q2']);
  assert.deepEqual(r.inferred.find((x) => x.editionId === 'q1')?.fields, ['city', 'region', 'country']);
  assert.deepEqual(r.inferred.find((x) => x.editionId === 'q2')?.fields, ['city', 'region']);
  const q1 = await s.getEdition('q1');
  assert.equal(q1?.city, 'Denver');
  assert.equal(q1?.region, 'CO');
  assert.equal(q1?.country, 'United States');
  const q2 = await s.getEdition('q2');
  assert.equal(q2?.city, 'Denver');
  assert.equal(q2?.region, 'CO');
  assert.equal(q2?.country, 'United States', 'a country already set is not changed');
  assert.equal((await s.listEditionInferences('q1')).length, 0, 'no edition inference is stored');
  const change = (await s.listEditionChanges('q1')).find((c) => c.actor === VENUE_INFER_ACTOR);
  assert.ok(change, 'a change row with the venue-infer actor exists');
  assert.match(change?.reason ?? '', /Venue fill: most shared editions at Mile Hall are in Denver, CO, United States \(3 of 4\)/);
});

test('inferVenuePlaces never overwrites a non-empty field and skips an edition whose own city is elsewhere', async () => {
  const s = await fresh();
  await s.upsertVenue({ name: 'Mile Hall', ...D });
  await s.upsertVenue({ name: 'Mile Hall', ...B });
  await put(s, ed('p1', { venue: 'Mile Hall', city: 'Denver', region: 'CO', country: 'United States' }));
  await put(s, ed('p2', { venue: 'Mile Hall', city: 'Denver', region: 'CO', country: 'United States' }));
  await put(s, ed('q1', { venue: 'Mile Hall', city: 'Boulder' })); // Denver leads 2 to 1 among the editions with a city
  await put(s, ed('q2', { venue: 'Mile Hall', region: 'CO' }));
  const r = await inferVenuePlaces(s, { budgetLeft: () => 1000 });
  assert.deepEqual(r.inferred.map((x) => x.editionId), ['q2']);
  assert.deepEqual(r.inferred[0].fields, ['city', 'country']);
  const q1 = await s.getEdition('q1');
  assert.equal(q1?.city, 'Boulder');
  assert.equal(q1?.region, undefined);
  assert.equal(q1?.country, undefined);
  const q2 = await s.getEdition('q2');
  assert.equal(q2?.region, 'CO');
  assert.equal(q2?.city, 'Denver');
  assert.equal(q2?.country, 'United States');
});

test('running the inference twice writes nothing the second time', async () => {
  const s = await mileHall();
  await inferVenuePlaces(s, { budgetLeft: () => 1000 });
  const before = (await s.listEditionChanges('q1')).length;
  const again = await inferVenuePlaces(s, { budgetLeft: () => 1000 });
  assert.deepEqual(again.inferred, []);
  assert.equal((await s.listEditionChanges('q1')).length, before);
  assert.equal((await s.listEditionInferences('q1')).length, 0);
});

test('planVenueFill uses batched listVenuesByAliases instead of per-venue listVenuesByAlias', async () => {
  const s = await fresh();
  await s.upsertVenue({ name: 'Shrine Expo Hall', city: 'Los Angeles', region: 'CA', country: 'United States' });
  await s.upsertVenue({ name: 'The Fonda Theatre', city: 'Los Angeles', region: 'CA', country: 'United States' });
  await s.upsertEdition({ id: 'v-ed-1', key: 'show-1/2026-01-01', name: 'Show 1', year: 2026, startDate: '2026-01-01', venue: 'Shrine Expo Hall', status: 'verified', performances: [], updatedAt: '2026-12-01T00:00:00Z' });
  await s.upsertEdition({ id: 'v-ed-2', key: 'show-2/2026-01-02', name: 'Show 2', year: 2026, startDate: '2026-01-02', venue: 'The Fonda Theatre', status: 'verified', performances: [], updatedAt: '2026-12-01T00:00:00Z' });

  let singleCalls = 0;
  let batchCalls = 0;
  const origSingle = s.listVenuesByAlias.bind(s);
  const origBatch = s.listVenuesByAliases.bind(s);
  s.listVenuesByAlias = async (k: string) => {
    singleCalls++;
    return origSingle(k);
  };
  s.listVenuesByAliases = async (keys: string[]) => {
    batchCalls++;
    return origBatch(keys);
  };

  const plan = await planVenueFill(s, { budgetLeft: () => 100 });
  assert.equal(batchCalls, 1);
  assert.equal(singleCalls, 0);
  assert.equal(plan.fills.length, 2);
});
