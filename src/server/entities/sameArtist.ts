// "Same artist?" finder (docs/specs/artist-data-hygiene.md). Proposes pairs of catalog artists that may
// be one act; it never merges. The owner answers each pair in Manage: Merge, Split or Different.
import { normalizeName } from '../lineup/normalizeName';
import type { ArtistIdentity, ArtistPortrait } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { emptyStatusCounts, type ArtistCleanupFailedResolution, type ArtistCleanupReport, type ArtistCleanupRow } from './artistCleanupCsv';
import { ManageError } from './manage';

export type SameArtistKind = 'id_collision' | 'near_name' | 'x_name';

export type SameArtistCheck = {
  kind: SameArtistKind;
  // Sorted pair for near_name and id_collision; for x_name, the combined act then its halves.
  keys: string[];
  reason: string;
};

export type CatalogArtist = { key: string; name: string };

// Damerau-Levenshtein (optimal string alignment) distance, stopping early once it passes max.
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
  }
  return prev[b.length];
}

// How many edits two keys may differ by and still look like one name: none under 5 letters,
// one up to 11, two from 12. Spaces are ignored, so "good neighbours" meets "goodneighbours".
function allowedEdits(len: number): number {
  if (len < 5) return 0;
  return len < 12 ? 1 : 2;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ---- Different IDs never merge (Charlie, 2026-12-10) --------------------------
// Two artists that each hold a different, non-empty MusicBrainz ID or Spotify ID are different
// artists: no merge path joins them and the finder never proposes them. Same ID, or one side
// empty, may still merge.
export type ArtistIds = { mbid?: string; spotifyId?: string };

const idOf = (v: string | undefined | null) => (v ?? '').trim().toLowerCase();

export function differentIdsReason(a: ArtistIds | undefined, b: ArtistIds | undefined): string | null {
  const am = idOf(a?.mbid);
  const bm = idOf(b?.mbid);
  if (am && bm && am !== bm) return 'Each has its own MusicBrainz ID, so they are different artists.';
  const as = idOf(a?.spotifyId);
  const bs = idOf(b?.spotifyId);
  if (as && bs && as !== bs) return 'Each has its own Spotify ID, so they are different artists.';
  return null;
}

// The catalog's MusicBrainz ID wins; the picture record fills it when empty and carries the Spotify ID.
export function artistIdsByKey(artists: Pick<ArtistIdentity, 'key' | 'mbid'>[], portraits: Pick<ArtistPortrait, 'artistKey' | 'mbid' | 'spotifyId'>[]): Map<string, ArtistIds> {
  const out = new Map<string, ArtistIds>();
  for (const a of artists) out.set(a.key, { mbid: a.mbid || undefined });
  for (const p of portraits) {
    const cur = out.get(p.artistKey) ?? {};
    out.set(p.artistKey, { mbid: cur.mbid || p.mbid || undefined, spotifyId: p.spotifyId || undefined });
  }
  return out;
}

export async function loadArtistIds(store: LineupStore, keys: string[]): Promise<Map<string, ArtistIds>> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (!unique.length) return new Map();
  const [artists, portraits] = await Promise.all([store.getArtists(unique), store.getArtistPortraits(unique)]);
  return artistIdsByKey(artists, portraits);
}

// Throws 409 when the two artists hold different IDs. Every merge path calls this before it writes.
export async function assertMayMerge(store: LineupStore, fromKey: string, intoKey: string): Promise<void> {
  if (!fromKey || !intoKey || fromKey === intoKey) return;
  const ids = await loadArtistIds(store, [fromKey, intoKey]);
  const reason = differentIdsReason(ids.get(fromKey), ids.get(intoKey));
  if (reason) throw new ManageError(`These cannot be merged. ${reason}`, 409);
}

// The cleanup rows that would join two stored artists with different IDs: merge_duplicate and
// remap_set onto their target, and a rename onto a key another artist already holds.
// Resolves source and target the way canonical_artist_cleanup (0062) does.
export function blockedCleanupRows(
  rows: ArtistCleanupRow[],
  artists: Pick<ArtistIdentity, 'key' | 'name' | 'mbid'>[],
  ids: Map<string, ArtistIds>,
): ArtistCleanupFailedResolution[] {
  const byKey = new Map(artists.map((a) => [a.key, a]));
  const byMbid = new Map(artists.filter((a) => a.mbid).map((a) => [a.mbid as string, a]));
  const byName = new Map<string, Pick<ArtistIdentity, 'key' | 'name' | 'mbid'>>();
  for (const a of artists) if (!byName.has(a.name)) byName.set(a.name, a);
  const out: ArtistCleanupFailedResolution[] = [];
  for (const row of rows) {
    const mbid = row.mbid?.trim();
    const source = (mbid && byMbid.get(mbid)) || byKey.get(row.artistKey);
    if (!source) continue;
    let target: Pick<ArtistIdentity, 'key'> | undefined;
    if (row.status === 'merge_duplicate' || row.status === 'remap_set') {
      const ck = row.canonicalKey ?? '';
      if (ck.startsWith('mbid:')) target = byMbid.get(ck.slice(5));
      else if (ck.startsWith('artist:')) {
        const name = ck.slice(7);
        target = byName.get(name) ?? (row.canonicalTargetKey ? byKey.get(row.canonicalTargetKey) : undefined) ?? byKey.get(normalizeName(name));
      }
    } else if (row.status === 'rename' && row.canonicalNewKey && row.canonicalNewKey !== source.key) {
      target = byKey.get(row.canonicalNewKey);
    }
    if (!target || target.key === source.key) continue;
    const reason = differentIdsReason(ids.get(source.key), ids.get(target.key));
    if (reason) out.push({ line: row.line, artist: row.artist, status: row.status, targetKey: target.key, reason: `Not merged. ${reason}` });
  }
  return out;
}

// Runs an artist cleanup with the different-ID rows held back and listed as failed.
export async function runGuardedArtistCleanup(
  store: LineupStore,
  rows: ArtistCleanupRow[],
  opts: { dryRun: boolean; actor: string; reason: string },
): Promise<ArtistCleanupReport> {
  const merging = rows.some((r) => r.status === 'merge_duplicate' || r.status === 'remap_set' || r.status === 'rename');
  if (!merging) return store.runArtistCleanup(rows, opts);
  const artists = await store.listArtists();
  const portraits = await store.listArtistPortraits();
  const blocked = blockedCleanupRows(rows, artists, artistIdsByKey(artists, portraits));
  if (!blocked.length) return store.runArtistCleanup(rows, opts);
  const held = new Set(blocked.map((b) => b.line));
  const allowed = rows.filter((r) => !held.has(r.line));
  const report: ArtistCleanupReport = allowed.length
    ? await store.runArtistCleanup(allowed, opts)
    : {
        dryRun: opts.dryRun,
        counts: emptyStatusCounts(),
        totalRows: 0,
        performancesMigrated: 0,
        performancesDeduped: 0,
        newArtistsInserted: 0,
        parentStubsInserted: 0,
        ownerEventsUpdated: 0,
        failedResolutions: [],
        assertions: { remainingDeprecatedActive: 0, orphanedPerformances: 0, missingBlocklistEntries: 0 },
      };
  return { ...report, failedResolutions: [...blocked, ...(report.failedResolutions ?? [])] };
}

export function findSameArtistChecks(
  artists: CatalogArtist[],
  opts: { notSame?: Iterable<[string, string]>; idCollisions?: Iterable<[string, string]>; ids?: Map<string, ArtistIds> } = {},
): SameArtistCheck[] {
  const dismissed = new Set([...(opts.notSame ?? [])].map(([a, b]) => pairKey(a, b)));
  const keys = new Set(artists.map((a) => a.key));
  const ids = opts.ids ?? new Map<string, ArtistIds>(artists.map((a) => [a.key, { mbid: (a as { mbid?: string }).mbid }]));
  const out: SameArtistCheck[] = [];
  const seen = new Set<string>();
  const add = (kind: SameArtistKind, a: string, b: string, reason: string) => {
    const pk = pairKey(a, b);
    if (a === b || dismissed.has(pk) || seen.has(pk)) return;
    // Different IDs are different artists: never proposed as a merge.
    if (differentIdsReason(ids.get(a), ids.get(b))) return;
    seen.add(pk);
    out.push({ kind, keys: a < b ? [a, b] : [b, a], reason });
  };

  for (const [a, b] of opts.idCollisions ?? []) {
    if (keys.has(a) && keys.has(b)) add('id_collision', a, b, 'MusicBrainz gives both the same artist ID.');
  }

  // Near names: compare within buckets of the first letter, spaces removed.
  const squash = (k: string) => k.replace(/ /g, '');
  const buckets = new Map<string, string[]>();
  for (const k of keys) {
    const s = squash(k);
    if (!s) continue;
    const b = buckets.get(s[0]) ?? [];
    b.push(k);
    buckets.set(s[0], b);
  }
  for (const list of buckets.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = squash(list[i]);
        const b = squash(list[j]);
        const max = allowedEdits(Math.min(a.length, b.length));
        if (a === b || (max > 0 && editDistance(a, b, max) <= max)) {
          add('near_name', list[i], list[j], a === b ? 'Same letters, different spacing.' : 'Spelled almost the same.');
        }
      }
    }
  }

  // " x " names whose halves are also stored on their own: a group cut in half, or a b2b stored as one act.
  for (const k of keys) {
    const halves = k.split(' x ').map((h) => h.trim()).filter(Boolean);
    if (halves.length < 2) continue;
    const stored = halves.filter((h) => keys.has(normalizeName(h)));
    if (stored.length === 0) continue;
    const id = `${k}|x`;
    // "Different" on an x_name is stored as one pair per half, so it comes back only if a new half appears.
    if (stored.every((h) => dismissed.has(pairKey(k, h))) || seen.has(id)) continue;
    seen.add(id);
    out.push({ kind: 'x_name', keys: [k, ...stored], reason: 'Its parts are also stored as artists. One group, or two acts playing together?' });
  }
  return out;
}

export const sortedPair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

// The pairs one "Different" answer stores: the pair itself, or for an x_name the combined act with each half.
export function notSamePairsFor(check: Pick<SameArtistCheck, 'kind' | 'keys'>): [string, string][] {
  const [first, ...rest] = check.keys;
  return rest.filter((k) => k !== first).map((k) => sortedPair(first, k));
}

export type CleanupArtist = { key: string; name: string; mbid?: string };

const baseRow = (from: CleanupArtist): Omit<ArtistCleanupRow, 'status'> => ({
  line: 1,
  artist: from.name,
  artistKey: from.key,
  mbid: from.mbid ?? '',
  source: 'same-artist',
  version: '',
  invalidReason: '',
  canonicalArtist: '',
  canonicalKey: '',
  canonicalTargetKey: '',
  canonicalNewKey: '',
  setQualifier: '',
  splitItems: [],
  comboAlias: '',
  alterEgoOf: '',
  alterEgoOfKey: '',
  alterEgoTargetKey: '',
  cleanupNotes: 'Answered in the Same artist? list',
});

// Merge: "from" joins "into"; the cleanup keeps from's spelling as an alias and moves its lineup rows.
export function mergeCleanupRow(from: CleanupArtist, into: CleanupArtist): ArtistCleanupRow {
  if (from.key === into.key) throw new Error('Pick two different artists to merge.');
  return {
    ...baseRow(from),
    status: 'merge_duplicate',
    canonicalArtist: into.name,
    canonicalKey: `artist:${into.key}`,
    canonicalTargetKey: into.key,
  };
}

// The halves of an " x " name, read from its display name, each marked with whether it is already stored.
export function xHalves(combo: CleanupArtist, stored: (key: string) => CleanupArtist | undefined): (CleanupArtist & { isNew: boolean })[] {
  return combo.name
    .split(/\s+[xX]\s+/)
    .map((n) => n.trim())
    .filter(Boolean)
    .map((name) => {
      const key = normalizeName(name);
      const found = stored(key);
      return found ? { ...found, isNew: false } : { key, name, isNew: true };
    });
}

// Split: a combined act becomes its halves playing together (b2b), on every lineup it was on.
// Halves not stored yet are added as new artists by the cleanup.
export function splitCleanupRow(combo: CleanupArtist, halves: (CleanupArtist & { isNew?: boolean })[]): ArtistCleanupRow {
  const parts = halves.filter((h) => h.key && h.key !== combo.key);
  if (parts.length < 2) throw new Error('A split needs at least two artists.');
  return {
    ...baseRow(combo),
    status: 'split_multi_artist',
    splitItems: parts.map((h) => ({ name: h.name, key: h.isNew ? 'NEW' : `artist:${h.key}`, normalizedKey: h.key })),
  };
}

export type SameArtistRow = { kind: SameArtistKind; reason: string; artists: CleanupArtist[] };

// The owner's list: each check with the artists' names and IDs, in check order.
export function sameArtistRows(
  artists: CleanupArtist[],
  opts: { notSame?: Iterable<[string, string]>; idCollisions?: Iterable<[string, string]>; ids?: Map<string, ArtistIds> } = {},
): SameArtistRow[] {
  const byKey = new Map(artists.map((a) => [a.key, a]));
  return findSameArtistChecks(artists, opts).map((c) => ({
    kind: c.kind,
    reason: c.reason,
    artists: c.keys.map((k) => byKey.get(k)).filter((a): a is CleanupArtist => Boolean(a)),
  }));
}
