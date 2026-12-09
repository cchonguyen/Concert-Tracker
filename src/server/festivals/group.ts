// Groups festival rows (parseTourCsv festivals mode) by festival name + city (docs/specs/festivals-import.md, "Matching").
// Pure: no I/O, no model calls. Rows keep their file order and line numbers.
// Name matching uses normalizeName, the shared key helper. Conflicting brand or organizer values are reported
// as a group warning and the group value is left null, never picked silently.

import { normalizeName } from '../lineup/normalizeName.ts';
import type { TourRow } from '../tours/csv.ts';

export type FestivalGroupWarning =
  | { kind: 'brand_conflict'; values: string[] }
  | { kind: 'organizer_conflict'; values: string[] };

export type FestivalGroup = {
  key: string;
  festivalName: string;
  city: string;
  region: string;
  country: string;
  brand: string | null;
  // The organizer cell as typed (first spelling), and its organizers once split (splitOrganizers).
  organizer: string | null;
  organizers: string[];
  rows: TourRow[];
  warnings: FestivalGroupWarning[];
};

// The one value shared by the rows, or null with the conflicting values when they disagree.
function agreed(values: (string | null | undefined)[]): { value: string | null; distinct: string[] } {
  const distinct = [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))];
  return { value: distinct.length === 1 ? distinct[0] : null, distinct };
}

// One organizer cell into its organizers: "Tomorrowland & Insomniac" is two. Splits on "&", "/", " x " and " + ",
// never on " and ", which appears inside real names (Charlie, 2026-12-09). Runs on the typed text, before
// normalizeName, which turns "&" into "and". Trimmed, blanks dropped, one per normalized name, in file order.
export function splitOrganizers(cell: string | null | undefined): string[] {
  if (!cell) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of cell.split(/\s*&\s*|\s*\/\s*|\s*\+\s*|\s+[xX]\s+/)) {
    const name = part.trim().replace(/\s+/g, ' ');
    const key = normalizeName(name);
    if (!name || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

// The same organizers in any order and spelling give the same key.
const organizersKey = (cell: string): string => splitOrganizers(cell).map(normalizeName).sort().join('|');

// First non-blank value. Region and country are not checked for conflicts (only brand and organizer are).
function firstFilled(values: string[]): string {
  return values.find((v) => v !== '') ?? '';
}

export function groupFestivalRows(rows: TourRow[]): FestivalGroup[] {
  const byKey = new Map<string, TourRow[]>();
  for (const row of rows) {
    const key = `${normalizeName(row.tourName)}|${normalizeName(row.city)}`;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }

  const groups: FestivalGroup[] = [];
  for (const [key, members] of byKey) {
    const brand = agreed(members.map((r) => r.brand));
    // Cells naming the same organizers ("A & B", "B / A") agree; the first spelling is kept.
    const organizerKeys = agreed(members.map((r) => (r.organizer ? organizersKey(r.organizer) : null)));
    const organizer = {
      value: organizerKeys.value === null ? null : members.find((r) => r.organizer && organizersKey(r.organizer) === organizerKeys.value)?.organizer ?? null,
      distinct: [...new Set(members.map((r) => r.organizer).filter((v): v is string => typeof v === 'string' && v !== ''))],
    };
    const warnings: FestivalGroupWarning[] = [];
    if (brand.distinct.length > 1) warnings.push({ kind: 'brand_conflict', values: brand.distinct });
    if (organizerKeys.distinct.length > 1) warnings.push({ kind: 'organizer_conflict', values: organizer.distinct });

    groups.push({
      key,
      festivalName: members[0].tourName,
      city: members[0].city,
      region: firstFilled(members.map((r) => r.region)),
      country: firstFilled(members.map((r) => r.country)),
      brand: brand.value,
      organizer: organizer.value,
      organizers: splitOrganizers(organizer.value),
      rows: members,
      warnings,
    });
  }
  return groups;
}
