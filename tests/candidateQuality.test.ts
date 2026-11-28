import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankCandidates, researchEvent, venueMatches, type DetailFinder } from '../src/server/events/details.ts';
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
