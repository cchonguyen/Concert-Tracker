import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { yearStory } from '../src/services/yearStory.ts';

const ev = (id: string, date: string, acts: string[], patch: Partial<LoggedEvent> = {}): LoggedEvent => ({
  id,
  input: id,
  name: id,
  startDate: date,
  sources: {},
  details: { status: 'resolved', candidates: [], notes: [] },
  seen: acts.map((name) => ({ key: name.toLowerCase(), name, from: 'you' as const })),
  daysAttended: [],
  companions: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...patch,
});

const portraits = {
  portraits: {
    bonobo: { artistKey: 'bonobo', status: 'ready' as const, url256: '/portraits/artists/b.webp', urlLg: '/portraits/artists/b-640.webp' },
    odesza: { artistKey: 'odesza', status: 'ready' as const, url256: '/portraits/artists/o.webp' },
  },
  alterEgoOf: {},
  aliases: {},
};

const events = [
  ev('old1', '2023-05-01', ['Bonobo']),
  ev('old2', '2023-06-01', ['Bonobo', 'Tycho']),
  ev('old3', '2024-02-01', ['Tycho']),
  ev('a', '2025-01-10', ['Odesza', 'Tycho'], { venue: 'The Greek', city: 'Los Angeles', region: 'CA' }),
  ev('b', '2025-03-10', ['Odesza', 'Kiasmos'], { venue: 'the greek', city: 'Los Angeles', region: 'CA' }),
  ev('c', '2025-06-10', ['Kiasmos'], { venue: 'Hollywood Bowl', city: 'Los Angeles', region: 'CA' }),
  ev('Bonobo', '2025-09-01', ['Bonobo', 'Lane 8'], { venue: 'Shrine', city: 'Oakland', region: 'CA' }),
  ev('fest', '2025-11-01', ['Bonobo'], { endDate: '2025-11-03' }),
];

test('yearStory builds the five cards in order from the year and all-time history', () => {
  const cards = yearStory(events, 2025, portraits);
  assert.deepEqual(cards.map((c) => c.kind), ['totals', 'mostSeen', 'closing', 'newFaces', 'longRun']);
  const [totals, most, closing, faces, long] = cards as any[];
  assert.deepEqual(totals, { kind: 'totals', year: 2025, shows: 5, acts: 5, venues: 3, cities: 2 });
  assert.equal(most.count, 2);
  assert.deepEqual(most.acts.map((a: any) => a.name), ['Bonobo', 'Kiasmos', 'Odesza'], 'ties at the top, by name, up to 3');
  assert.equal(most.acts[0].photo, '/portraits/artists/b-640.webp');
  assert.equal(most.acts[2].photo, undefined, 'a small portrait is not used on a story card');
  assert.equal(closing.event.id, 'Bonobo', 'the festival is not named after one act, so the September show closes the year');
  assert.equal(closing.act.photo, '/portraits/artists/b-640.webp');
  assert.equal(faces.count, 3, 'Odesza, Kiasmos and Lane 8 are first-timers');
  assert.equal(faces.act.name, 'Kiasmos');
  assert.equal(faces.actCount, 2);
  assert.equal(long.act.name, 'Tycho', 'all-time number two (Bonobo leads with 4)');
  assert.equal(long.allTime, 3);
});

test('cards without data are left out', () => {
  assert.deepEqual(yearStory(events, 2019, portraits), []);
  const quiet = yearStory(events, 2024, portraits);
  // 2024: one show of Tycho, no repeat, not named after the act, no first-timers, Tycho is all-time number two.
  assert.deepEqual(quiet.map((c) => c.kind), ['totals', 'longRun']);
  const single = [ev('x', '2022-01-01', ['Solo One'])];
  assert.deepEqual(yearStory(single, 2022).map((c) => c.kind), ['totals', 'newFaces']);
  const nf = yearStory(single, 2022)[1] as any;
  assert.equal(nf.act, undefined, 'a first-timer needs two shows to get the photo');
});
