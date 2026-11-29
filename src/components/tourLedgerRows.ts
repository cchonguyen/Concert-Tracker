// Rows for the tour ledger in a tour series' detail (docs/specs/tour-ingestion-v1.md, Feature 3). Pure: no React.
import type { CanonicalEditionSummary } from '../server/entities/canonicalManage';
import type { TourLinkRow } from '../server/tours/types';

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

export interface LedgerLeg {
  leg: string | null;
  rows: CanonicalEditionSummary[];
}

// Within a year, nights grouped by the leg their tour link names (from the CSV's leg_name), in date order of each
// leg's first night. Nights with no leg come last, under no heading. Legs are only what the file said.
export function ledgerLegs(rows: CanonicalEditionSummary[], linkByEdition: Map<string, Pick<TourLinkRow, 'leg_name'>>): LedgerLeg[] {
  const byLeg = new Map<string, CanonicalEditionSummary[]>();
  const none: CanonicalEditionSummary[] = [];
  for (const r of rows) {
    const leg = linkByEdition.get(r.id)?.leg_name?.trim();
    if (!leg) none.push(r);
    else byLeg.set(leg, [...(byLeg.get(leg) ?? []), r]);
  }
  const out: LedgerLeg[] = [...byLeg.entries()].map(([leg, list]) => ({ leg, rows: list }));
  if (none.length > 0) out.push({ leg: null, rows: none });
  return out;
}

type LinkFacts = Pick<TourLinkRow, 'edition_id' | 'status' | 'source_url' | 'import_batch_id' | 'created_at'>;

// Badges from a night's tour link: Postponed or Cancelled as the file said; "Recycled link" when the same source URL
// is on another night at a different venue; "New from import" for nights the latest import added.
export function linkBadges(
  night: Pick<CanonicalEditionSummary, 'id' | 'venue'>,
  links: LinkFacts[],
  venueOf: (editionId: string) => string | null | undefined,
): string[] {
  const own = links.find((l) => l.edition_id === night.id);
  if (!own) return [];
  const out: string[] = [];
  if (own.status === 'postponed') out.push('Postponed');
  if (own.status === 'cancelled') out.push('Cancelled');
  const url = own.source_url?.trim();
  if (url && /^https?:/i.test(url)) {
    const here = (night.venue ?? '').trim().toLowerCase();
    const elsewhere = links.some(
      (l) => l.edition_id && l.edition_id !== night.id && l.source_url?.trim() === url && (venueOf(l.edition_id) ?? '').trim().toLowerCase() !== here,
    );
    if (elsewhere) out.push('Recycled link');
  }
  const latest = links.reduce<LinkFacts | null>((best, l) => (l.import_batch_id && (!best || l.created_at > best.created_at) ? l : best), null);
  if (latest && own.import_batch_id === latest.import_batch_id) out.push('New from import');
  return out;
}
