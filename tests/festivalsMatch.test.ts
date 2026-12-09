import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitOrganizers, type FestivalGroup } from '../src/server/festivals/group.ts';
import { planFestivalMatches, type FestivalCatalog } from '../src/server/festivals/match.ts';

function group(over: Partial<FestivalGroup> & { festivalName: string; city: string }): FestivalGroup {
  return {
    key: `${over.festivalName}|${over.city}`,
    region: '',
    country: '',
    brand: null,
    organizer: null,
    rows: [],
    warnings: [],
    ...over,
    organizers: over.organizers ?? splitOrganizers(over.organizer ?? null),
  };
}

const emptyCatalog: FestivalCatalog = { organizations: [], brands: [], series: [] };

test('brand matches by name_key and by alias', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    brands: [
      { id: 'b1', name: 'Insomniac', nameKey: 'insomniac', aliases: [], organizationIds: [] },
      { id: 'b2', name: 'Other Co', aliases: ['Kaleidoscope Presents'], organizationIds: [] },
    ],
  };
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Festival A', city: 'Anaheim', brand: 'Insomniac' }),
      group({ festivalName: 'Festival B', city: 'Anaheim', brand: 'kaleidoscope presents' }),
    ],
    catalog,
  );
  assert.deepEqual(plan.groups[0].brand, { kind: 'existing', id: 'b1' });
  assert.deepEqual(plan.groups[1].brand, { kind: 'existing', id: 'b2' });
  assert.deepEqual(plan.newBrands, []);
});

test('organizer matches by alias', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    organizations: [{ id: 'o1', name: 'Live Nation Entertainment', aliases: ['LNE'] }],
  };
  const plan = planFestivalMatches(
    [group({ festivalName: 'Fest', city: 'Austin', organizer: 'lne' })],
    catalog,
  );
  assert.deepEqual(plan.groups[0].organizers, [{ kind: 'existing', id: 'o1' }]);
  assert.deepEqual(plan.newOrganizations, []);
});

test('new brand and organizer are deduplicated across groups', () => {
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Fest One', city: 'Austin', brand: 'Neon Rally', organizer: 'Rally Inc' }),
      group({ festivalName: 'Fest Two', city: 'Dallas', brand: 'neon  rally', organizer: 'rally inc' }),
    ],
    emptyCatalog,
  );
  assert.deepEqual(plan.newBrands, [{ name: 'Neon Rally', organizers: [{ kind: 'new', name: 'Rally Inc' }] }]);
  assert.deepEqual(plan.newOrganizations, ['Rally Inc']);
  assert.deepEqual(plan.groups[1].brand, { kind: 'new', name: 'Neon Rally' });
  assert.deepEqual(plan.groups[1].organizers, [{ kind: 'new', name: 'Rally Inc' }]);
});

test('new brand organizer is null when the groups naming it disagree', () => {
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Fest One', city: 'Austin', brand: 'Neon Rally', organizer: 'Rally Inc' }),
      group({ festivalName: 'Fest Two', city: 'Dallas', brand: 'Neon Rally', organizer: 'Other Org' }),
    ],
    emptyCatalog,
  );
  assert.deepEqual(plan.newBrands, [{ name: 'Neon Rally', organizers: [] }]);
});

test('ambiguous brand is never picked', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    brands: [
      { id: 'b1', name: 'Sunset', aliases: [], organizationIds: [] },
      { id: 'b2', name: 'Sunset Records', aliases: ['Sunset'], organizationIds: [] },
    ],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Fest', city: 'Miami', brand: 'Sunset' })], catalog);
  assert.deepEqual(plan.groups[0].brand, { kind: 'ambiguous', ids: ['b1', 'b2'] });
  assert.deepEqual(plan.newBrands, []);
});

test('series match requires the same city', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'wonderland-sb', name: 'Beyond Wonderland', kind: 'festival', aliases: [], brandId: null, city: 'San Bernardino', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Beyond Wonderland', city: 'San Bernardino' }),
      group({ festivalName: 'Beyond Wonderland', city: 'Seattle' }),
    ],
    catalog,
  );
  assert.deepEqual(plan.groups[0].series, { kind: 'existing', slug: 'wonderland-sb' });
  assert.deepEqual(plan.groups[1].series, { kind: 'new', name: 'Beyond Wonderland' });
});

test('a series with no city or no kind matches when no same-city series fits, and gets the city filled', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'nocturnal', name: 'Nocturnal Wonderland', aliases: [], brandId: null, city: null, region: null, country: null },
    ],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Nocturnal Wonderland', city: 'San Bernardino' })], catalog);
  assert.deepEqual(plan.groups[0].series, { kind: 'existing', slug: 'nocturnal' });
  assert.ok(
    plan.groups[0].fills.some((f) => f.kind === 'series_field' && f.field === 'city' && f.value === 'San Bernardino'),
  );
});

test('a same-city series wins over a series with no city', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'bw-blank', name: 'Beyond Wonderland', kind: 'festival', aliases: [], brandId: null, city: null, region: null, country: null },
      { slug: 'bw-sb', name: 'Beyond Wonderland', kind: 'festival', aliases: [], brandId: null, city: 'San Bernardino', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Beyond Wonderland', city: 'San Bernardino' })], catalog);
  assert.deepEqual(plan.groups[0].series, { kind: 'existing', slug: 'bw-sb' });
});

test('tour series is never matched', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'duality', name: 'Duality Tour', kind: 'tour', aliases: [], brandId: null, city: 'Austin', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Duality Tour', city: 'Austin' })], catalog);
  assert.deepEqual(plan.groups[0].series, { kind: 'new', name: 'Duality Tour' });
  assert.deepEqual(plan.groups[0].fills, []);
  assert.deepEqual(plan.groups[0].conflicts, []);
});

test('ambiguous series is never picked', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'fest-a', name: 'Fest', kind: 'festival', aliases: [], brandId: null, city: 'Austin', region: null, country: null },
      { slug: 'fest-b', name: 'Fest', kind: 'festival', aliases: [], brandId: null, city: 'Austin', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Fest', city: 'Austin' })], catalog);
  assert.deepEqual(plan.groups[0].series, { kind: 'ambiguous', slugs: ['fest-a', 'fest-b'] });
  assert.deepEqual(plan.groups[0].fills, []);
});

test('series with empty brand gets a brand fill and empty region and country fills', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    brands: [{ id: 'b1', name: 'Neon Rally', aliases: [], organizationIds: ['o1'] }],
    organizations: [{ id: 'o1', name: 'Rally Inc', aliases: [] }],
    series: [
      { slug: 'neon', name: 'Neon Fest', kind: 'festival', aliases: [], brandId: null, city: 'Austin', region: '', country: null },
    ],
  };
  const plan = planFestivalMatches(
    [group({ festivalName: 'Neon Fest', city: 'Austin', region: 'TX', country: 'US', brand: 'Neon Rally', organizer: 'Rally Inc' })],
    catalog,
  );
  assert.deepEqual(plan.groups[0].fills, [
    { kind: 'series_brand', slug: 'neon', brand: { kind: 'existing', id: 'b1' } },
    { kind: 'series_field', slug: 'neon', field: 'region', value: 'TX' },
    { kind: 'series_field', slug: 'neon', field: 'country', value: 'US' },
  ]);
  assert.deepEqual(plan.groups[0].conflicts, []);
});

test('series alias is added when the file name is new to it, never removed', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    series: [
      { slug: 'neon', name: 'Neon Fest', kind: 'festival', aliases: ['NF'], brandId: 'b1', city: 'Austin', region: null, country: null },
    ],
  };
  // "Neon" matches through the series slug, and is not yet an alias of "Neon Fest".
  const plan = planFestivalMatches([group({ festivalName: 'Neon', city: 'Austin' })], catalog);
  assert.deepEqual(plan.groups[0].series, { kind: 'existing', slug: 'neon' });
  assert.deepEqual(plan.groups[0].fills, [
    { kind: 'series_aliases', slug: 'neon', aliases: ['Neon'] },
  ]);
});

test('series with a different brand gets a conflict, not a fill', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    brands: [
      { id: 'b1', name: 'Old Brand', aliases: [], organizationIds: [] },
      { id: 'b2', name: 'New Brand', aliases: [], organizationIds: [] },
    ],
    series: [
      { slug: 'neon', name: 'Neon Fest', kind: 'festival', aliases: [], brandId: 'b1', city: 'Austin', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches(
    [group({ festivalName: 'Neon Fest', city: 'Austin', brand: 'New Brand' })],
    catalog,
  );
  assert.deepEqual(plan.groups[0].conflicts, [
    { kind: 'series_brand', slug: 'neon', archiveBrandId: 'b1', fileBrand: { kind: 'existing', id: 'b2' } },
  ]);
  assert.deepEqual(plan.groups[0].fills, []);
});

test('brand with a different organizer gets a conflict, and an empty one gets a fill', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    organizations: [
      { id: 'o1', name: 'Org One', aliases: [] },
      { id: 'o2', name: 'Org Two', aliases: [] },
    ],
    brands: [
      { id: 'b1', name: 'Brand A', aliases: [], organizationIds: ['o1'] },
      { id: 'b2', name: 'Brand B', aliases: [], organizationIds: [] },
    ],
  };
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Fest A', city: 'Austin', brand: 'Brand A', organizer: 'Org Two' }),
      group({ festivalName: 'Fest B', city: 'Dallas', brand: 'Brand B', organizer: 'Org Two' }),
    ],
    catalog,
  );
  assert.deepEqual(plan.groups[0].conflicts, [
    {
      kind: 'brand_organizer',
      brandId: 'b1',
      archiveOrganizationIds: ['o1'],
      fileOrganizers: [{ kind: 'existing', id: 'o2' }],
    },
  ]);
  assert.deepEqual(plan.groups[1].fills, [
    { kind: 'brand_organizer', brandId: 'b2', organizers: [{ kind: 'existing', id: 'o2' }] },
  ]);
});

test('blank brand gives a null brand, and a conflicting brand gives no brand match', () => {
  const catalog: FestivalCatalog = {
    ...emptyCatalog,
    brands: [{ id: 'b1', name: 'Neon Rally', aliases: [], organizationIds: [] }],
    series: [
      { slug: 'neon', name: 'Neon Fest', kind: 'festival', aliases: [], brandId: 'b1', city: 'Austin', region: null, country: null },
    ],
  };
  const plan = planFestivalMatches(
    [
      group({ festivalName: 'Blank Fest', city: 'Austin', brand: null, organizer: null }),
      group({
        festivalName: 'Neon Fest',
        city: 'Austin',
        brand: null,
        warnings: [{ kind: 'brand_conflict', values: ['Neon Rally', 'Other'] }],
      }),
    ],
    catalog,
  );
  assert.equal(plan.groups[0].brand, null);
  assert.deepEqual(plan.groups[0].organizers, []);
  assert.equal(plan.groups[1].brand, null);
  assert.deepEqual(plan.groups[1].conflicts, []);
  assert.deepEqual(plan.groups[1].fills, []);
  assert.deepEqual(plan.newBrands, []);
});

// Several organizers per brand (docs/specs/multi-organizer-brands.md).
test('an organizer cell splits on &, /, x and +, never on "and"', () => {
  assert.deepEqual(splitOrganizers('Tomorrowland & Insomniac'), ['Tomorrowland', 'Insomniac']);
  assert.deepEqual(splitOrganizers('Goldenvoice/AEG'), ['Goldenvoice', 'AEG']);
  assert.deepEqual(splitOrganizers('Insomniac x Dirtybird + Factory 93'), ['Insomniac', 'Dirtybird', 'Factory 93']);
  assert.deepEqual(splitOrganizers('Above and Beyond Presents'), ['Above and Beyond Presents']);
  assert.deepEqual(splitOrganizers('Insomniac & insomniac'), ['Insomniac']);
  assert.deepEqual(splitOrganizers('Max Events'), ['Max Events']);
  assert.deepEqual(splitOrganizers(' & '), []);
  assert.deepEqual(splitOrganizers(null), []);
});

test('each organizer in a cell is matched on its own; a brand with none gets them all', () => {
  const catalog: FestivalCatalog = {
    organizations: [{ id: 'o-ins', name: 'Insomniac', aliases: [] }],
    brands: [{ id: 'b-core', name: 'CORE', aliases: [], organizationIds: [] }],
    series: [],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Core Fest', city: 'LA', brand: 'CORE', organizer: 'Tomorrowland & Insomniac' })], catalog);
  const organizers = [{ kind: 'new', name: 'Tomorrowland' }, { kind: 'existing', id: 'o-ins' }];
  assert.deepEqual(plan.groups[0].organizers, organizers);
  assert.deepEqual(plan.newOrganizations, ['Tomorrowland']);
  assert.deepEqual(plan.groups[0].fills, [{ kind: 'brand_organizer', brandId: 'b-core', organizers }]);
});

test('the same organizers in another order are no conflict; a different list is', () => {
  const catalog: FestivalCatalog = {
    organizations: [
      { id: 'o-tml', name: 'Tomorrowland', aliases: [] },
      { id: 'o-ins', name: 'Insomniac', aliases: [] },
    ],
    brands: [{ id: 'b-core', name: 'CORE', aliases: [], organizationIds: ['o-tml', 'o-ins'] }],
    series: [],
  };
  const same = planFestivalMatches([group({ festivalName: 'Core Fest', city: 'LA', brand: 'CORE', organizer: 'Insomniac / Tomorrowland' })], catalog);
  assert.deepEqual(same.groups[0].conflicts, []);
  assert.deepEqual(same.groups[0].fills, []);
  const fewer = planFestivalMatches([group({ festivalName: 'Core Fest', city: 'LA', brand: 'CORE', organizer: 'Insomniac' })], catalog);
  assert.deepEqual(fewer.groups[0].conflicts, [
    { kind: 'brand_organizer', brandId: 'b-core', archiveOrganizationIds: ['o-tml', 'o-ins'], fileOrganizers: [{ kind: 'existing', id: 'o-ins' }] },
  ]);
});

test('one ambiguous organizer leaves the brand alone rather than half a list', () => {
  const catalog: FestivalCatalog = {
    organizations: [
      { id: 'o1', name: 'Nova', aliases: [] },
      { id: 'o2', name: 'Nova', aliases: [] },
      { id: 'o-ins', name: 'Insomniac', aliases: [] },
    ],
    brands: [{ id: 'b-core', name: 'CORE', aliases: [], organizationIds: [] }],
    series: [],
  };
  const plan = planFestivalMatches([group({ festivalName: 'Core Fest', city: 'LA', brand: 'CORE', organizer: 'Nova & Insomniac' })], catalog);
  assert.equal(plan.groups[0].organizers.length, 2);
  assert.deepEqual(plan.groups[0].fills, []);
  assert.deepEqual(plan.groups[0].conflicts, []);
});
