import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTourCsv, CANONICAL_HEADER } from '../src/server/tours/csv.ts';
import {
  normalizeCountry,
  normalizeStatus,
  splitSets,
  stripSetModifiers,
  findRecycledLinks,
} from '../src/server/tours/normalize.ts';

const fixture = (name: string) => readFileSync(`tests/fixtures/tours/${name}`, 'utf8');

test('canonical header has the 15 columns in the documented order', () => {
  assert.equal(CANONICAL_HEADER.length, 15);
  assert.equal(
    CANONICAL_HEADER.join(','),
    'tour_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,stop_type,lineup,status,source_url,notes',
  );
});

test('Zedd Telos fixture: 21 rows, festival slots take the venue text as the event name', () => {
  const parsed = parseTourCsv(fixture('zedd-telos-tour.csv'), 'Telos Tour');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 21);
  assert.equal(parsed.columns.hasEventName, false);
  const parkRows = parsed.rows.filter((r) => r.eventName === 'Zedd in the Park');
  assert.ok(parkRows.length >= 1);
  for (const r of parkRows) {
    assert.equal(r.venue, '');
    assert.equal(r.stopType, 'festival_slot');
    assert.equal(r.sourceUrl, 'poster');
  }
  const sep = parsed.rows.find((r) => r.date === '2024-09-06');
  assert.ok(sep);
  assert.deepEqual(sep.headlinerSets, [['Zedd']]);
});

test('Illenium Odyssey fixture: 11 residency nights, one act, "Dab The Sky" stays one act', () => {
  const parsed = parseTourCsv(fixture('illenium-odyssey-at-sphere.csv'), 'Odyssey at Sphere');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 11);
  assert.ok(parsed.rows.every((r) => r.stopType === 'residency'));
  assert.ok(parsed.rows.every((r) => r.venue === 'Sphere'));
  const legs = new Set(parsed.rows.map((r) => r.legName));
  assert.equal(legs.size, 4);
  const dab = parsed.rows.filter((r) => r.lineupActs.includes('Dab The Sky'));
  assert.ok(dab.length > 0);
  for (const r of dab) assert.ok(r.lineupActs.every((a) => a !== 'Dab' && a !== 'The Sky'));
});

test('Max Styler fixture: 84 rows, countries normalize, B2B and pipes split as the spec says', () => {
  const parsed = parseTourCsv(fixture('max-styler-2026-world-tour.csv'), 'Max Styler 2026 World Tour');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 84);
  assert.equal(parsed.columns.hasEndDate, true);

  const byCountry = (c: string) => parsed.rows.filter((r) => r.country === c).length;
  assert.ok(byCountry('AR') > 0, 'Argentina -> AR');
  assert.ok(byCountry('JP') > 0, 'Japan -> JP');
  assert.ok(byCountry('KR') > 0, 'South Korea -> KR');
  assert.ok(byCountry('EG') > 0, 'Egypt -> EG');
  assert.ok(byCountry('UY') > 0, 'Uruguay -> UY');
  assert.ok(byCountry('GB') > 0, 'UK -> GB');
  assert.ok(byCountry('US') > 0, 'USA -> US');

  const adam = parsed.rows.find((r) => r.headlinerSets.flat().includes('Adam Ten'));
  assert.ok(adam);
  assert.deepEqual(adam.headlinerSets, [['Adam Ten', 'Max Styler']]);

  const pipes = parsed.rows.find((r) => r.date === '2026-11-15' && r.headlinerSets.length === 2);
  assert.ok(pipes, 'Max Styler|SG Lewis is two sets');
  assert.deepEqual(pipes.headlinerSets, [['Max Styler'], ['SG Lewis']]);

  const camel = parsed.rows.find((r) => r.date === '2026-10-24');
  assert.ok(camel);
  assert.equal(camel.stopType, 'support_slot');
  assert.deepEqual(camel.headlinerSets, [['CamelPhat']]);
  assert.deepEqual(camel.lineupActs, ['Hot Since 82', 'Max Styler', 'Patrick Topping']);
});

test('Max Styler fixture: the Recap row is one multi-day row, and blank cities need a location review', () => {
  const parsed = parseTourCsv(fixture('max-styler-2026-world-tour.csv'), 'Max Styler 2026 World Tour');
  const recap = parsed.rows.find((r) => r.date === '2026-12-29');
  assert.ok(recap);
  assert.equal(recap.endDate, '2026-12-31');
  const quartzo = parsed.rows.find((r) => r.date === '2026-06-04');
  assert.ok(quartzo);
  assert.equal(quartzo.city, '');
  assert.equal(quartzo.needsLocationReview, true);
  assert.ok(parsed.warnings.some((w) => w.kind === 'missing_city' && w.line === quartzo.line));
});

test('Max Styler fixture: recycled-link warnings for two links, none for the Recap link', () => {
  const parsed = parseTourCsv(fixture('max-styler-2026-world-tour.csv'), 'Max Styler 2026 World Tour');
  const recycled = parsed.warnings.filter((w) => w.kind === 'recycled_link');
  assert.equal(recycled.length, 2);
  assert.ok(recycled.some((w) => w.kind === 'recycled_link' && w.url.includes('ce.0c8967c4')));
  assert.ok(recycled.some((w) => w.kind === 'recycled_link' && w.url.includes('ce.211d1553')));
  assert.ok(!recycled.some((w) => w.kind === 'recycled_link' && w.url.includes('2564646')));
});

test('a tour_name that differs from the upload is a row error, never a silent import', () => {
  const parsed = parseTourCsv(fixture('zedd-telos-tour.csv'), 'Some Other Tour');
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.errors.length, 21);
  assert.match(parsed.errors[0].reason, /does not match/);
});

test('13, 14 and 15 column headers all parse; header order does not matter', () => {
  const base = 'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes';
  const row = 'T,L,Act,2026-01-02,Club,Austin,TX,USA,headline_stop,,,poster,';
  assert.equal(parseTourCsv(`${base}\n${row}`).rows.length, 1);
  const withEnd = 'tour_name,end_date,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes';
  assert.equal(parseTourCsv(`${withEnd}\nT,,L,Act,2026-01-02,Club,Austin,TX,USA,headline_stop,,,poster,`).rows.length, 1);
  const full = `${CANONICAL_HEADER.join(',')}\nT,L,Act,2026-01-02,,,Club,Austin,TX,USA,headline_stop,,,poster,`;
  assert.equal(parseTourCsv(full).rows.length, 1);
});

test('a missing required column stops the parse with its name', () => {
  assert.throws(() => parseTourCsv('tour_name,date\nT,2026-01-02'), /Missing columns: leg_name/);
});

test('bad dates, stop types and statuses are row errors, not guesses', () => {
  const base = 'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes';
  const bad = [
    'T,L,Act,05/06/2026,Club,Austin,TX,USA,headline_stop,,,poster,',
    'T,L,Act,2026-02-30,Club,Austin,TX,USA,headline_stop,,,poster,',
    'T,L,Act,2026-01-02,Club,Austin,TX,USA,gig,,,poster,',
    'T,L,Act,2026-01-02,Club,Austin,TX,USA,headline_stop,,maybe,poster,',
    'T,L,,2026-01-02,Club,Austin,TX,USA,headline_stop,,,poster,',
    'T,L,Act,2026-01-02,,Austin,TX,USA,headline_stop,,,poster,',
  ].join('\n');
  const parsed = parseTourCsv(`${base}\n${bad}`);
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.errors.length, 6);
});

test('status: blank and completed read as scheduled; postponed and cancelled keep their meaning', () => {
  assert.equal(normalizeStatus('').value, 'scheduled');
  assert.equal(normalizeStatus('completed').value, 'scheduled');
  assert.equal(normalizeStatus('Postponed').value, 'postponed');
  assert.equal(normalizeStatus('canceled').value, 'cancelled');
  assert.equal(normalizeStatus('tentative').value, null);
});

test('country table: full names map, codes pass, unknown names stay as typed and are flagged', () => {
  assert.deepEqual(normalizeCountry('USA'), { value: 'US', known: true });
  assert.deepEqual(normalizeCountry('UK'), { value: 'GB', known: true });
  assert.deepEqual(normalizeCountry('South Korea'), { value: 'KR', known: true });
  assert.deepEqual(normalizeCountry('JP'), { value: 'JP', known: true });
  assert.deepEqual(normalizeCountry(''), { value: '', known: true });
  assert.deepEqual(normalizeCountry('Atlantis'), { value: 'Atlantis', known: false });
});

test('set modifiers come off the act name and are kept for notes', () => {
  assert.deepEqual(stripSetModifiers('Max Styler (DJ Set)'), { name: 'Max Styler', modifiers: ['DJ Set'] });
  assert.deepEqual(stripSetModifiers('Adam Ten (Extended Set)'), { name: 'Adam Ten', modifiers: ['Extended Set'] });
  assert.deepEqual(stripSetModifiers('Tiësto (Open to Close)'), { name: 'Tiësto', modifiers: ['Open to Close'] });
  assert.deepEqual(stripSetModifiers('Odd Name (Remix)'), { name: 'Odd Name (Remix)', modifiers: [] });
});

test('splitSets: pipes separate sets, b2b joins acts inside one set', () => {
  assert.deepEqual(splitSets('Max Styler|SG Lewis'), [['Max Styler'], ['SG Lewis']]);
  assert.deepEqual(splitSets('Max Styler b2b Vintage Culture'), [['Max Styler', 'Vintage Culture']]);
  assert.deepEqual(splitSets('Adam Ten B2B Max Styler | Dab The Sky'), [['Adam Ten', 'Max Styler'], ['Dab The Sky']]);
  assert.deepEqual(splitSets(''), []);
});

test('a re-read of the same file gives the same rows (no hidden state)', () => {
  const a = parseTourCsv(fixture('illenium-odyssey-at-sphere.csv'), 'Odyssey at Sphere');
  const b = parseTourCsv(fixture('illenium-odyssey-at-sphere.csv'), 'Odyssey at Sphere');
  assert.deepEqual(a, b);
});

test('findRecycledLinks: one URL in one city is fine, the same URL in two cities is flagged', () => {
  const warned = findRecycledLinks([
    { line: 2, sourceUrl: 'https://ra.co/events/1', place: { city: 'Chicago', venue: 'A' } },
    { line: 3, sourceUrl: 'https://ra.co/events/1', place: { city: 'Dublin', venue: 'B' } },
    { line: 4, sourceUrl: 'https://ra.co/events/2', place: { city: 'Austin', venue: 'C' } },
    { line: 5, sourceUrl: 'https://ra.co/events/2', place: { city: 'Austin', venue: 'C' } },
  ]);
  assert.equal(warned.length, 1);
  assert.deepEqual(warned[0].lines, [2, 3]);
});

test('lineup cell: a b2b set splits into its artists, kept together as one set', () => {
  const csv = [
    'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
    'Tour,,Max Styler,2026-10-03,Shrine,Los Angeles,CA,US,headline_stop,William Black b2b Blanke|Dab The Sky|A vs B,,poster,',
  ].join('\n');
  const row = parseTourCsv(csv, 'Tour').rows[0];
  assert.deepEqual(row.lineupSets, [['William Black', 'Blanke'], ['Dab The Sky'], ['A', 'B']]);
  assert.deepEqual(row.lineupActs, ['William Black', 'Blanke', 'Dab The Sky', 'A', 'B']);
});

test('splitSets: back to back and b3b split; " x " stays one name', () => {
  assert.deepEqual(splitSets('A back to back B'), [['A', 'B']]);
  assert.deepEqual(splitSets('A b3b B b3b C'), [['A', 'B', 'C']]);
  assert.deepEqual(splitSets('Niiko x Swae'), [['Niiko x Swae']]);
});

test('tour_name: blank, other case or a shorter form fits the picked series; another tour does not', () => {
  const head = 'tour_name,leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes';
  const row = (name: string) => `${name},,Max Styler,2026-10-03,Shrine,Los Angeles,CA,US,headline_stop,,,poster,`;
  const csv = [head, row(''), row('max styler 2026 world tour'), row('2026 World Tour'), row('Max Styler – 2026 World Tour!'), row('Odyssey')].join('\n');
  const parsed = parseTourCsv(csv, 'Max Styler 2026 World Tour');
  assert.deepEqual(parsed.rows.map((r) => r.line), [2, 3, 4, 5]);
  assert.deepEqual(parsed.errors.map((e) => e.line), [6]);
  assert.equal(parsed.rows[0].tourName, 'Max Styler 2026 World Tour');
});

test('tour_name column may be left out of a tour file', () => {
  const csv = [
    'leg_name,headliner,date,venue,city,region,country,stop_type,lineup,status,source_url,notes',
    ',Max Styler,2026-10-03,Shrine,Los Angeles,CA,US,headline_stop,,,poster,',
  ].join('\n');
  const parsed = parseTourCsv(csv, 'Max Styler 2026 World Tour');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].tourName, 'Max Styler 2026 World Tour');
});
