// Rows for the tour ledger in a tour series' detail (docs/specs/tour-ingestion-v1.md, Feature 3). Pure: no React.
import type { CanonicalEditionSummary } from '../server/entities/canonicalManage';

export interface LedgerYear {
  year: number;
  rows: CanonicalEditionSummary[];
}

// Nights in date order, grouped by year. Undated nights sort last within their year.
// Legs are not stored on an edition yet, so the ledger groups by year (see the slice notes).
export function tourLedgerYears(editions: CanonicalEditionSummary[]): LedgerYear[] {
  const sorted = [...editions].sort(
    (a, b) => (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999') || a.name.localeCompare(b.name),
  );
  const byYear = new Map<number, CanonicalEditionSummary[]>();
  for (const e of sorted) {
    const list = byYear.get(e.year) ?? [];
    list.push(e);
    byYear.set(e.year, list);
  }
  return [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, rows]) => ({ year, rows }));
}

// Badges a night shows in the ledger. Only facts that are missing are flagged; nothing is guessed.
export function ledgerBadges(e: Pick<CanonicalEditionSummary, 'city' | 'startDate'>): string[] {
  const out: string[] = [];
  if (!e.city) out.push('Missing city');
  if (!e.startDate) out.push('Missing date');
  return out;
}
