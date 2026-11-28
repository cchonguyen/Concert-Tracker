import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ledgerBadges, tourLedgerYears } from '../src/components/tourLedgerRows.ts';
import type { CanonicalEditionSummary } from '../src/server/entities/canonicalManage.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { isMissingNightPayload, missingNightEdition } from '../src/server/tours/missingNight.ts';
import { missingNightLine } from '../src/services/adminInbox.ts';
import type { Edition } from '../src/server/lineup/types.ts';

function night(over: Partial<CanonicalEditionSummary>): CanonicalEditionSummary {
  return {
    id: 'ed', key: 'k', seriesSlug: 's', seriesName: 'Tour', seriesBrand: null, seriesKind: 'tour', seriesCity: null,
    seriesRegion: null, seriesCountry: null, year: 2026, name: 'Night', startDate: '2026-10-03', endDate: null,
    venue: 'Shrine', city: 'Los Angeles', region: null, country: null, status: 'provisional', weekends: [],
    performanceCount: 1, ...over,
  } as CanonicalEditionSummary;
}

test('nights are grouped by year and sorted by date, undated last', () => {
  const groups = tourLedgerYears([
    night({ id: 'c', startDate: null, year: 2026 }),
    night({ id: 'b', startDate: '2026-11-01', year: 2026 }),
    night({ id: 'a', startDate: '2025-06-01', year: 2025 }),
    night({ id: 'd', startDate: '2026-10-03', year: 2026 }),
  ]);
  assert.deepEqual(groups.map((g) => g.year), [2025, 2026]);
  assert.deepEqual(groups[1].rows.map((r) => r.id), ['d', 'b', 'c']);
});

test('the ledger flags only what is missing, and guesses nothing', () => {
  assert.deepEqual(ledgerBadges({ city: 'Chicago', startDate: '2026-10-03' }), []);
  assert.deepEqual(ledgerBadges({ city: null, startDate: '2026-10-03' }), ['Missing city']);
  assert.deepEqual(ledgerBadges({ city: 'Dublin', startDate: null }), ['Missing date']);
});

// A festival placeholder on a tour, linked to a festival edition by the owner (docs/specs/tour-ingestion-v1.md, Feature 3).
test('an open placeholder links once to a festival edition outside the tour', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'tour-ledger-')));
  const festival: Edition = {
    id: 'ed-zedd-2024',
    key: 'zedd-in-the-park/2024-09-06',
    seriesSlug: 'zedd-in-the-park',
    seriesKind: 'festival',
    year: 2024,
    name: 'Zedd in the Park 2024',
    startDate: '2024-09-06',
    endDate: '2024-09-07',
    venue: 'Los Angeles State Historic Park',
    city: 'Los Angeles',
    status: 'verified',
    updatedAt: '2026-01-01T00:00:00.000Z',
    performances: [],
  };
  await store.upsertEdition(festival);
  const placeholder = {
    id: 'link-zedd',
    series_slug: 'zedd-telos-tour',
    edition_id: null,
    stop_type: 'festival_slot',
    leg_name: null,
    weekends: [],
    placeholder_date: '2026-09-06',
    placeholder_end_date: null,
    placeholder_event_name: 'Zedd in the Park',
    placeholder_city: 'Los Angeles',
    placeholder_region: null,
    placeholder_country: 'US',
    placeholder_key: 'zedd in the park|2026-09-06',
    status: 'scheduled',
    source_url: null,
    notes: null,
    needs_location_review: false,
    import_batch_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  await store.commitTourBatch({ links: [placeholder as never] });
  assert.equal((await store.listTourLinks('zedd-telos-tour')).filter((l) => !l.edition_id).length, 1);

  const linked = await store.linkTourPlaceholder('link-zedd', 'ed-zedd-2024');
  assert.equal(linked.edition_id, 'ed-zedd-2024');
  await assert.rejects(store.linkTourPlaceholder('link-zedd', 'ed-zedd-2024'), /already linked|not an open placeholder/);
});

// A missing-night report (docs/specs/tour-ingestion-v1.md, Feature 3): the owner adds the night to the tour, or as its own show.
test('a missing-night report becomes a provisional edition, on the tour or as its own show', () => {
  const payload = { seriesSlug: 'max-styler-2026-world-tour', date: '2026-10-04', venueText: 'Shrine Expo Hall' };
  assert.equal(isMissingNightPayload(payload), true);
  assert.equal(isMissingNightPayload({ ...payload, date: 'Oct 4' }), false, 'a report needs an exact date');
  const now = new Date('2026-11-28T22:00:00Z');
  const tour = missingNightEdition({ payload, mode: 'tour', name: 'Max Styler at Shrine', id: 'ed-n1', now });
  assert.equal(tour.status, 'provisional');
  assert.equal(tour.seriesSlug, 'max-styler-2026-world-tour');
  assert.equal(tour.seriesKind, 'tour');
  assert.equal(tour.startDate, '2026-10-04');
  assert.equal(tour.venue, 'Shrine Expo Hall');
  const own = missingNightEdition({ payload, mode: 'own', name: 'Max Styler at Shrine', id: 'ed-n2', now });
  assert.equal(own.seriesSlug, undefined, 'its own show is outside the tour');
  assert.equal(own.seriesKind, undefined);
});

test('the inbox line names the series, date and venue, and nothing personal', () => {
  const line = missingNightLine({ id: 'r1', kind: 'tour_stop', status: 'open', payload: { seriesSlug: 'max-styler-2026-world-tour', date: '2026-10-04', venueText: 'Shrine' }, createdAt: '2026-11-28' } as never);
  assert.equal(line, 'max styler 2026 world tour · 2026-10-04 · Shrine');
});
