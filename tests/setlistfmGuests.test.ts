import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setlistGuests } from '../src/server/lineup/adapters/setlistfm.ts';
import { mergeLineup } from '../src/server/lineup/merge.ts';
import type { PerformerClaim } from '../src/server/lineup/types.ts';

// Slice 76.8: setlist.fm names a guest per song ("with"). Only the names are read; song titles are never kept.
const setlist = {
  url: 'https://www.setlist.fm/setlist/madeon/2024/x.html',
  artist: { name: 'Madeon' },
  sets: {
    set: [
      { song: [{ name: 'Shelter', with: { name: 'Porter Robinson' } } as any, { name: 'Pop Culture' }] },
      { song: [{ name: 'Language', with: { name: 'porter robinson' } } as any, { name: 'Icarus', with: { name: 'Madeon' } } as any] },
    ],
  },
};

test('setlistGuests: once per guest, never the host, no song names', () => {
  assert.deepEqual(setlistGuests(setlist), ['Porter Robinson']);
  assert.deepEqual(setlistGuests({ artist: { name: 'X' } }), []);
});

const claim = (over: Partial<PerformerClaim>): PerformerClaim => ({
  id: 'c', jobId: 'j', documentId: 'd', sourceType: 'setlistfm', sourceUrl: setlist.url, name: 'Madeon', quotedSpan: 'Madeon',
  evidence: 'performed', extractor: 'setlistfm', extractorVersion: 'setlistfm@1', createdAt: '2026-12-15T00:00:00.000Z', ...over,
});

test('merge: setlist.fm guests become verified guests on the act, sourced to the setlist, placeholders dropped', () => {
  const lineup = mergeLineup({
    input: { eventName: 'Second Sky', year: 2024 } as any,
    editionKey: 'second-sky/2024',
    seriesSlug: 'second-sky',
    facts: {},
    claims: [
      claim({ guests: ['Porter Robinson', 'Special Guest'] }),
      claim({ id: 'p', sourceType: 'promoter', sourceUrl: 'https://p.test', guests: ['Should Not Count'] }),
    ],
    aliases: {},
    blocklist: [],
    stats: [],
  });
  const madeon = lineup.performers.find((p) => p.key === 'madeon')!;
  assert.deepEqual(madeon.guests?.map((g) => [g.artistKey, g.verification]), [['porter robinson', 'verified']]);
  assert.deepEqual(madeon.guests?.[0].sources.map((s) => [s.sourceType, s.sourceUrl, s.quotedSpan]), [['setlistfm', setlist.url, 'Porter Robinson']]);
});
