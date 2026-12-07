import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CanonicalVenue, Edition, EditionHeader } from '../src/server/lineup/types.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { parseTourCsv } from '../src/server/tours/csv.ts';
import { artistKeyOf, artistMatchesOf, coreEventName, dryRunTourImport, venuesClose, type TourCatalog } from '../src/server/tours/dryRun.ts';
import { resolveSameEvent } from '../src/server/tours/commit.ts';
import { trigramSimilarity } from '../src/server/tours/names.ts';

const fixture = (name: string) => readFileSync(`tests/fixtures/tours/${name}`, 'utf8');

function header(over: Partial<EditionHeader> & { id: string; name: string }): EditionHeader {
  return {
    key: over.id,
    seriesSlug: undefined,
    year: 2024,
    status: 'verified',
    performances: [],
    ...over,
  } as EditionHeader;
}

// Counts the batched act reads, so a test can check the dry run reads once, not once per edition.
const calls: { refReads?: number } = {};

// An in-memory store: only the reads the dry run makes.
function fakeStore(editions: EditionHeader[], venues: CanonicalVenue[], aliases: Record<string, string>): LineupStore {
  const byId = new Map(editions.map((e) => [e.id, { ...e, performances: [] } as Edition] as const));
  const store = {
    listEditionHeaders: async () => editions,
    getEdition: async (id: string) => byId.get(id) ?? null,
    getEditions: async (ids: string[]) => ids.map((id) => byId.get(id)).filter(Boolean),
    listEditionArtistRefs: async (opts: { editionIds?: string[] } = {}) => {
      calls.refReads = (calls.refReads ?? 0) + 1;
      return [...byId.values()]
        .filter((e: any) => !opts.editionIds || opts.editionIds.includes(e.id))
        .flatMap((e: any) => (e.performances ?? []).map((p: any) => ({ editionId: e.id, artistKey: p.artistKey, name: p.name, status: p.status })));
    },
    findEditionByExternalId: async () => null,
    findVenueByAlias: async (n: string) => {
      const id = aliases[n];
      return id ? venues.find((v) => v.id === id) ?? null : null;
    },
    findVenuesByAliases: async (names: string[]) => {
      const out = new Map<string, CanonicalVenue>();
      for (const n of names) {
        const v = aliases[n] ? venues.find((x) => x.id === aliases[n]) : undefined;
        if (v) out.set(n, v);
      }
      return out;
    },
  };
  return store as unknown as LineupStore;
}

const VENUES: CanonicalVenue[] = [
  { id: 'v-shrine', name: 'Shrine Expo Hall', city: 'Los Angeles', region: 'CA', country: 'US', createdAt: '2024-01-01' },
];

const ZEDD_PARK = header({
  id: 'ed-park-2024',
  name: 'Zedd in the Park 2024',
  seriesSlug: 'zedd-in-the-park',
  seriesKind: 'festival',
  startDate: '2024-09-06',
  endDate: '2024-09-07',
  venue: 'Los Angeles State Historic Park',
  city: 'Los Angeles',
  country: 'US',
});

const MAX_SHRINE = header({
  id: 'ed-shrine-2026',
  name: 'Max Styler at Shrine Expo Hall',
  seriesSlug: 'max-styler-2025',
  seriesName: 'Max Styler',
  seriesKind: 'festival',
  startDate: '2026-10-03',
  venue: 'Shrine Expo Hall',
  venueId: 'v-shrine',
  subjectKey: 'max-styler',
  status: 'provisional',
});

const ARTISTS = [
  { key: 'max-styler', name: 'Max Styler' },
  { key: 'kx5', name: 'Kx5' },
  { key: 'zedd', name: 'Zedd' },
  { key: 'illenium', name: 'Illenium' },
];

function catalogFor(editions: EditionHeader[], extra?: { venues?: CanonicalVenue[]; aliases?: Record<string, string> }): TourCatalog {
  const venues = extra?.venues ?? VENUES;
  const aliases = extra?.aliases ?? { 'shrine expo hall': 'v-shrine' };
  return {
    store: fakeStore(editions, venues, aliases),
    editions,
    venues,
    artists: ARTISTS,
    artistAliases: new Map([['shrine', 'max-styler']]),
  };
}

test('trigram similarity: short names like Kx and Kx5 stay below the 0.60 check line', () => {
  assert.ok(trigramSimilarity('Kx', 'Kx5') < 0.6);
  assert.equal(trigramSimilarity('Max Styler', 'max styler'), 1);
  assert.ok(trigramSimilarity('Shrine Expo', 'Shrine Expo Hall') >= 0.6);
});

test('Zedd: both park rows link to one festival edition, the second collapses into the first', async () => {
  const parsed = parseTourCsv(fixture('zedd-telos-tour.csv'), 'Telos Tour');
  const result = await dryRunTourImport(parsed, { slug: 'zedd-telos', name: 'Telos Tour' }, catalogFor([ZEDD_PARK]));
  const park = result.rows.filter((r) => r.outcome === 'link_existing_festival' || r.outcome === 'collapse_festival_duplicate');
  assert.equal(park.length, 2);
  const first = park.find((r) => r.outcome === 'link_existing_festival');
  const second = park.find((r) => r.outcome === 'collapse_festival_duplicate');
  assert.ok(first && second);
  assert.equal(first.editionId, 'ed-park-2024');
  assert.equal(second.collapsedIntoLine, first.line);
});

test('Zedd: a festival name match alone never links, the date must fall inside the edition', async () => {
  const parsed = parseTourCsv(fixture('zedd-telos-tour.csv'), 'Telos Tour');
  const late = header({ ...ZEDD_PARK, id: 'ed-park-2019', startDate: '2019-09-06', endDate: '2019-09-07' });
  const result = await dryRunTourImport(parsed, { slug: 'zedd-telos', name: 'Telos Tour' }, catalogFor([late]));
  assert.ok(result.rows.some((r) => r.outcome === 'create_festival_placeholder'));
  assert.ok(!result.rows.some((r) => r.editionId === 'ed-park-2019'));
});

test('Illenium: 11 residency nights each create an edition, none links to anything', async () => {
  const parsed = parseTourCsv(fixture('illenium-odyssey-at-sphere.csv'), 'Odyssey at Sphere');
  const result = await dryRunTourImport(parsed, { slug: 'odyssey-at-sphere', name: 'Odyssey at Sphere' }, catalogFor([]));
  assert.equal(result.counts.create_edition_and_link, 11);
  assert.equal(result.rows.filter((r) => r.editionId).length, 0);
});

test('Max Styler: the 2026-10-03 Shrine night matches an edition in another series, so the owner gets the D4 choice', async () => {
  const parsed = parseTourCsv(fixture('max-styler-2026-world-tour.csv'), 'Max Styler 2026 World Tour');
  const result = await dryRunTourImport(
    parsed,
    { slug: 'max-styler-2026-world-tour', name: 'Max Styler 2026 World Tour' },
    catalogFor([MAX_SHRINE]),
  );
  const shrine = result.rows.find((r) => r.outcome === 'enrich_existing_edition' && r.editionId === 'ed-shrine-2026');
  assert.ok(shrine, 'shrine night is enriched');
  assert.deepEqual(shrine.seriesChoice, {
    currentSeriesSlug: 'max-styler-2025',
    currentSeriesName: 'Max Styler',
    targetSeriesSlug: 'max-styler-2026-world-tour',
    targetSeriesName: 'Max Styler 2026 World Tour',
  });
  assert.ok(shrine.blankFieldsToFill?.includes('city'));
});

test('Max Styler: a same-date same-venue night already in the owner series gets no series choice', async () => {
  const parsed = parseTourCsv(fixture('max-styler-2026-world-tour.csv'), 'Max Styler 2026 World Tour');
  const sameSeries = header({ ...MAX_SHRINE, seriesSlug: 'max-styler-2026-world-tour' });
  const result = await dryRunTourImport(
    parsed,
    { slug: 'max-styler-2026-world-tour', name: 'Max Styler 2026 World Tour' },
    catalogFor([sameSeries]),
  );
  const shrine = result.rows.find((r) => r.editionId === 'ed-shrine-2026');
  assert.ok(shrine);
  assert.equal(shrine.seriesChoice, undefined);
});

test('a name at 0.60 or more goes to the check list, and is never mapped by score alone', async () => {
  const parsed = parseTourCsv(
    [
      'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
      'T,L,Kx,2026-01-02,Club A,Austin,TX,USA,headline_stop,,,poster,',
      'T,L,Max Styler Jr,2026-01-03,Club A,Austin,TX,USA,headline_stop,,,poster,',
    ].join('\n'),
    'T',
  );
  const result = await dryRunTourImport(parsed, { slug: 't', name: 'T' }, catalogFor([]));
  assert.ok(result.newArtists.includes('Kx'), 'Kx is a new artist, not Kx5');
  const check = result.nameChecks.find((c) => c.kind === 'artist' && c.typed === 'Max Styler Jr');
  assert.ok(check, 'Max Styler Jr is close to Max Styler, so the owner is asked');
  assert.equal(check.suggestions[0].id, 'max-styler');
});

test('an alias maps a venue and an artist with no check', async () => {
  const parsed = parseTourCsv(
    [
      'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
      'T,L,Max Styler,2026-10-03,Shrine Expo Hall,Los Angeles,CA,US,headline_stop,,,poster,',
    ].join('\n'),
    'T',
  );
  const result = await dryRunTourImport(parsed, { slug: 't', name: 'T' }, catalogFor([MAX_SHRINE]));
  assert.deepEqual(result.nameChecks, []);
  assert.deepEqual(result.newVenues, []);
});

test('a festival that matches two editions is never guessed: the owner gets candidates', async () => {
  const parsed = parseTourCsv(
    [
      'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
      'T,L,Zedd,2024-09-06,Zedd in the Park,Los Angeles,CA,US,festival_slot,,,poster,',
    ].join('\n'),
    'T',
  );
  const twin = header({ ...ZEDD_PARK, id: 'ed-park-2024-b', name: 'Zedd in the Park 2024 (copy)' });
  calls.refReads = 0;
  const result = await dryRunTourImport(parsed, { slug: 't', name: 'T' }, catalogFor([ZEDD_PARK, twin]));
  const row = result.rows[0];
  assert.equal(row.outcome, 'link_existing_festival');
  assert.equal(row.editionId, undefined);
  assert.deepEqual(row.candidateEditionIds?.sort(), ['ed-park-2024', 'ed-park-2024-b']);
  // The owner picks by name, date, venue and series, never by a raw id.
  const copy = row.candidates?.find((c) => c.id === 'ed-park-2024-b');
  assert.equal(copy?.name, 'Zedd in the Park 2024 (copy)');
  assert.equal(copy?.startDate, '2024-09-06');
  assert.equal(copy?.venue, 'Los Angeles State Historic Park');
  assert.equal(copy?.acts, 0);
  // One batched read for every candidate's acts, never one read per edition (subrequest budget).
  assert.equal(calls.refReads, 1);
});

test('invalid rows are reported with their line and never imported', async () => {
  const parsed = parseTourCsv(
    [
      'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
      'T,L,Act,05/06/2026,Club,Austin,TX,USA,headline_stop,,,poster,',
      'T,L,Act,2026-01-02,Club,Austin,TX,USA,headline_stop,,,poster,',
    ].join('\n'),
    'T',
  );
  const result = await dryRunTourImport(parsed, { slug: 't', name: 'T' }, catalogFor([]));
  assert.equal(result.counts.invalid_row, 1);
  assert.equal(result.counts.create_edition_and_link, 1);
  assert.equal(result.rows.find((r) => r.outcome === 'invalid_row')?.line, 2);
});

test('two venue records for one name are a warning', async () => {
  const parsed = parseTourCsv(
    [
      'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
      'T,L,Act,2026-01-02,Red Rocks,Morrison,CO,USA,headline_stop,,,poster,',
    ].join('\n'),
    'T',
  );
  const venues: CanonicalVenue[] = [
    { id: 'rr-1', name: 'Red Rocks', createdAt: '2024-01-01' },
    { id: 'rr-2', name: 'Red Rocks', createdAt: '2024-01-01' },
  ];
  const result = await dryRunTourImport(parsed, { slug: 't', name: 'T' }, catalogFor([], { venues, aliases: {} }));
  assert.ok(result.warnings.some((w) => w.kind === 'two_venue_records' && w.venueIds.length === 2));
});

test('a tour row on the same date at a close venue matches the night already there (Exposition Park in Exposition Park South Lawn)', async () => {
  const lawn = header({
    id: 'ed-gryffin-lawn',
    name: 'Gryffin at Exposition Park South Lawn',
    startDate: '2026-10-24',
    year: 2026,
    venue: 'Exposition Park South Lawn',
    city: 'Los Angeles',
    subjectKey: 'gryffin',
    status: 'provisional',
  });
  const csv = [
    'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
    '10 Years of Gryffin,,Gryffin,2026-10-24,,Exposition Park,Los Angeles,CA,USA,headline_stop,,scheduled,https://example.com/gryffin,',
  ].join('\n');
  const parsed = parseTourCsv(csv, '10 Years of Gryffin');
  const result = await dryRunTourImport(parsed, { slug: '10-years-of-gryffin', name: '10 Years of Gryffin' }, catalogFor([lawn]));
  const row = result.rows.find((r) => r.line === 2);
  assert.equal(row?.outcome, 'enrich_existing_edition');
  assert.equal(row?.editionId, 'ed-gryffin-lawn');
});

test('close venues: one name inside the other matches, a shared common word does not', () => {
  assert.ok(venuesClose('Exposition Park', 'Exposition Park South Lawn'));
  assert.ok(venuesClose('The Shrine', 'Shrine Expo Hall'));
  assert.ok(!venuesClose('Echo Park', 'Exposition Park'));
  assert.ok(!venuesClose('Park', 'Park MGM'));
  assert.ok(!venuesClose('Hollywood Bowl', 'Hollywood Palladium'));
});

// A festival upload (docs/specs/festival-import-v1.md): one row per edition or weekend, stop_type left out.
test('a festival upload matches its own editions by date, collapses weekends and creates the missing years', async () => {
  const csv = [
    'festival_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,lineup,status,source_url,notes',
    'Zedd in the Park,,Zedd,2024-09-06,2024-09-07,,Los Angeles State Historic Park,Los Angeles,CA,US,Mesto,scheduled,poster,',
    'Zedd in the Park,Weekend 1,Zedd,2025-09-05,2025-09-06,,Los Angeles State Historic Park,Los Angeles,CA,US,,scheduled,poster,',
    'Zedd in the Park,Weekend 2,Zedd,2025-09-12,2025-09-13,,Los Angeles State Historic Park,Los Angeles,CA,US,,scheduled,poster,',
  ].join('\n');
  const parsed = parseTourCsv(csv, 'Zedd in the Park', 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[1].weekend, 1);
  assert.equal(parsed.rows[1].venue, 'Los Angeles State Historic Park', 'a festival row keeps its venue');
  const result = await dryRunTourImport(parsed, { slug: 'zedd-in-the-park', name: 'Zedd in the Park' }, catalogFor([ZEDD_PARK]), { kind: 'festival' });
  assert.deepEqual(result.rows.map((r) => [r.line, r.outcome, r.editionId ?? null, r.collapsedIntoLine ?? null]), [
    [2, 'enrich_existing_edition', 'ed-park-2024', null],
    [3, 'create_edition_and_link', null, null],
    [4, 'collapse_festival_duplicate', null, 3],
  ]);
  assert.equal(result.rows[2].weekend, 2);
});

test('a tour file is still refused without stop_type, and a festival file needs no stop_type', () => {
  const csv = 'tour_name,leg_name,headliner,date,venue,city,region,country,lineup,status,source_url,notes\nFest,,A,2026-05-01,Park,LA,CA,US,,,,';
  assert.throws(() => parseTourCsv(csv), /stop_type/);
  assert.equal(parseTourCsv(csv, 'Fest', 'festival').rows.length, 1);
});

// Charlie's 14-row file ran the check out of its 50-subrequest budget (46 used before it failed). Each store read is
// costed as the Supabase store pays it: a full edition or a venue alias is two requests, a list is one.
test('a 14-night tour check stays well inside one request\'s subrequest budget', async () => {
  const venues: CanonicalVenue[] = [];
  const aliases: Record<string, string> = {};
  const editions: EditionHeader[] = [];
  const lines = ['tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes'];
  for (let i = 1; i <= 14; i++) {
    const day = String(i).padStart(2, '0');
    venues.push({ id: `v-${i}`, name: `Hall ${i}`, city: `City ${i}`, region: 'CA', country: 'US', createdAt: '2024-01-01' });
    aliases[`hall ${i}`] = `v-${i}`;
    editions.push(header({
      id: `ed-${i}`, name: `Gryffin at Hall ${i}`, startDate: `2026-03-${day}`, venue: `Hall ${i}`, venueId: `v-${i}`,
      subjectKey: 'gryffin', city: `City ${i}`, year: 2026,
    }));
    lines.push(`Gryffin Tour,Leg 1,Gryffin,2026-03-${day},Hall ${i},City ${i},CA,US,headline_stop,,,poster,`);
  }
  const inner = fakeStore(editions, venues, aliases) as any;
  const cost: Record<string, number> = { getEdition: 2, getEditions: 2, findVenueByAlias: 2, findVenuesByAliases: 2, listEditionHeaders: 1, listEditionArtistRefs: 1, findEditionByExternalId: 1 };
  let used = 0;
  const counted = new Proxy(inner, {
    get(t, prop: string) {
      const v = t[prop];
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => { used += cost[prop] ?? 1; return v(...args); };
    },
  });
  const catalog: TourCatalog = { store: counted, editions, venues, artists: [...ARTISTS, { key: 'gryffin', name: 'Gryffin' }], artistAliases: new Map() };
  const parsed = parseTourCsv(lines.join('\n'), 'Gryffin Tour');
  const result = await dryRunTourImport(parsed, { slug: 'gryffin-tour', name: 'Gryffin Tour' }, catalog);
  assert.equal(result.counts.enrich_existing_edition, 14);
  // The route also spends about four requests loading the catalog. One read per row used to cost 6 or more each.
  assert.ok(used <= 10, `dry run used ${used} subrequests`);
});

test('an alias resolves to the artist key, never to the stored display name', () => {
  const catalog = {
    artists: [{ key: 'martin garrix', name: 'Martin Garrix' }],
    artistAliases: new Map([['garrix', 'Martin Garrix']]),
  };
  assert.equal(artistKeyOf('Garrix', catalog), 'martin garrix');
  assert.equal(artistKeyOf('MARTIN GARRIX', catalog), 'martin garrix');
  assert.equal(artistKeyOf('Unknown Act', catalog), null);
});

test('a name two artists answer to is ambiguous: no key, both listed', () => {
  const catalog = {
    artists: [
      { key: 'ninajirachi', name: 'Ninajirachi' },
      { key: 'Ninajirachi', name: 'Ninajirachi' },
    ],
    artistAliases: new Map<string, string>(),
  };
  assert.deepEqual(artistMatchesOf('Ninajirachi', catalog).sort(), ['Ninajirachi', 'ninajirachi']);
  assert.equal(artistKeyOf('Ninajirachi', catalog), null);
});

test('coreEventName drops year, weekend and festival words', () => {
  assert.equal(coreEventName('Coachella 2027 Weekend 1'), 'coachella');
  assert.equal(coreEventName('Coachella'), 'coachella');
  assert.equal(coreEventName('EDC Las Vegas Festival 2025'), 'edc las vegas');
});

test('a festival upload asks "Same event?" when another series covers the dates under a related name', async () => {
  const W1 = header({
    id: 'ed-coachella-w1-2027',
    name: 'Coachella 2027 Weekend 1',
    seriesSlug: 'coachella-weekend-1',
    seriesName: 'Coachella Weekend 1',
    seriesKind: 'festival',
    year: 2027,
    startDate: '2027-04-09',
  } as Partial<EditionHeader> & { id: string; name: string });
  const csv = [
    'festival_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,lineup,status,source_url,notes',
    'Coachella,,Sabrina Carpenter,2027-04-09,2027-04-11,,Empire Polo Club,Indio,CA,US,,scheduled,poster,',
  ].join('\n');
  const parsed = parseTourCsv(csv, 'Coachella', 'festival');
  const result = await dryRunTourImport(parsed, { slug: 'coachella', name: 'Coachella' }, catalogFor([W1]), { kind: 'festival' });
  const row = result.rows[0];
  assert.equal(row.outcome, 'create_edition_and_link');
  assert.deepEqual(row.candidateEditionIds, ['ed-coachella-w1-2027']);
  assert.deepEqual(row.sameEvent, { matchOutcome: 'enrich_existing_edition' });

  // The owner's pick turns it into a match; "new" keeps it a new edition; no answer keeps the question.
  assert.equal(resolveSameEvent(row, 'ed-coachella-w1-2027').outcome, 'enrich_existing_edition');
  assert.equal(resolveSameEvent(row, 'ed-coachella-w1-2027').editionId, 'ed-coachella-w1-2027');
  assert.equal(resolveSameEvent(row, 'new').outcome, 'create_edition_and_link');
  assert.equal(resolveSameEvent(row, 'new').candidateEditionIds, undefined);
  assert.deepEqual(resolveSameEvent(row, undefined).candidateEditionIds, ['ed-coachella-w1-2027']);
});
