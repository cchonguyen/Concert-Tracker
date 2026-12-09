import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTourCsv } from '../src/server/tours/csv.ts';
import { groupFestivalRows } from '../src/server/festivals/group.ts';

const FEST_HEADER = 'festival_name,brand,organizer,leg_name,date,end_date,city,region,country,headliner,lineup,notes';

test('festivals mode reads brand and organizer, trimmed; blank becomes null', () => {
  const csv = [
    FEST_HEADER,
    'Beyond Wonderland, Insomniac , Insomniac Events ,Weekend 1,2026-06-05,2026-06-07,San Bernardino,CA,US,Alesso,Kaskade,',
    'Beyond Wonderland,,,Weekend 2,2026-06-12,,San Bernardino,CA,US,Alesso,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].brand, 'Insomniac');
  assert.equal(parsed.rows[0].organizer, 'Insomniac Events');
  assert.equal(parsed.rows[1].brand, null);
  assert.equal(parsed.rows[1].organizer, null);
});

test('festivals mode accepts a row with no headliner and leaves the acts empty', () => {
  const csv = [FEST_HEADER, 'Lost Lands,,,,2026-10-02,,Thornville,OH,US,,,'].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0].headlinerSets, []);
  assert.deepEqual(parsed.rows[0].lineupActs, []);
});

test('festivals mode: a blank lineup stays empty and is never guessed', () => {
  const csv = [FEST_HEADER, 'Lost Lands,,,,2026-10-02,,Thornville,OH,US,Excision,,'].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows[0].headlinerSets, [['Excision']]);
  assert.deepEqual(parsed.rows[0].lineupActs, []);
});

test('festivals mode: notes are never kept on the row', () => {
  const csv = [FEST_HEADER, 'Lost Lands,,,,2026-10-02,,Thornville,OH,US,Excision,,owner remark'].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].notes, '');
});

test('festivals mode: "Weekend 2" in leg_name sets weekend; other leg text is ignored', () => {
  const csv = [
    FEST_HEADER,
    'Beyond Wonderland,,,Weekend 2,2026-06-12,,San Bernardino,CA,US,Alesso,,',
    'Beyond Wonderland,,,Night one,2026-06-05,,San Bernardino,CA,US,Alesso,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].weekend, 2);
  assert.equal(parsed.rows[1].weekend, undefined);
});

test('festivals mode: a missing or invalid date is rejected, never inferred', () => {
  const csv = [
    FEST_HEADER,
    'Lost Lands,,,,,,Thornville,OH,US,Excision,,',
    'Lost Lands,,,,2026-02-30,,Thornville,OH,US,Excision,,',
    'Lost Lands,,,,2026-10-02,,Thornville,OH,US,Excision,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(
    parsed.errors.map((e) => e.line),
    [2, 3],
  );
  assert.ok(parsed.errors.every((e) => e.reason.includes('date')));
});

test('festivals mode: festival_name may be the header; brand and organizer may be absent from the file', () => {
  const csv = ['festival_name,leg_name,date,city,headliner', 'Lost Lands,,2026-10-02,Thornville,Excision'].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].tourName, 'Lost Lands');
  assert.equal(parsed.rows[0].brand, null);
  assert.equal(parsed.rows[0].organizer, null);
});

test('tour mode still requires a headliner and does not read brand or organizer', () => {
  const header = 'tour_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,stop_type,lineup,status,source_url,notes';
  const csv = [header, 'Telos Tour,,,2024-09-06,,,Hall,Austin,TX,US,headline_stop,,,,'].join('\n');
  const parsed = parseTourCsv(csv, 'Telos Tour');
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0].reason, /headliner is required/);

  assert.throws(() => parseTourCsv(`${header},brand`, 'Telos Tour'), /Unknown columns: brand/);
});

test('grouping: same festival name in two cities makes two groups; row order and line numbers are kept', () => {
  const csv = [
    FEST_HEADER,
    'Beyond Wonderland,Insomniac,,Weekend 1,2026-06-05,,San Bernardino,CA,US,Alesso,,',
    'Beyond Wonderland,Insomniac,,Weekend 1,2026-07-10,,Seattle,WA,US,Alesso,,',
    'Beyond Wonderland,Insomniac,,Weekend 2,2026-06-12,,San Bernardino,CA,US,Alesso,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  const groups = groupFestivalRows(parsed.rows);
  assert.equal(groups.length, 2);
  const sb = groups.find((g) => g.city === 'San Bernardino');
  assert.ok(sb);
  assert.equal(sb.festivalName, 'Beyond Wonderland');
  assert.equal(sb.region, 'CA');
  assert.equal(sb.country, 'US');
  assert.equal(sb.brand, 'Insomniac');
  assert.equal(sb.organizer, null);
  assert.deepEqual(
    sb.rows.map((r) => r.line),
    [2, 4],
  );
  assert.deepEqual(sb.warnings, []);
  assert.equal(groups.find((g) => g.city === 'Seattle')?.rows[0].line, 3);
});

test('grouping: name match ignores case and punctuation, and rows in one group disagreeing on brand warn', () => {
  const csv = [
    FEST_HEADER,
    'Beyond Wonderland,Insomniac,,Weekend 1,2026-06-05,,San Bernardino,CA,US,Alesso,,',
    'beyond  wonderland!,Live Nation,,Weekend 2,2026-06-12,,San Bernardino,CA,US,Alesso,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  const groups = groupFestivalRows(parsed.rows);
  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.equal(group.brand, null, 'a conflicting brand is not picked silently');
  assert.deepEqual(group.warnings, [{ kind: 'brand_conflict', values: ['Insomniac', 'Live Nation'] }]);
});

test('grouping: an organizer disagreement warns, and a blank in one row does not count as a conflict', () => {
  const csv = [
    FEST_HEADER,
    'Lost Lands,,Org A,,2026-10-02,,Thornville,OH,US,Excision,,',
    'Lost Lands,,Org B,,2026-10-03,,Thornville,OH,US,Excision,,',
    'Lost Lands,,,,2026-10-04,,Thornville,OH,US,Excision,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  const [group] = groupFestivalRows(parsed.rows);
  assert.equal(group.organizer, null);
  assert.deepEqual(group.warnings, [{ kind: 'organizer_conflict', values: ['Org A', 'Org B'] }]);

  const solo = parseTourCsv(
    [FEST_HEADER, 'Lost Lands,,,,2026-10-02,,Thornville,OH,US,Excision,,', 'Lost Lands,,Org A,,2026-10-03,,Thornville,OH,US,Excision,,'].join('\n'),
    undefined,
    'festival',
  );
  const [soloGroup] = groupFestivalRows(solo.rows);
  assert.equal(soloGroup.organizer, 'Org A');
  assert.deepEqual(soloGroup.warnings, []);
});

test('grouping: cells naming the same organizers in another order agree, and the group lists each', () => {
  const csv = [
    FEST_HEADER,
    'Core,,Tomorrowland & Insomniac,,2026-10-02,,Los Angeles,CA,US,Artist,,',
    'Core,,Insomniac / Tomorrowland,,2026-10-03,,Los Angeles,CA,US,Artist,,',
  ].join('\n');
  const parsed = parseTourCsv(csv, undefined, 'festival');
  const [group] = groupFestivalRows(parsed.rows);
  assert.deepEqual(group.warnings, []);
  assert.equal(group.organizer, 'Tomorrowland & Insomniac');
  assert.deepEqual(group.organizers, ['Tomorrowland', 'Insomniac']);
});
