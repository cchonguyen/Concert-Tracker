import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrandError, type BrandRow } from '../src/server/brands/plan.ts';
import { brandActions, brandErrorStatus } from '../src/server/brands/routes.ts';
import { createMemoryBrandStore } from '../src/server/brands/store.ts';

const ORG = '11111111-2222-4333-8444-555555555555';
const brands: BrandRow[] = [
  { id: 'b-ins', name: 'Insomniac', aliases: [], organizationIds: [] },
  { id: 'b-edc', name: 'EDC', aliases: [], organizationIds: [] },
];

function actions() {
  let n = 0;
  const store = createMemoryBrandStore(brands, [{ slug: 'edc-las-vegas', brandId: 'b-edc' }]);
  return { store, a: brandActions(store, () => `h-${++n}`) };
}

test('list returns every brand', async () => {
  const { a } = actions();
  assert.deepEqual((await a.list()).map((b) => b.id).sort(), ['b-edc', 'b-ins']);
});

test('rename, organization and undo work through the actions', async () => {
  const { store, a } = actions();
  await a.rename('b-edc', 'Electric Daisy Carnival');
  assert.equal(store.brands.get('b-edc')?.name, 'Electric Daisy Carnival');
  await a.setOrganizations('b-edc', [ORG]);
  assert.deepEqual(store.brands.get('b-edc')?.organizationIds, [ORG]);
  await a.undo('h-2');
  assert.deepEqual(store.brands.get('b-edc')?.organizationIds, []);
});

test('organizers take a list, an empty list clears them, and anything else is refused', async () => {
  const { store, a } = actions();
  await a.setOrganizations('b-edc', [ORG]);
  await a.setOrganizations('b-edc', []);
  assert.deepEqual(store.brands.get('b-edc')?.organizationIds, []);
  await assert.rejects(() => a.setOrganizations('b-edc', ORG), BrandError);
  await assert.rejects(() => a.setOrganizations('b-edc', ['Goldenvoice']), BrandError);
});

test('merge moves series and the source is removed', async () => {
  const { store, a } = actions();
  await a.merge('b-edc', 'b-ins');
  assert.equal(store.brands.has('b-edc'), false);
  assert.equal(store.series.get('edc-las-vegas')?.brandId, 'b-ins');
});

test('missing ids are refused before any write', async () => {
  const { store, a } = actions();
  await assert.rejects(() => a.rename('', 'X'), BrandError);
  await assert.rejects(() => a.merge(undefined, 'b-ins'), BrandError);
  assert.equal(store.history.size, 0);
});

test('errors map to HTTP statuses; unknown errors are 500', () => {
  assert.deepEqual(brandErrorStatus(new BrandError('Taken.', 409)), { status: 409, error: 'Taken.' });
  assert.deepEqual(brandErrorStatus(new Error('boom')), { status: 500, error: 'boom' });
});

test('list returns each brand with its series, editions and counts', async () => {
  const store = createMemoryBrandStore(
    [{ id: 'b-edc', name: 'EDC', aliases: [], organizationIds: [] }],
    [{ slug: 'edc-las-vegas', brandId: 'b-edc', name: 'EDC Las Vegas' }],
    [
      { id: 'e1', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas 2024', year: 2024, startDate: '2024-05-17', status: 'verified' },
      { id: 'e2', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas 2025', year: 2025, startDate: '2025-05-16', status: 'verified' },
    ],
  );
  const rows = await brandActions(store).list();
  assert.deepEqual(
    rows.map((r) => [r.id, r.seriesCount, r.editionCount]),
    [['b-edc', 1, 2]],
  );
  assert.deepEqual(rows[0].series.map((s) => [s.slug, s.name, s.editions.map((e) => e.id)]), [['edc-las-vegas', 'EDC Las Vegas', ['e2', 'e1']]]);
});
