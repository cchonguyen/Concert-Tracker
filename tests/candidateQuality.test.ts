import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inYourMetro, rankCandidates, researchEvent, venueMatches, type DetailFinder } from '../src/server/events/details.ts';
import { newEvent } from '../src/server/events/service.ts';
import type { DetailCandidate } from '../src/server/events/types.ts';
import { fakeFetcher } from './fakes.ts';

// Stage 5.1: candidates at the venue you typed rank first, then more sources, then earlier date.
const NOW = new Date('2026-11-18T12:00:00Z');
const fetcher = fakeFetcher({}).fetcher;

const cand = (over: Partial<DetailCandidate>, sourceCount = 1): DetailCandidate => ({
  id: `c-${over.venue ?? 'none'}-${over.startDate ?? 'nodate'}-${sourceCount}`,
  name: 'Gryffin',
  venue: 'Greek Theatre',
  city: 'Los Angeles',
  sources: Array.from({ length: sourceCount }, (_, i) => ({
    sourceType: 'ticketmaster' as const,
    sourceUrl: `https://x.example/${i}`,
    fields: ['startDate', 'venue', 'city'] as DetailCandidate['sources'][number]['fields'],
  })),
  ...over,
});

test('venueMatches: one name contains the other; empty or missing never matches', () => {
  assert.equal(venueMatches('The Hollywood Bowl', 'Hollywood Bowl'), true);
  assert.equal(venueMatches('Greek Theatre', 'Hollywood Bowl'), false);
  assert.equal(venueMatches(undefined, 'Hollywood Bowl'), false);
  assert.equal(venueMatches('Hollywood Bowl', undefined), false);
  assert.equal(venueMatches('', 'Hollywood Bowl'), false);
});

test('rankCandidates: a one-source candidate at the typed venue ranks above a two-source one elsewhere', () => {
  const atTyped = cand({ venue: 'Hollywood Bowl', startDate: '2024-09-01' }, 1);
  const elsewhere = cand({ venue: 'Greek Theatre', startDate: '2024-09-02' }, 2);
  const ranked = rankCandidates([elsewhere, atTyped], 'Hollywood Bowl');
  assert.equal(ranked[0], atTyped);
});

test('rankCandidates: with no venue typed, the two-source candidate ranks first', () => {
  const one = cand({ venue: 'Hollywood Bowl', startDate: '2024-09-01' }, 1);
  const two = cand({ venue: 'Greek Theatre', startDate: '2024-09-02' }, 2);
  assert.equal(rankCandidates([one, two])[0], two);
});

test('rankCandidates: equal sources sort by the earlier date', () => {
  const late = cand({ venue: 'Greek Theatre', startDate: '2024-10-05' }, 1);
  const early = cand({ venue: 'Greek Theatre', startDate: '2024-09-01' }, 1);
  assert.equal(rankCandidates([late, early])[0], early);
});

test('rankCandidates: a missing date sorts last', () => {
  const undated = cand({ venue: 'Greek Theatre', startDate: undefined }, 1);
  const dated = cand({ venue: 'Greek Theatre', startDate: '2030-01-01' }, 1);
  assert.equal(rankCandidates([undated, dated])[0], dated);
});

test('rankCandidates returns a new array and leaves the input order alone', () => {
  const a = cand({ venue: 'Greek Theatre', startDate: '2024-10-05' }, 1);
  const b = cand({ venue: 'Greek Theatre', startDate: '2024-09-01' }, 1);
  const input = [a, b];
  const out = rankCandidates(input);
  assert.notEqual(out, input);
  assert.deepEqual(input, [a, b]);
});

test('researchEvent: a year-only event lists the candidate at the typed venue first', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({
    id: 'ticketmaster',
    enabled: () => true,
    find: async () => cands,
  });
  const ev = { ...newEvent('Gryffin 2024', NOW), venue: 'Hollywood Bowl', city: 'Los Angeles' };
  const greek = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-06-01', name: 'Gryffin' }, 1);
  const bowl = cand({ venue: 'Hollywood Bowl', city: 'Los Angeles', startDate: '2024-08-15', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([greek, bowl])], fetcher, NOW);
  assert.equal(out.details.status, 'choose');
  assert.equal(out.details.candidates[0].venue, 'Hollywood Bowl');
  assert.equal(out.details.candidates.length, 2);
});

// Stage 5.2: the same-artist guardrail on auto-fill.
const setlistSource = (c: DetailCandidate): DetailCandidate => ({
  ...c,
  sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/x', fields: ['startDate', 'venue', 'city'] }],
});

test('inYourMetro: no typed city is always inside', () => {
  assert.equal(inYourMetro(cand({ city: 'Chicago' }), undefined), true);
  assert.equal(inYourMetro(cand({ city: 'Chicago' }), ''), true);
});

test('inYourMetro: the same bare city is inside, whatever the typed state', () => {
  assert.equal(inYourMetro(cand({ city: 'Los Angeles' }), 'Los Angeles, CA'), true);
  assert.equal(inYourMetro(cand({ city: 'Los Angeles, CA' }), 'Los Angeles'), true);
});

test('inYourMetro: another city from ticketmaster is outside', () => {
  assert.equal(inYourMetro(cand({ city: 'Chicago' }), 'Los Angeles, CA'), false);
});

test('inYourMetro: another city from setlist.fm is inside (the finder already applied the radius)', () => {
  assert.equal(inYourMetro(setlistSource(cand({ city: 'Chicago' })), 'Los Angeles, CA'), true);
});

test('inYourMetro: a candidate with no city is inside', () => {
  assert.equal(inYourMetro(cand({ city: undefined }), 'Los Angeles, CA'), true);
});

test('researchEvent: two same-act shows in your metro on the date are not auto-filled', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({
    id: 'ticketmaster',
    enabled: () => true,
    find: async () => cands,
  });
  const ev = { ...newEvent('Gryffin', NOW), startDate: '2024-10-05', year: 2024, city: 'Los Angeles' };
  const greek = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-10-05', name: 'Gryffin' }, 2);
  const bowl = cand({ venue: 'Hollywood Bowl', city: 'Los Angeles', startDate: '2024-10-06', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([greek, bowl])], fetcher, NOW);
  assert.equal(out.details.status, 'choose');
  assert.ok(out.details.notes.some((n) => n.startsWith('guardrail:')));
  assert.ok(!out.venue);
});

test('researchEvent: with a typed venue, the one same-act show at that venue on the date is auto-filled', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({
    id: 'ticketmaster',
    enabled: () => true,
    find: async () => cands,
  });
  const ev = { ...newEvent('Gryffin', NOW), startDate: '2024-10-05', year: 2024, venue: 'Hollywood Bowl', city: 'Los Angeles' };
  const greek = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-10-06', name: 'Gryffin' }, 2);
  const bowl = cand({ venue: 'Hollywood Bowl', city: 'Los Angeles', startDate: '2024-10-05', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([greek, bowl])], fetcher, NOW);
  assert.equal(out.details.status, 'matched');
  assert.equal(out.details.candidates[0].venue, 'Hollywood Bowl');
});

test('researchEvent: a same-act show in another city does not stop the auto-fill', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({
    id: 'ticketmaster',
    enabled: () => true,
    find: async () => cands,
  });
  const ev = { ...newEvent('Gryffin', NOW), startDate: '2024-10-05', year: 2024, city: 'Los Angeles' };
  const la = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-10-05', name: 'Gryffin' }, 1);
  const chicago = cand({ venue: 'Metro', city: 'Chicago', startDate: '2024-10-06', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([la, chicago])], fetcher, NOW);
  assert.equal(out.details.status, 'matched');
  assert.equal(out.details.candidates[0].city, 'Los Angeles');
});

test('researchEvent: a single candidate covering the date is still auto-filled', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({
    id: 'ticketmaster',
    enabled: () => true,
    find: async () => cands,
  });
  const ev = { ...newEvent('Gryffin', NOW), startDate: '2024-10-05', year: 2024, city: 'Los Angeles' };
  const greek = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-10-05', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([greek])], fetcher, NOW);
  assert.equal(out.details.status, 'matched');
  assert.equal(out.venue, 'Greek Theatre');
});

test('researchEvent: two nights at the same venue keep the usual rule (nothing wrong to fill)', async () => {
  const finderFor = (cands: DetailCandidate[]): DetailFinder => ({ id: 'ticketmaster', enabled: () => true, find: async () => cands });
  const ev = { ...newEvent('Gryffin', NOW), startDate: '2024-10-05', year: 2024, city: 'Los Angeles' };
  const night1 = cand({ venue: 'Greek Theatre', city: 'Los Angeles', startDate: '2024-10-05', name: 'Gryffin' }, 1);
  const night2 = cand({ venue: 'The Greek Theatre', city: 'Los Angeles', startDate: '2024-10-06', name: 'Gryffin' }, 1);
  const out = await researchEvent(ev, [finderFor([night1, night2])], fetcher, NOW);
  assert.equal(out.details.status, 'matched');
  assert.equal(out.details.candidates[0].startDate, '2024-10-05');
  assert.ok(!out.details.notes.some((n) => n.startsWith('guardrail:')));
});
