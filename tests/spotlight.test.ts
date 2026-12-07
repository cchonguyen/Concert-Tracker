import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { ArtistGenres } from '../src/server/events/genreTypes.ts';
import { genresByArtist } from '../src/services/genres.ts';
import { comingUpEvents, spotlightCards, startIndex } from '../src/services/spotlight.ts';

const TODAY = '2026-12-07';

function ev(id: string, startDate: string | undefined, seenNames: string[], extra: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id,
    input: extra.name ?? `Event ${id}`,
    name: extra.name ?? `Event ${id}`,
    startDate,
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: seenNames.map((name) => ({ key: name.toLowerCase(), name, from: 'you' as const })),
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

function artist(name: string, genres: Array<{ parent: string; style: string; weight: number }>): ArtistGenres {
  return {
    key: name.toLowerCase(),
    name,
    source: 'music-story',
    genres,
    checkedAt: '2026-01-01T00:00:00Z',
  };
}

test('comingUpEvents gives one line per event, even when one act has three genres', () => {
  const byArtist = genresByArtist([
    artist('Lost Frequencies', [
      { parent: 'Electronic', style: 'Tropical house', weight: 0.4 },
      { parent: 'Electronic', style: 'Deep house', weight: 0.3 },
      { parent: 'Electronic', style: 'Melodic house', weight: 0.3 },
    ]),
  ]);
  const events = [ev('u1', '2026-12-20', ['Lost Frequencies'], { attendance: 'planned', venue: 'Club B' })];

  const res = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(res, [
    {
      eventId: 'u1',
      eventName: 'Event u1',
      date: '2026-12-20',
      venue: 'Club B',
      acts: ['Lost Frequencies'],
      genres: ['Tropical house', 'Deep house', 'Melodic house'],
      moreGenres: 0,
    },
  ]);
});

test('comingUpEvents dedupes genres across acts, keeps 3, and counts the rest in moreGenres', () => {
  const byArtist = genresByArtist([
    artist('Act A', [
      { parent: 'Electronic', style: 'House', weight: 0.5 },
      { parent: 'Electronic', style: 'Techno', weight: 0.5 },
    ]),
    artist('Act B', [
      { parent: 'Electronic', style: 'house', weight: 0.5 },
      { parent: 'Electronic', style: 'Trance', weight: 0.25 },
      { parent: 'Electronic', style: 'Ambient', weight: 0.25 },
    ]),
  ]);
  const events = [ev('u1', '2026-12-20', ['Act A', 'Act B'], { attendance: 'planned' })];

  const [line] = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(line.acts, ['Act A', 'Act B']);
  assert.deepEqual(line.genres, ['House', 'Techno', 'Trance']);
  assert.equal(line.moreGenres, 1);
});

test('comingUpEvents keeps events with no acts or no genres, with empty lists', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('u1', '2026-12-20', [], { attendance: 'planned' })];
  const [line] = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(line.acts, []);
  assert.deepEqual(line.genres, []);
  assert.equal(line.moreGenres, 0);
});

test('comingUpEvents excludes went, confirm and missed events', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('went', '2026-10-01', ['A'], { attendance: undefined }),
    ev('confirm', '2026-11-01', ['B'], { attendance: 'planned' }),
    ev('missed', '2026-12-30', ['C'], { attendance: 'missed' }),
    ev('upcoming', '2026-12-30', ['D'], { attendance: 'planned' }),
  ];
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY).map((x) => x.eventId), ['upcoming']);
});

test('comingUpEvents sorts soonest first and respects limit', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('c', '2027-01-10', ['C'], { attendance: 'planned' }),
    ev('a', '2026-12-08', ['A'], { attendance: 'planned' }),
    ev('b', '2026-12-20', ['B'], { attendance: 'planned' }),
    ev('d', '2027-02-01', ['D'], { attendance: 'planned' }),
  ];
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY).map((x) => x.eventId), ['a', 'b', 'c']);
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY, 2).map((x) => x.eventId), ['a', 'b']);
});

test('spotlightCards returns no cards when nothing is planned', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('went', '2026-10-01', ['A'])];
  assert.deepEqual(spotlightCards({ events, byArtist, today: TODAY }), []);
});

test('spotlightCards returns a comingUp card only when there are upcoming items', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('u1', '2026-12-20', ['A'], { attendance: 'planned' })];
  const cards = spotlightCards({ events, byArtist, today: TODAY });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, 'comingUp');
  assert.equal(cards[0].kind === 'comingUp' && cards[0].items.length, 1);
});

test('startIndex stays in bounds and is 0 for counts of 0 or 1', () => {
  assert.equal(startIndex(0, () => 0.99), 0);
  assert.equal(startIndex(1, () => 0.99), 0);
  assert.equal(startIndex(3, () => 0.99), 2);
  assert.equal(startIndex(3, () => 0), 0);
  assert.equal(startIndex(3, () => 0.5), 1);
});
