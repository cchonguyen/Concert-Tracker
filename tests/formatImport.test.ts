import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { acceptFormatSuggestion, planQuoteItems, quoteBacksValue } from '../src/server/events/formatImport.ts';
import { mapOldNote, planOldNotes } from '../src/shared/formatNotes.ts';
import type { Edition, ReviewQueueItem } from '../src/server/lineup/types.ts';

const edition = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed-1',
  key: 'night/2025',
  year: 2025,
  name: 'Night',
  startDate: '2025-03-01',
  status: 'verified',
  performances: [],
  updatedAt: '2025-03-02T00:00:00Z',
  ...over,
});

const row = (value: string, quote: string, editionId = 'ed-1') => ({ editionId, value, quote, sourceUrl: 'https://example.com/page' });

test('old notes: type words to Format, Free and No Phones to house rules, setting words left out', () => {
  assert.deepEqual(mapOldNote('Warehouse party'), { format: 'warehouse', houseRules: [], dropped: [] });
  assert.deepEqual(mapOldNote('Convention'), { format: 'convention', houseRules: [], dropped: [] });
  assert.deepEqual(mapOldNote('Cruise'), { format: 'boat', houseRules: [], dropped: [] });
  assert.deepEqual(mapOldNote('Free, Indoor'), { houseRules: ['free'], dropped: ['Indoor'] });
  assert.deepEqual(mapOldNote('No Phones'), { houseRules: ['no_phones'], dropped: [] });
  assert.deepEqual(mapOldNote('Outdoor, Rooftop'), { houseRules: [], dropped: ['Outdoor', 'Rooftop'] });
  assert.deepEqual(mapOldNote('Residency'), { houseRules: [], dropped: ['Residency'] });
});

test('old-note plan skips unlinked events, set Formats and notes with nothing to write', () => {
  const rows = planOldNotes([
    { id: 'a', name: 'A', format: 'Warehouse party', editionId: 'e1' },
    { id: 'b', name: 'B', format: 'Indoor', editionId: 'e2' },
    { id: 'c', name: 'C', format: 'Convention', editionId: 'e3', editionFormat: 'festival' },
    { id: 'd', name: 'D', format: 'Free', editionId: 'e4', editionHouseRules: ['age_21'] },
    { id: 'e', name: 'E', format: 'Free' },
  ]);
  assert.deepEqual(rows.map((r) => [r.editionId, r.format, r.houseRules]), [
    ['e1', 'warehouse', []],
    ['e4', undefined, ['age_21', 'free']],
  ]);
});

test('a quote must say the value it backs', () => {
  assert.ok(quoteBacksValue('Concert', 'the group would hold concerts throughout Asia'));
  assert.ok(quoteBacksValue('18+', 'This event is 18+ with valid ID'));
  assert.ok(quoteBacksValue('Arena or stadium show', 'live at the stadium on Friday'));
  assert.ok(!quoteBacksValue('Festival', 'a night of house music'));
  assert.ok(quoteBacksValue('21+', 'Must be 21 years of age or older with a valid ID'));
  assert.ok(quoteBacksValue('18+', 'Guests 18 and over welcome'));
  assert.ok(!quoteBacksValue('21+', 'Doors at 9, 18 and over'));
});

test('quote rows become one review item per edition and value, with reasons for the rest', () => {
  const eds = new Map([['ed-1', edition({ houseRules: ['age_21'] })]]);
  const open = [{ id: 'r1', kind: 'format_suggestion', editionId: 'ed-1', status: 'open', payload: { format: 'concert' }, createdAt: '' } as unknown as ReviewQueueItem];
  const { items, skipped } = planQuoteItems(
    [
      row('Festival', 'the festival returns'),
      row('Festival', 'festival weekend'),
      row('Concert', 'a concert'),
      row('21+', 'Ages 21+'),
      row('Free', 'FREE entry'),
      row('Pool party', 'a night of house'),
      row('Silent movie', 'silent movie'),
      row('Festival', 'festival', 'nope'),
    ],
    eds,
    open,
  );
  assert.deepEqual(items.map((i) => [i.payload.format, i.payload.houseRules]), [['festival', null], [null, ['free']]]);
  assert.equal(items[0].payload.by, 'quote');
  assert.deepEqual(skipped.map((s) => s.why), ['already waiting', 'already waiting', 'already set', 'the quote does not say it', 'not a listed Format or house rule', 'edition not found']);
});

test('accepting writes the Format with its quote and adds house rules without removing any', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'format-import-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: edition({ houseRules: ['age_21'] }), actor: 'owner', reason: 'create' });
    const item = (payload: Record<string, unknown>) => ({ id: 'x', kind: 'format_suggestion', editionId: 'ed-1', status: 'open', payload, createdAt: '' }) as unknown as ReviewQueueItem;
    const a = await acceptFormatSuggestion(store, item({ format: 'festival', houseRules: null, by: 'quote', quote: 'the festival returns', url: 'https://example.com' }));
    assert.equal(a.edition.format, 'festival');
    assert.equal(a.edition.formatReason?.by, 'quote');
    assert.equal(a.edition.formatReason?.quote, 'the festival returns');
    assert.ok(a.changeId);
    const b = await acceptFormatSuggestion(store, item({ format: null, houseRules: ['free'], by: 'quote', quote: 'free entry' }));
    assert.equal(b.edition.format, 'festival');
    assert.deepEqual(b.edition.houseRules, ['age_21', 'free']);
    const stored = await store.getEdition('ed-1');
    assert.deepEqual(stored?.houseRules, ['age_21', 'free']);
    await assert.rejects(acceptFormatSuggestion(store, item({ format: 'not-a-format' })));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('quotes must say the value as a whole word', () => {
  assert.equal(quoteBacksValue('Underground rave', 'A brave new lineup for the season'), false);
  assert.equal(quoteBacksValue('Free', 'A carefree summer night'), false);
  assert.equal(quoteBacksValue('Underground rave', 'An all-night rave under the bridge'), true);
  assert.equal(quoteBacksValue('Free', 'Entry is free before 11'), true);
});

test('accepting a member\'s house-rule proposal sets their list, an empty one included; a quote adds its rule', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'format-accept-member-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: edition({ houseRules: ['age_21'] }), actor: 'owner', reason: 'create' });
    const item = (payload: Record<string, unknown>) => ({ id: 'i', kind: 'format_suggestion', editionId: 'ed-1', payload, status: 'open', createdAt: '' }) as ReviewQueueItem;
    const cleared = await acceptFormatSuggestion(store, item({ format: null, houseRules: [], by: 'member' }));
    assert.equal(cleared.edition.houseRules ?? null, null);
    const set = await acceptFormatSuggestion(store, item({ format: null, houseRules: ['free'], by: 'member' }));
    assert.deepEqual(set.edition.houseRules, ['free']);
    const added = await acceptFormatSuggestion(store, item({ format: null, houseRules: ['no_phones'], by: 'quote', quote: 'No phones on the floor', url: 'https://x.test' }));
    assert.deepEqual(added.edition.houseRules, ['free', 'no_phones']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
