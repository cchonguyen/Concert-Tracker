import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BrandError,
  brandCounts,
  cleanAliases,
  normalizeBrandName,
  planMerge,
  planOrganization,
  planRename,
  planUndo,
  type BrandRow,
} from '../src/server/brands/plan.ts';

const AT = '2026-11-17T21:00:00.000Z';
const insomniac: BrandRow = { id: 'b-ins', name: 'Insomniac', aliases: [], organizationIds: ['org-1'] };
const edc: BrandRow = { id: 'b-edc', name: 'EDC', aliases: ['Electric Daisy'], organizationIds: [] };
const goldenvoice: BrandRow = { id: 'b-gv', name: 'Goldenvoice', aliases: [], organizationIds: ['org-2'] };

test('normalizeBrandName trims, collapses spaces and rejects blanks', () => {
  assert.equal(normalizeBrandName('  Electric   Daisy  '), 'Electric Daisy');
  assert.throws(() => normalizeBrandName('   '), BrandError);
  assert.throws(() => normalizeBrandName(42), BrandError);
  assert.throws(() => normalizeBrandName('x'.repeat(81)), BrandError);
});

test('cleanAliases drops duplicates, blanks and the brand name itself', () => {
  assert.deepEqual(cleanAliases('EDC', ['edc', ' Electric Daisy ', '', 'Electric Daisy', 'EDC Festival']), [
    'Electric Daisy',
    'EDC Festival',
  ]);
});

test('rename keeps the old name searchable as an alias', () => {
  const change = planRename(edc, 'Electric Daisy Carnival', [insomniac, goldenvoice], AT);
  assert.equal(change.after.name, 'Electric Daisy Carnival');
  assert.deepEqual(change.after.aliases, ['Electric Daisy', 'EDC']);
  assert.equal(change.operation, 'rename');
  assert.deepEqual(change.seriesMoved, []);
});

test('rename to a name another brand uses is refused and points to merge', () => {
  assert.throws(
    () => planRename(edc, 'insomniac', [insomniac, edc], AT),
    (err: unknown) => err instanceof BrandError && err.status === 409 && /Merge/.test(err.message),
  );
});

test('rename to the same name only changes case and keeps the record', () => {
  const change = planRename(insomniac, 'INSOMNIAC', [insomniac], AT);
  assert.equal(change.after.name, 'INSOMNIAC');
  assert.deepEqual(change.after.aliases, []);
});

test('organization change sets the whole list, in order, and can clear it', () => {
  assert.deepEqual(planOrganization(edc, ['org-9'], AT).after.organizationIds, ['org-9']);
  assert.deepEqual(planOrganization(edc, ['org-9', 'org-2', 'org-9'], AT).after.organizationIds, ['org-9', 'org-2']);
  const withOne: BrandRow = { ...insomniac, organizationIds: ['org-1'] };
  assert.deepEqual(planOrganization(withOne, [], AT).after.organizationIds, []);
  assert.deepEqual(planOrganization(withOne, ['org-1', 'org-2'], AT).before.organizationIds, ['org-1']);
  assert.throws(() => planOrganization(withOne, ['org-1'], AT), BrandError);
});

test('undo reads a change written before several organizers (one organizationId)', () => {
  const brand: BrandRow = { ...insomniac, organizationIds: ['org-2'] };
  const change = {
    operation: 'organization' as const,
    brandId: brand.id,
    before: { name: brand.name, aliases: [...brand.aliases], organizationId: null },
    after: { name: brand.name, aliases: [...brand.aliases], organizationId: 'org-2' },
    seriesMoved: [],
    at: AT,
  };
  const undo = planUndo(change, brand, [], false);
  assert.deepEqual(undo.restoreTarget.organizationIds, []);
});

test('merge moves the source series, unions aliases and keeps the target organization', () => {
  const series = [
    { slug: 'edc-las-vegas', brandId: 'b-edc' },
    { slug: 'edc-orlando', brandId: 'b-edc' },
    { slug: 'coachella', brandId: 'b-gv' },
  ];
  const change = planMerge(edc, insomniac, series, AT);
  assert.equal(change.brandId, 'b-ins');
  assert.equal(change.mergedFromId, 'b-edc');
  assert.deepEqual(change.after.aliases, ['EDC', 'Electric Daisy']);
  assert.deepEqual(change.after.organizationIds, ['org-1']);
  assert.deepEqual(change.seriesMoved.map((s) => s.slug), ['edc-las-vegas', 'edc-orlando']);
  assert.equal(change.removedBrand?.id, 'b-edc');
});

test('merge takes the source organization only when the target has none', () => {
  const change = planMerge(insomniac, edc, [], AT);
  assert.deepEqual(change.after.organizationIds, ['org-1']);
});

test('merge of a brand into itself is refused', () => {
  assert.throws(() => planMerge(edc, edc, [], AT), BrandError);
});

test('undo of a merge restores the source and relinks only series still on the target', () => {
  const change = planMerge(edc, insomniac, [
    { slug: 'edc-las-vegas', brandId: 'b-edc' },
    { slug: 'edc-orlando', brandId: 'b-edc' },
  ], AT);
  // After the merge, the target row matches the change's result.
  const current: BrandRow = { ...insomniac, name: change.after.name, aliases: change.after.aliases, organizationIds: change.after.organizationIds ?? [] };
  const undo = planUndo(change, current, [
    { slug: 'edc-las-vegas', brandId: 'b-ins' },
    { slug: 'edc-orlando', brandId: 'b-gv' }, // moved again since the merge: left alone
  ], false);
  assert.equal(undo.restoreTarget.name, 'Insomniac');
  assert.equal(undo.restoreBrand?.id, 'b-edc');
  assert.deepEqual(undo.relinkSeries, [{ slug: 'edc-las-vegas', brandId: 'b-edc' }]);
  assert.deepEqual(undo.skippedSeries, ['edc-orlando']);
});

test('undo is refused when the target changed after the change', () => {
  const change = planRename(edc, 'Electric Daisy Carnival', [], AT);
  const edited: BrandRow = { ...edc, name: 'Something else' };
  assert.throws(() => planUndo(change, edited, [], false), (err: unknown) => err instanceof BrandError && err.status === 409);
});

test('undo is refused once already undone, and when the brand is gone', () => {
  const change = planRename(edc, 'Electric Daisy Carnival', [], AT);
  const current: BrandRow = { ...edc, name: change.after.name, aliases: change.after.aliases };
  assert.throws(() => planUndo(change, current, [], true), BrandError);
  assert.throws(() => planUndo(change, null, [], false), BrandError);
});

test('undo of a rename restores the name and aliases', () => {
  const change = planRename(edc, 'Electric Daisy Carnival', [], AT);
  const current: BrandRow = { ...edc, name: change.after.name, aliases: change.after.aliases };
  const undo = planUndo(change, current, [], false);
  assert.equal(undo.restoreTarget.name, 'EDC');
  assert.deepEqual(undo.restoreTarget.aliases, ['Electric Daisy']);
  assert.equal(undo.restoreBrand, null);
});

test('brandCounts counts each brand\'s series, and its editions through those series', () => {
  const brands = [
    { id: 'b-ins', name: 'Insomniac', aliases: [], organizationIds: [] },
    { id: 'b-edc', name: 'EDC', aliases: [], organizationIds: [] },
  ];
  const series = [
    { slug: 'edc-las-vegas', brandId: 'b-edc' },
    { slug: 'edc-orlando', brandId: 'b-edc' },
    { slug: 'escape', brandId: 'b-ins' },
    { slug: 'loose', brandId: null },
  ];
  const editions = ['edc-las-vegas', 'edc-las-vegas', 'edc-las-vegas', 'edc-orlando', 'escape', 'loose'].map((seriesSlug, i) => ({
    id: `e${i}`,
    seriesSlug,
    name: `${seriesSlug} ${i}`,
  }));
  const rows = brandCounts(brands, series, editions);
  assert.deepEqual(
    rows.map((r) => [r.id, r.seriesCount, r.editionCount]),
    [
      ['b-ins', 1, 1],
      ['b-edc', 2, 4],
    ],
  );
});

test('brandCounts lists each brand\'s series by name with editions newest first', () => {
  const brands = [{ id: 'b-edc', name: 'EDC', aliases: [], organizationIds: [] }];
  const series = [
    { slug: 'edc-orlando', brandId: 'b-edc', name: 'EDC Orlando' },
    { slug: 'edc-las-vegas', brandId: 'b-edc', name: 'EDC Las Vegas' },
    { slug: 'zz-edc-mexico', brandId: 'b-edc' },
  ];
  const editions = [
    { id: 'lv23', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas 2023', year: 2023, startDate: '2023-05-19' },
    { id: 'lv25', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas 2025', year: 2025, startDate: '2025-05-16' },
    { id: 'lv24', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas 2024', year: 2024 },
    { id: 'lvx', seriesSlug: 'edc-las-vegas', name: 'EDC Las Vegas (undated)' },
    { id: 'or', seriesSlug: 'edc-orlando', name: 'EDC Orlando 2024', startDate: '2024-11-08', status: 'verified' },
  ];
  const [row] = brandCounts(brands, series, editions);
  assert.deepEqual(
    row.series.map((s) => [s.slug, s.name, s.editions.map((e) => e.id)]),
    [
      ['edc-las-vegas', 'EDC Las Vegas', ['lv25', 'lv24', 'lv23', 'lvx']],
      ['edc-orlando', 'EDC Orlando', ['or']],
      ['zz-edc-mexico', 'zz-edc-mexico', []],
    ],
  );
  assert.equal(row.editionCount, 5);
  assert.deepEqual(row.series[1].editions[0], { id: 'or', name: 'EDC Orlando 2024', startDate: '2024-11-08', status: 'verified' });
});
