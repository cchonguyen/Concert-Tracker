import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badgesFor, type BadgeId } from '../src/services/badges.ts';
import type { LoggedEvent, SeenAct } from '../src/server/events/types.ts';

const TODAY = '2026-12-10';
const act = (name: string, over: Partial<SeenAct> = {}): SeenAct => ({ key: name.toLowerCase(), name, from: 'you', ...over });
let n = 0;
const ev = (over: Partial<LoggedEvent>): LoggedEvent =>
  ({ id: `e${++n}`, name: 'Night', input: '', sources: {}, details: {}, seen: [], daysAttended: [], companions: [], createdAt: '', updatedAt: '', ...over }) as LoggedEvent;
const ids = (m: Map<string, { id: BadgeId }[]>, id: string) => (m.get(id) ?? []).map((b) => b.id);

test('first time, saw again with its count, and reunion after 5 years', () => {
  const a = ev({ startDate: '2015-06-06', seen: [act('Zedd')] });
  const b = ev({ startDate: '2016-06-04', seen: [act('Zedd')] });
  const c = ev({ startDate: '2022-06-04', seen: [act('Zedd'), act('Grey')] });
  const m = badgesFor([c, a, b], { today: TODAY });
  assert.ok(ids(m, a.id).includes('first_time'));
  const again = m.get(c.id)!.find((x) => x.id === 'saw_again')!;
  assert.deepEqual(again.acts, [{ name: 'Zedd', n: 3 }]);
  assert.deepEqual(m.get(c.id)!.find((x) => x.id === 'first_time')!.acts, [{ name: 'Grey' }]);
  assert.ok(ids(m, c.id).includes('reunion'));
  assert.ok(!ids(m, b.id).includes('reunion'));
});

test('only events the person went to count, and planned or missed ones get nothing', () => {
  const missed = ev({ startDate: '2020-01-01', seen: [act('Alesso')], attendance: 'missed' });
  const later = ev({ startDate: '2021-01-01', seen: [act('Alesso')] });
  const ahead = ev({ startDate: '2027-01-01', seen: [act('Alesso')] });
  const m = badgesFor([missed, later, ahead], { today: TODAY });
  assert.equal(m.has(missed.id), false);
  assert.equal(m.has(ahead.id), false);
  assert.ok(ids(m, later.id).includes('first_time'));
});

test('back-to-back, weeknight, marathon, b2b and with friends', () => {
  const thu = ev({ startDate: '2024-09-05', seen: ['A', 'B', 'C', 'D', 'E'].map((x) => act(x)), companions: ['Sam'] });
  const fri = ev({ startDate: '2024-09-06', seen: [act('F', { b2b: ['g'] }), act('G', { b2b: ['f'] })] });
  const later = ev({ startDate: '2024-09-20', companions: [] });
  const m = badgesFor([thu, fri, later], { today: TODAY });
  assert.deepEqual(ids(m, thu.id).filter((x) => ['back_to_back', 'marathon', 'weeknight', 'with_friends'].includes(x)), ['back_to_back', 'marathon', 'weeknight', 'with_friends']);
  assert.ok(ids(m, fri.id).includes('back_to_back'));
  assert.ok(ids(m, fri.id).includes('b2b'));
  assert.ok(!ids(m, fri.id).includes('weeknight'));
  assert.ok(!ids(m, later.id).includes('with_friends'));
  assert.ok(!ids(m, later.id).includes('back_to_back'));
});

test('a multi-day event next to a night after it is back-to-back; its own days are not', () => {
  const fest = ev({ startDate: '2024-05-17', endDate: '2024-05-19' });
  const after = ev({ startDate: '2024-05-20' });
  const alone = ev({ startDate: '2024-07-01', endDate: '2024-07-03' });
  const m = badgesFor([fest, after, alone], { today: TODAY });
  assert.ok(ids(m, fest.id).includes('back_to_back'));
  assert.ok(ids(m, after.id).includes('back_to_back'));
  assert.ok(!ids(m, alone.id).includes('back_to_back'));
});

test('residency needs the same act and venue 3 times within 6 months; regular is the 5th visit', () => {
  const at = (d: string) => ev({ startDate: d, venue: 'OMNIA', city: 'Las Vegas', seen: [act('Martin Garrix')] });
  const visits = [at('2024-01-05'), at('2024-03-05'), at('2024-05-05'), at('2025-03-01'), at('2025-04-01')];
  const m = badgesFor(visits, { today: TODAY });
  assert.deepEqual(visits.map((v) => ids(m, v.id).includes('residency')), [false, false, true, false, false]);
  assert.ok(ids(m, visits[0].id).includes('first_venue'));
  assert.ok(!ids(m, visits[1].id).includes('first_venue'));
  assert.equal(m.get(visits[4].id)!.find((b) => b.id === 'regular')?.count, 5);
  assert.ok(!ids(m, visits[3].id).includes('regular'));
});

test('firsts: first festival once, first city once per city', () => {
  const club = ev({ startDate: '2023-01-01', city: 'Los Angeles', region: 'CA' });
  const fest = ev({ startDate: '2023-04-14', endDate: '2023-04-16', city: 'Indio', kind: 'festival' });
  const fest2 = ev({ startDate: '2024-04-12', city: 'Indio', kind: 'festival' });
  const m = badgesFor([club, fest, fest2], { today: TODAY });
  assert.ok(ids(m, fest.id).includes('first_festival'));
  assert.ok(!ids(m, fest2.id).includes('first_festival'));
  assert.ok(ids(m, club.id).includes('first_city'));
  assert.ok(!ids(m, fest2.id).includes('first_city'));
});

test('weather: rain, hot and cold from the stored days, only on days attended', () => {
  const weather = (days: Array<{ date: string; high?: number; precipitation?: number; code?: number }>) => ({ place: 'X', latitude: 0, longitude: 0, days, sourceUrl: '', checkedAt: '' });
  const wet = ev({ startDate: '2024-01-01', weather: weather([{ date: '2024-01-01', high: 15, precipitation: 4 }]) });
  const hot = ev({ startDate: '2024-06-21', endDate: '2024-06-23', daysAttended: ['2024-06-21'], weather: weather([{ date: '2024-06-21', high: 38 }, { date: '2024-06-22', high: 30, code: 63 }]) });
  const cold = ev({ startDate: '2024-12-30', weather: weather([{ date: '2024-12-30', high: 5, code: 3 }]) });
  const none = ev({ startDate: '2024-07-04' });
  const m = badgesFor([wet, hot, cold, none], { today: TODAY });
  assert.ok(ids(m, wet.id).includes('rain'));
  assert.deepEqual(ids(m, hot.id).filter((x) => ['rain', 'hot', 'cold'].includes(x)), ['hot']);
  assert.deepEqual(ids(m, cold.id).filter((x) => ['rain', 'hot', 'cold'].includes(x)), ['cold']);
  assert.deepEqual(ids(m, none.id).filter((x) => ['rain', 'hot', 'cold'].includes(x)), []);
});

test('sunrise set needs a source start time from 4 to 8 AM for an act the person saw', () => {
  const e = ev({ startDate: '2024-05-18', seen: [act('Above & Beyond'), act('Kaskade')] });
  const m = badgesFor([e], { today: TODAY, setStarts: { [e.id]: [{ actKey: 'above & beyond', start: '05:30' }, { actKey: 'kaskade', start: '2024-05-19T01:00' }, { actKey: 'other', start: '06:00' }] } });
  assert.deepEqual(m.get(e.id)!.find((b) => b.id === 'sunrise')?.acts, [{ name: 'Above & Beyond' }]);
  assert.ok(!ids(badgesFor([e], { today: TODAY }), e.id).includes('sunrise'));
});

test('undated events get no date badges', () => {
  const e = ev({ year: 2019, seen: [act('X')], companions: ['A'] });
  assert.deepEqual(ids(badgesFor([e], { today: TODAY }), e.id), ['first_time', 'with_friends']);
});

test('special set: a seen set with a set type; a blank set or a credit note gets nothing', () => {
  const a = ev({ startDate: '2025-05-17', seen: [act('BOLO', { set: 'Sunrise Set' }), act('MK')] });
  const b = ev({ startDate: '2025-06-01', seen: [act('Nightstalker', { set: 'w/ MC Dino' }), act('Zedd', { set: 'DJ Set' })] });
  const c = ev({ startDate: '2025-07-01', seen: [act('Ilan Bluestone')] });
  const m = badgesFor([a, b, c], { today: TODAY });
  assert.deepEqual(m.get(a.id)!.find((x) => x.id === 'special_set')!.acts, [{ name: 'BOLO' }]);
  assert.deepEqual(m.get(b.id)!.find((x) => x.id === 'special_set')!.acts, [{ name: 'Zedd' }]);
  assert.ok(!ids(m, c.id).includes('special_set'));
});
