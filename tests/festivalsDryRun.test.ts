import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EditionHeader } from '../src/server/lineup/types.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { createMemoryBrandStore, type BrandStore } from '../src/server/brands/store.ts';
import { dryRunFestivals } from '../src/server/festivals/dryRun.ts';

const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer';

function csv(...lines: string[]): string {
  return [HEADER, ...lines].join('\n');
}

function edition(over: Partial<EditionHeader> & { id: string; name: string; seriesSlug: string }): EditionHeader {
  return {
    key: `${over.seriesSlug}/${over.year ?? 2027}`,
    year: 2027,
    status: 'verified',
    seriesKind: 'festival',
    seriesName: over.seriesName,
    ...over,
  } as EditionHeader;
}

type Data = {
  editions: EditionHeader[];
  series: { slug: string; name: string; kind: 'festival' | 'tour'; aliases: string[]; city?: string; region?: string; country?: string; editionCount: number }[];
  entities: { id: string; kind: string; name: string; nameNormalized: string; attrs: Record<string, unknown> }[];
  entityAliases: { entityId: string; kind: string; aliasNormalized: string }[];
  artists: { key: string; name: string }[];
  aliases: Record<string, string>;
};

function baseData(): Data {
  return {
    editions: [
      edition({
        id: 'alpha-2027',
        name: 'Alpha Fest 2027',
        seriesSlug: 'alpha-fest',
        seriesName: 'Alpha Fest',
        startDate: '2027-04-10',
        endDate: '2027-04-12',
        venue: 'Old Park',
        city: 'Los Angeles',
      }),
      edition({
        id: 'delta-2027',
        name: 'Delta Fest 2027',
        seriesSlug: 'delta-fest',
        seriesName: 'Delta Fest',
        startDate: '2027-06-01',
        venue: 'Delta Venue',
        city: 'Los Angeles',
      }),
    ],
    series: [
      { slug: 'alpha-fest', name: 'Alpha Fest', kind: 'festival', aliases: [], city: 'Los Angeles', editionCount: 1 },
      { slug: 'delta-fest', name: 'Delta Fest', kind: 'festival', aliases: [], city: 'Los Angeles', editionCount: 1 },
      { slug: 'sunset-fest', name: 'Sunset Fest', kind: 'festival', aliases: [], city: 'Los Angeles', editionCount: 0 },
      { slug: 'gamma-a', name: 'Gamma Fest', kind: 'festival', aliases: [], city: 'Los Angeles', editionCount: 0 },
      { slug: 'gamma-b', name: 'Gamma Fest', kind: 'festival', aliases: [], city: 'Los Angeles', editionCount: 0 },
    ],
    entities: [{ id: 'org-1', kind: 'organization', name: 'Goldenvoice', nameNormalized: 'goldenvoice', attrs: {} }],
    entityAliases: [{ entityId: 'org-1', kind: 'organization', aliasNormalized: 'gv' }],
    artists: [{ key: 'artist-one', name: 'Artist One' }],
    aliases: {},
  };
}

// A lineup store with reads only. Any other call throws, so an unexpected write fails the test.
function fakeStore(data: Data): LineupStore {
  const byId = new Map(data.editions.map((e) => [e.id, { ...e, performances: [] }] as const));
  const reads: Record<string, unknown> = {
    listEditionHeaders: async () => data.editions,
    getEdition: async (id: string) => byId.get(id) ?? null,
    getEditions: async (ids: string[]) => ids.map((id) => byId.get(id)).filter(Boolean),
    listEditionArtistRefs: async () => [],
    findEditionByExternalId: async () => null,
    findVenueByAlias: async () => null,
    findVenuesByAliases: async () => new Map(),
    listSeries: async () => data.series,
    listFestivalSeries: async () => data.series.filter((s: { kind?: string }) => s.kind !== 'tour'),
    listEntities: async () => data.entities,
    listEntityAliases: async () => data.entityAliases,
    listArtists: async () => data.artists,
    getAliases: async () => data.aliases,
  };
  return new Proxy(reads, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return () => {
        throw new Error(`dry run called store.${String(prop)}`);
      };
    },
  }) as unknown as LineupStore;
}

const ALPHA_BETA = csv(
  'Alpha Fest,,Artist One,2027-04-10,2027-04-12,New Park,Los Angeles,CA,US,,',
  'Beta Fest,,,2027-05-01,2027-05-02,Beta Grounds,Austin,TX,US,,',
);

test('one existing series and one new series run in one file', async () => {
  const data = baseData();
  const brands: BrandStore = createMemoryBrandStore();
  const result = await dryRunFestivals(fakeStore(data), brands, ALPHA_BETA);
  assert.equal(result.groups.length, 2);
  const [alpha, beta] = result.groups;
  assert.equal(alpha.series?.kind, 'existing');
  assert.equal(alpha.targetSeriesSlug, 'alpha-fest');
  assert.equal(alpha.rows[0].outcome, 'enrich_existing_edition');
  assert.equal(beta.series?.kind, 'new');
  assert.equal(beta.targetSeriesSlug, null);
  assert.equal(beta.newSeriesSlug, 'beta-fest');
  assert.equal(beta.rows[0].outcome, 'create_edition_and_link');
  assert.equal(result.totals.groups, 2);
  assert.equal(result.totals.skippedGroups, 0);
  assert.deepEqual(result.invalid, []);
});

test('same festival name in two cities makes two groups', async () => {
  const data = baseData();
  const text = csv(
    'Sunset Fest,,Artist One,2027-09-01,,Dunes,Los Angeles,CA,US,,',
    'Sunset Fest,,Artist One,2027-09-01,,Peaks,Denver,CO,US,,',
  );
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  assert.equal(result.groups.length, 2);
  const [la, denver] = result.groups;
  assert.equal(la.series?.kind, 'existing');
  assert.equal(la.targetSeriesSlug, 'sunset-fest');
  // Denver is a new series. Its slug is not used as a target, so the Los Angeles edition is never "own".
  assert.equal(denver.series?.kind, 'new');
  assert.equal(denver.targetSeriesSlug, null);
  assert.equal(denver.newSeriesSlug, 'sunset-fest');
});

test('an edition with a different venue is a conflict; archive kept', async () => {
  const data = baseData();
  const text = csv('Alpha Fest,,Artist One,2027-04-10,2027-04-12,New Park,Los Angeles,CA,US,,');
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  const group = result.groups[0];
  assert.equal(group.rows[0].outcome, 'enrich_existing_edition');
  assert.deepEqual(group.conflicts, [
    { line: 2, editionId: 'alpha-2027', field: 'venue', archiveValue: 'Old Park', fileValue: 'New Park' },
  ]);
  assert.equal(result.totals.conflicts, 1);
});

test('a Weekend 2 row is compared with that weekend, not the edition start', async () => {
  const data = baseData();
  data.editions.push(
    edition({
      id: 'gamma-2027',
      name: 'Gamma Fest 2027',
      seriesSlug: 'alpha-fest',
      startDate: '2027-04-17',
      endDate: '2027-04-26',
      venue: 'Old Park',
      weekends: [
        { weekend: 1, startDate: '2027-04-17', endDate: '2027-04-19' },
        { weekend: 2, startDate: '2027-04-24', endDate: '2027-04-26' },
      ],
    }),
  );
  const text = csv('Alpha Fest,Weekend 2,Artist One,2027-04-24,2027-04-26,Old Park,Los Angeles,CA,US,,');
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  assert.equal(result.groups[0].rows[0].outcome, 'enrich_existing_edition');
  assert.deepEqual(result.groups[0].conflicts.filter((c) => 'editionId' in c && c.editionId === 'gamma-2027'), []);
});

test('a blank archive end date is a fill, not a conflict', async () => {
  const data = baseData();
  const text = csv('Delta Fest,,Artist One,2027-06-01,2027-06-03,Delta Venue,Los Angeles,CA,US,,');
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  const group = result.groups[0];
  assert.equal(group.rows[0].outcome, 'enrich_existing_edition');
  assert.deepEqual(group.conflicts, []);
  assert.ok(group.rows[0].blankFieldsToFill?.includes('endDate'));
});

test('an ambiguous series is reported and its rows are not run', async () => {
  const data = baseData();
  const text = csv('Gamma Fest,,Artist One,2027-08-01,,Gamma Park,Los Angeles,CA,US,,');
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  const group = result.groups[0];
  assert.equal(group.series?.kind, 'ambiguous');
  assert.equal(group.skipped, true);
  assert.deepEqual(group.rows, []);
  assert.equal(result.totals.skippedGroups, 1);
  assert.equal(result.totals.rows, 0);
});

test('a row with no headliner is accepted', async () => {
  const data = baseData();
  const text = csv('Beta Fest,,,2027-05-01,2027-05-02,Beta Grounds,Austin,TX,US,,');
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  assert.deepEqual(result.invalid, []);
  assert.equal(result.groups[0].rows.length, 1);
  assert.notEqual(result.groups[0].rows[0].outcome, 'invalid_row');
});

test('a dry run writes nothing', async () => {
  const data = baseData();
  const before = JSON.stringify(data);
  const brands = createMemoryBrandStore([{ id: 'b-1', name: 'Insomniac', aliases: [], organizationIds: [] }]);
  const brandsBefore = JSON.stringify([...brands.brands.values()]);
  const text = csv(
    ALPHA_BETA.split('\n').slice(1).join('\n'),
    'Gamma Fest,,Artist One,2027-08-01,,Gamma Park,Los Angeles,CA,US,Insomniac,Goldenvoice',
  );
  await dryRunFestivals(fakeStore(data), brands, text);
  assert.equal(JSON.stringify(data), before);
  assert.equal(JSON.stringify([...brands.brands.values()]), brandsBefore);
  assert.equal(brands.history.size, 0);
});

test('a file of many festivals reads venues, editions and act counts once, not once per festival', async () => {
  const data = baseData();
  const calls: Record<string, number> = {};
  const base = fakeStore(data);
  const counted = new Proxy(base, {
    get(target, prop) {
      const v = Reflect.get(target, prop);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        calls[String(prop)] = (calls[String(prop)] ?? 0) + 1;
        return (v as (...a: unknown[]) => unknown)(...args);
      };
    },
  }) as LineupStore;
  const lines = Array.from({ length: 20 }, (_, i) => `Fest ${i},,Artist One,2027-04-10,,Old Park,Los Angeles,CA,US,,`);
  const result = await dryRunFestivals(counted, createMemoryBrandStore(), csv(...lines, 'Alpha Fest,,Artist One,2027-04-10,,Old Park,Los Angeles,CA,US,,'));
  assert.equal(result.groups.length, 21);
  assert.ok((calls.findVenuesByAliases ?? 0) <= 1, `findVenuesByAliases ${calls.findVenuesByAliases}`);
  assert.ok((calls.getEditions ?? 0) <= 1, `getEditions ${calls.getEditions}`);
  assert.ok((calls.listEditionArtistRefs ?? 0) <= 1, `listEditionArtistRefs ${calls.listEditionArtistRefs}`);
  const total = Object.values(calls).reduce((a, b) => a + b, 0);
  assert.ok(total < 20, `store calls ${total}: ${JSON.stringify(calls)}`);
});

// Charlie's festivals check stopped with "Worker exceeded CPU time": every typed name was scored against every
// catalog artist, rebuilding each name's trigrams each time. The indexed search must give the same answer.
test('similarNames gives the same answer as scoring every name', async () => {
  const { similarNames, trigramSimilarity, SIMILAR_NAME_THRESHOLD } = await import('../src/server/tours/names.ts');
  const words = ['sun', 'moon', 'star', 'deep', 'blue', 'red', 'night', 'house', 'bass', 'wave', 'dj', 'mc'];
  const items = Array.from({ length: 400 }, (_, i) => ({
    name: `${words[i % words.length]} ${words[(i * 5) % words.length]}${i % 7 === 0 ? '' : ` ${i % 13}`}`,
  }));
  for (const typed of ['sun moon', 'Deep Blue 3', 'night house', 'dj', 'wave bass 12', 'zzz', '']) {
    const brute = items
      .map((item) => ({ item, score: trigramSimilarity(typed, item.name) }))
      .filter((s) => s.score >= SIMILAR_NAME_THRESHOLD)
      .sort((x, y) => y.score - x.score)
      .slice(0, 3);
    assert.deepEqual(similarNames(typed, items, SIMILAR_NAME_THRESHOLD, 3), brute, typed);
  }
});

test('a large file with lineups is checked quickly against a large catalog', async () => {
  const data = baseData();
  data.artists = Array.from({ length: 2500 }, (_, i) => ({ key: `artist-${i}`, name: `Name ${i} Act ${i % 37}` }));
  const lines: string[] = [];
  for (let i = 0; i < 60; i++) {
    const acts = Array.from({ length: 10 }, (_, k) => `Act ${i * 10 + k} Name`).join('; ');
    lines.push(`Fest ${i},,Headliner ${i},2027-0${1 + (i % 9)}-10,2027-0${1 + (i % 9)}-12,Park ${i},Los Angeles,CA,US,,,"${acts}"`);
  }
  const text = [`${HEADER},lineup`, ...lines].join('\n');
  const started = performance.now();
  const result = await dryRunFestivals(fakeStore(data), createMemoryBrandStore(), text);
  const ms = performance.now() - started;
  assert.equal(result.groups.length, 60);
  // Before the fix this took about 3 seconds; it now takes about a tenth of a second.
  assert.ok(ms < 1500, `took ${Math.round(ms)} ms`);
});

// A save names its rows; festivals with none of them are not compared (free-plan CPU, 2026-12-09).
test('a dry run for named lines compares only the festivals holding them', async () => {
  const result = await dryRunFestivals(fakeStore(baseData()), createMemoryBrandStore(), ALPHA_BETA, { onlyLines: new Set([3]) });
  assert.deepEqual(result.groups.map((g) => g.festivalName), ['Beta Fest']);
});
