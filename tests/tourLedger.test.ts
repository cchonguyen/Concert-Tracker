import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ledgerBadges, tourLedgerYears } from '../src/components/tourLedgerRows.ts';
import type { CanonicalEditionSummary } from '../src/server/entities/canonicalManage.ts';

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
