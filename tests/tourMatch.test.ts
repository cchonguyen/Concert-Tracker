import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEventInput } from '../src/server/events/parse.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import {
  adjacentDates,
  enterTourOutcome,
  placeKey,
  splitArtistAndPlace,
  tourStopCandidates,
  type TourEditionInput,
  type TourStopQuery,
} from '../src/server/tours/match.ts';

const SHRINE: TourEditionInput = {
  id: 'ed-shrine-2026',
  name: 'Max Styler at Shrine Expo Hall',
  seriesSlug: 'max-styler-2026-world-tour',
  status: 'provisional',
  startDate: '2026-10-03',
  venue: 'Shrine Expo Hall',
  venueAliases: ['shrine', 'shrine la'],
  city: 'Los Angeles',
  subjectKey: 'max styler',
  artistKeys: ['max styler'],
};

const base: TourStopQuery = { artistKeys: ['max styler'], place: 'shrine', exclude: [], limit: 5 };

test('splitArtistAndPlace splits at the last " at ", " in " or " @ ", whole words only', () => {
  assert.deepEqual(splitArtistAndPlace('Max Styler at the Shrine'), { artist: 'Max Styler', place: 'the Shrine' });
  assert.deepEqual(splitArtistAndPlace('Max Styler @ Shrine'), { artist: 'Max Styler', place: 'Shrine' });
  assert.deepEqual(splitArtistAndPlace('Max Styler in Chicago'), { artist: 'Max Styler', place: 'Chicago' });
  assert.equal(splitArtistAndPlace('Vampire Weekend'), null, 'a band name with "in" inside a word is not split');
  assert.equal(splitArtistAndPlace('Max Styler'), null);
});

test('placeKey drops a leading "the" for alias lookup only', () => {
  assert.equal(placeKey('the Shrine'), 'shrine');
  assert.equal(placeKey('The Shrine Expo Hall'), 'shrine expo hall');
  assert.equal(placeKey('the Shrine in'), 'shrine');
});

test('the capture parse keeps the date and the venue the lookup needs', () => {
  const p = parseEventInput('Max Styler at the Shrine in 2026');
  assert.equal(p.name, 'Max Styler');
  assert.equal(placeKey(p.venue ?? ''), 'shrine', 'the dangling "in" is not part of the place');
  assert.equal(p.year, 2026);
});

test('an exact date matches the stop by artist and place, through a venue alias', () => {
  const hits = tourStopCandidates([SHRINE], { ...base, startDate: '2026-10-03' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].editionId, 'ed-shrine-2026');
  assert.ok(hits[0].placeScore >= 0.6);
});

test('a year matches every stop in that year, and never another year', () => {
  assert.equal(tourStopCandidates([SHRINE], { ...base, year: 2026 }).length, 1);
  assert.equal(tourStopCandidates([SHRINE], { ...base, year: 2025 }).length, 0);
});

test('an act that is not on the stop, a different place or a draft never matches', () => {
  assert.equal(tourStopCandidates([SHRINE], { ...base, artistKeys: ['illenium'], startDate: '2026-10-03' }).length, 0);
  assert.equal(tourStopCandidates([SHRINE], { ...base, place: 'Red Rocks', startDate: '2026-10-03' }).length, 0);
  assert.equal(tourStopCandidates([{ ...SHRINE, status: 'draft' }], { ...base, startDate: '2026-10-03' }).length, 0);
});

test('excluded editions are never offered again', () => {
  assert.equal(tourStopCandidates([SHRINE], { ...base, startDate: '2026-10-03', exclude: ['ed-shrine-2026'] }).length, 0);
});

test('a stop matches through a performance even when the subject is not the artist', () => {
  const edition: TourEditionInput = { ...SHRINE, id: 'ed-b2b', subjectKey: 'adam ten', artistKeys: ['adam ten', 'max styler'] };
  assert.equal(tourStopCandidates([edition], { ...base, startDate: '2026-10-03' }).length, 1);
});

test('one day either side is found by the adjacent dates, for choices only', () => {
  assert.deepEqual(adjacentDates('2026-10-03'), ['2026-10-02', '2026-10-04']);
  const next = tourStopCandidates([SHRINE], { ...base, startDate: '2026-10-04' });
  assert.equal(next.length, 0, 'the exact date is what links; the neighbour is a separate query');
  const day = tourStopCandidates([SHRINE], { ...base, startDate: adjacentDates('2026-10-04')[0] });
  assert.equal(day[0].editionId, 'ed-shrine-2026');
});

test('the file store answers tourSuggest from the same rules, with the venue alias and performances', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'tour-match-')));
  const ed: Edition = {
    id: 'ed-shrine-store',
    key: 'max-styler/2026-10-03',
    seriesSlug: 'max-styler-2026-world-tour',
    seriesKind: 'tour',
    year: 2026,
    name: 'Max Styler at Shrine Expo Hall',
    startDate: '2026-10-03',
    venue: 'Shrine Expo Hall',
    status: 'provisional',
    subjectKey: 'max styler',
    updatedAt: '2026-01-01T00:00:00.000Z',
    performances: [
      { artistKey: 'max styler', name: 'Max Styler', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
    ],
  };
  await store.upsertEdition(ed);
  const hits = await store.tourSuggest({ ...base, startDate: '2026-10-03' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].editionId, 'ed-shrine-store');
});

test('Enter links one tour stop at once, offers several as choices, and falls through on none', () => {
  const stop = { editionId: 'ed-1', name: 'Max Styler at Shrine', placeScore: 1 };
  assert.equal(enterTourOutcome([]), 'none', 'no stop: save as today');
  assert.equal(enterTourOutcome([stop]), 'link', 'one stop links at once');
  assert.equal(enterTourOutcome([stop, { ...stop, editionId: 'ed-2' }]), 'choose', 'several stops are choices, never a link');
});

test('a show linked to a tour night credits only the typed artist, as the night bills it', async () => {
  const { withTypedArtist, newEventFromEdition } = await import('../src/server/events/service.ts');
  const night = {
    id: 'ed-n', key: 'k', seriesSlug: 'max-tour', seriesKind: 'tour', year: 2026, name: 'Max Styler at Shrine Expo Hall',
    startDate: '2026-10-03', venue: 'Shrine Expo Hall', status: 'verified', updatedAt: '2026-11-01T00:00:00.000Z',
    performances: [
      { artistKey: 'max styler', name: 'Max Styler', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
      { artistKey: 'mesto', name: 'Mesto', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
    ],
  } as unknown as Edition;
  const event = newEventFromEdition('max styler at shrine 2026-10-03', night, new Date('2026-11-29T00:00:00Z'));
  const linked = withTypedArtist(event, night, 'max styler');
  assert.deepEqual(linked.seen, [{ key: 'max styler', name: 'Max Styler', from: 'you' }], 'only the typed artist, never Mesto');
  assert.deepEqual(withTypedArtist(event, night, 'someone else').seen, [], 'an artist not on the night adds nothing');
  assert.deepEqual(withTypedArtist(event, night, null).seen, []);
});

test('choices say how many nights for which artist at which place', async () => {
  const { tourNightsNote } = await import('../src/server/events/routes.ts');
  assert.equal(tourNightsNote(3, 'Max Styler', 'Shrine Expo Hall', 'Pick yours.'), '3 nights for Max Styler at Shrine Expo Hall. Pick yours.');
  assert.equal(tourNightsNote(2, null, null, 'Pick yours.', 'Max Styler at Shrine 2026'), '2 nights for Max Styler at Shrine. Pick yours.');
  assert.equal(tourNightsNote(2, null, null, 'Pick yours.'), '2 nights match. Pick yours.');
});

test('removing an opener from the tour night never changes what the person saw', async () => {
  const { withTypedArtist, newEventFromEdition } = await import('../src/server/events/service.ts');
  const { resolveEvent } = await import('../src/server/events/inherit.ts');
  const act = (key: string, name: string) => ({ artistKey: key, name, days: [], stages: [], status: 'billed', confidence: 1, sources: [] });
  const night = {
    id: 'ed-n', key: 'k', seriesSlug: 'max-tour', seriesKind: 'tour', year: 2026, name: 'Max Styler at Shrine Expo Hall',
    startDate: '2026-10-03', venue: 'Shrine Expo Hall', status: 'verified', updatedAt: '2026-11-01T00:00:00.000Z',
    performances: [act('max styler', 'Max Styler'), act('mesto', 'Mesto')],
  } as unknown as Edition;
  const event = withTypedArtist(newEventFromEdition('max styler at shrine 2026-10-03', night, new Date('2026-11-29T00:00:00Z')), night, 'max styler');
  const ticked = { ...event, seen: [...event.seen, { key: 'mesto', name: 'Mesto', from: 'you' as const }] };
  const withoutOpener = { ...night, performances: [act('max styler', 'Max Styler')] } as unknown as Edition;
  assert.deepEqual(resolveEvent(ticked, withoutOpener).seen.map((s) => s.key), ['max styler', 'mesto']);
});
