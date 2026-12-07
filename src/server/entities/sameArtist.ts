// "Same artist?" finder (docs/specs/artist-data-hygiene.md). Proposes pairs of catalog artists that may
// be one act; it never merges. The owner answers each pair in Manage: Merge, Split or Different.
import { normalizeName } from '../lineup/normalizeName';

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

export function findSameArtistChecks(
  artists: CatalogArtist[],
  opts: { notSame?: Iterable<[string, string]>; idCollisions?: Iterable<[string, string]> } = {},
): SameArtistCheck[] {
  const dismissed = new Set([...(opts.notSame ?? [])].map(([a, b]) => pairKey(a, b)));
  const keys = new Set(artists.map((a) => a.key));
  const out: SameArtistCheck[] = [];
  const seen = new Set<string>();
  const add = (kind: SameArtistKind, a: string, b: string, reason: string) => {
    const pk = pairKey(a, b);
    if (a === b || dismissed.has(pk) || seen.has(pk)) return;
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
    if (dismissed.has(pairKey(k, stored.join('+'))) || seen.has(id)) continue;
    seen.add(id);
    out.push({ kind: 'x_name', keys: [k, ...stored], reason: 'Its parts are also stored as artists. One group, or two acts playing together?' });
  }
  return out;
}
