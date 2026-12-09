// Match plan for festival groups: organizer, brand and festival series, before anything is created
// (docs/specs/festivals-import.md, "Matching" items 1-3 and "Fill empty only, and conflicts").
// Pure: no I/O, no writes. The caller reads the shared tables and passes them in as plain arrays.
// Ambiguous matches (two or more records) are returned as ambiguous and never picked.
// Edition matching is a separate step.

import { normalizeName } from '../lineup/normalizeName.ts';
import { seriesSlugFor } from '../lineup/text.ts';
import type { FestivalGroup } from './group.ts';

export type OrganizationInput = { id: string; name: string; aliases: string[] };

export type BrandInput = {
  id: string;
  name: string;
  // normalizeName(name) as stored. Computed from name when absent.
  nameKey?: string;
  aliases: string[];
  organizationId: string | null;
};

export type SeriesInput = {
  slug: string;
  name: string;
  kind?: 'festival' | 'tour';
  aliases: string[];
  brandId: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
};

export type FestivalCatalog = {
  organizations: OrganizationInput[];
  brands: BrandInput[];
  series: SeriesInput[];
};

// An existing record by id, or a record to create under the name as typed in the file (first spelling wins).
export type ResolvedRef = { kind: 'existing'; id: string } | { kind: 'new'; name: string };

export type EntityMatch = ResolvedRef | { kind: 'ambiguous'; ids: string[] };

export type SeriesMatch =
  | { kind: 'existing'; slug: string }
  | { kind: 'new'; name: string }
  | { kind: 'ambiguous'; slugs: string[] };

// Only empty fields on a matched record are filled. Nothing is overwritten here.
export type FestivalFill =
  | { kind: 'series_brand'; slug: string; brand: ResolvedRef }
  | { kind: 'series_field'; slug: string; field: 'city' | 'region' | 'country'; value: string }
  | { kind: 'series_aliases'; slug: string; aliases: string[] }
  | { kind: 'brand_organizer'; brandId: string; organizer: ResolvedRef };

// Archive value kept by default; the file value is shown beside it and can be ticked.
export type FestivalConflict =
  | { kind: 'series_brand'; slug: string; archiveBrandId: string; fileBrand: ResolvedRef }
  | { kind: 'brand_organizer'; brandId: string; archiveOrganizationId: string; fileOrganizer: ResolvedRef };

export type FestivalGroupPlan = {
  groupKey: string;
  // null when the file leaves the value blank, or when the group has a brand or organizer conflict (group value null).
  organizer: EntityMatch | null;
  brand: EntityMatch | null;
  series: SeriesMatch | null;
  fills: FestivalFill[];
  conflicts: FestivalConflict[];
};

export type NewBrand = { name: string; organizer: ResolvedRef | null };

export type FestivalMatchPlan = {
  groups: FestivalGroupPlan[];
  // Deduplicated across groups: one entry per normalized name, spelling of the first group.
  newOrganizations: string[];
  // Deduplicated across groups. organizer is null when the groups that name this brand disagree.
  newBrands: NewBrand[];
};

function blank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === '';
}

function toMatch(ids: string[], name: string): EntityMatch {
  const found = [...new Set(ids)];
  if (found.length === 0) return { kind: 'new', name };
  if (found.length === 1) return { kind: 'existing', id: found[0] };
  return { kind: 'ambiguous', ids: found };
}

function findOrganizer(catalog: FestivalCatalog, name: string): EntityMatch | null {
  const key = normalizeName(name);
  if (!key) return null;
  const ids = catalog.organizations
    .filter((o) => normalizeName(o.name) === key || o.aliases.some((a) => normalizeName(a) === key))
    .map((o) => o.id);
  return toMatch(ids, name);
}

function findBrand(catalog: FestivalCatalog, name: string): EntityMatch | null {
  const key = normalizeName(name);
  if (!key) return null;
  const ids = catalog.brands
    .filter((b) => (b.nameKey ?? normalizeName(b.name)) === key || b.aliases.some((a) => normalizeName(a) === key))
    .map((b) => b.id);
  return toMatch(ids, name);
}

// Festival series only (a series with no kind counts as a festival, as the store reads it). Same normalized city
// wins; a series with no city is matched only when no series in that city fits, and then gets the city filled.
// Matched by name, alias, or the festival's series slug.
function findSeries(catalog: FestivalCatalog, group: FestivalGroup): SeriesMatch | null {
  const nameKey = normalizeName(group.festivalName);
  if (!nameKey) return null;
  const city = normalizeName(group.city);
  const slug = seriesSlugFor(group.festivalName);
  const named = catalog.series.filter(
    (s) =>
      s.kind !== 'tour' &&
      (normalizeName(s.name) === nameKey || s.aliases.some((a) => normalizeName(a) === nameKey) || s.slug === slug),
  );
  const sameCity = city ? named.filter((s) => normalizeName(s.city ?? '') === city) : [];
  const hits = sameCity.length > 0 || !city ? sameCity : named.filter((s) => blank(s.city));
  const slugs = [...new Set(hits.map((s) => s.slug))];
  if (slugs.length === 0) return { kind: 'new', name: group.festivalName };
  if (slugs.length === 1) return { kind: 'existing', slug: slugs[0] };
  return { kind: 'ambiguous', slugs };
}

function resolvedOrNull(match: EntityMatch | null): ResolvedRef | null {
  return match === null || match.kind === 'ambiguous' ? null : match;
}

function refKey(ref: ResolvedRef | null): string {
  if (!ref) return '';
  return ref.kind === 'existing' ? `id:${ref.id}` : `name:${normalizeName(ref.name)}`;
}

// The first spelling seen for a normalized new name, so two groups naming it produce one record.
function canonicalNew(names: Map<string, string>, name: string): string {
  const key = normalizeName(name);
  const seen = names.get(key);
  if (seen !== undefined) return seen;
  names.set(key, name);
  return name;
}

export function planFestivalMatches(groups: FestivalGroup[], catalog: FestivalCatalog): FestivalMatchPlan {
  const orgById = new Map(catalog.organizations.map((o) => [o.id, o]));
  const brandById = new Map(catalog.brands.map((b) => [b.id, b]));
  const seriesBySlug = new Map(catalog.series.map((s) => [s.slug, s]));

  const newOrgNames = new Map<string, string>();
  const newBrandNames = new Map<string, string>();
  const newBrandOrganizers = new Map<string, (ResolvedRef | null)[]>();
  const seenFills = new Set<string>();
  const seenConflicts = new Set<string>();

  const plans: FestivalGroupPlan[] = groups.map((group) => {
    // Organizer: resolved first, so a brand can reference it.
    const orgMatch = group.organizer ? findOrganizer(catalog, group.organizer) : null;
    let organizer: EntityMatch | null = orgMatch;
    if (orgMatch?.kind === 'new') organizer = { kind: 'new', name: canonicalNew(newOrgNames, orgMatch.name) };
    const organizerRef = resolvedOrNull(organizer);

    // Brand: none when the group value is null (blank, or a brand_conflict warning).
    const brandMatch = group.brand ? findBrand(catalog, group.brand) : null;
    let brand: EntityMatch | null = brandMatch;
    if (brandMatch?.kind === 'new') {
      brand = { kind: 'new', name: canonicalNew(newBrandNames, brandMatch.name) };
      const list = newBrandOrganizers.get(normalizeName(brandMatch.name)) ?? [];
      list.push(organizerRef);
      newBrandOrganizers.set(normalizeName(brandMatch.name), list);
    }
    const brandRef = resolvedOrNull(brand);

    const fills: FestivalFill[] = [];
    const conflicts: FestivalConflict[] = [];
    const addFill = (fill: FestivalFill, key: string) => {
      if (!seenFills.has(key)) {
        seenFills.add(key);
        fills.push(fill);
      }
    };
    const addConflict = (conflict: FestivalConflict, key: string) => {
      if (!seenConflicts.has(key)) {
        seenConflicts.add(key);
        conflicts.push(conflict);
      }
    };

    // Brand organizer: fill when empty, conflict when a different organization is on the archive brand.
    if (brandRef?.kind === 'existing' && organizerRef) {
      const record = brandById.get(brandRef.id);
      if (record) {
        if (record.organizationId === null) {
          addFill(
            { kind: 'brand_organizer', brandId: record.id, organizer: organizerRef },
            `brand_organizer|${record.id}|${refKey(organizerRef)}`,
          );
        } else if (!(organizerRef.kind === 'existing' && organizerRef.id === record.organizationId)) {
          addConflict(
            { kind: 'brand_organizer', brandId: record.id, archiveOrganizationId: record.organizationId, fileOrganizer: organizerRef },
            `brand_organizer|${record.id}|${refKey(organizerRef)}`,
          );
        }
      }
    }

    // Series: fills and conflicts only for an existing festival series.
    const series = findSeries(catalog, group);
    let seriesRecord: SeriesInput | undefined;
    if (series?.kind === 'existing') seriesRecord = seriesBySlug.get(series.slug);
    if (seriesRecord) {
      const slug = seriesRecord.slug;
      if (brandRef) {
        if (seriesRecord.brandId === null) {
          addFill({ kind: 'series_brand', slug, brand: brandRef }, `series_brand|${slug}`);
        } else if (!(brandRef.kind === 'existing' && brandRef.id === seriesRecord.brandId)) {
          addConflict(
            { kind: 'series_brand', slug, archiveBrandId: seriesRecord.brandId, fileBrand: brandRef },
            `series_brand|${slug}|${refKey(brandRef)}`,
          );
        }
      }
      if (blank(seriesRecord.city) && !blank(group.city)) {
        addFill({ kind: 'series_field', slug, field: 'city', value: group.city }, `series_field|${slug}|city`);
      }
      if (blank(seriesRecord.region) && !blank(group.region)) {
        addFill({ kind: 'series_field', slug, field: 'region', value: group.region }, `series_field|${slug}|region`);
      }
      if (blank(seriesRecord.country) && !blank(group.country)) {
        addFill({ kind: 'series_field', slug, field: 'country', value: group.country }, `series_field|${slug}|country`);
      }
      const known = new Set([seriesRecord.name, ...seriesRecord.aliases].map((n) => normalizeName(n)));
      if (!blank(group.festivalName) && !known.has(normalizeName(group.festivalName))) {
        addFill(
          { kind: 'series_aliases', slug, aliases: [group.festivalName] },
          `series_aliases|${slug}|${normalizeName(group.festivalName)}`,
        );
      }
    }

    return {
      groupKey: group.key,
      organizer,
      brand,
      series,
      fills,
      conflicts,
    };
  });

  const newBrands: NewBrand[] = [...newBrandNames].map(([key, name]) => {
    const refs = newBrandOrganizers.get(key) ?? [];
    const first = refs[0] ?? null;
    const agreed = refs.every((ref) => refKey(ref) === refKey(first));
    return { name, organizer: agreed ? first : null };
  });

  return {
    groups: plans,
    newOrganizations: [...newOrgNames.values()],
    newBrands,
  };
}
