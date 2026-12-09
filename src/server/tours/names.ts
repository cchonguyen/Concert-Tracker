// Name similarity for tour imports (docs/specs/tour-ingestion-v1.md, "Name matching").
// A trigram similarity like pg_trgm's: each word is padded and split into 3-character pieces, and the score is the
// shared share of pieces. It only proposes; a score never maps a name by itself.
import { normalizeName } from '../lineup/normalizeName';

export const SIMILAR_NAME_THRESHOLD = 0.6;

// Trigram sets are kept per string (callers only read them): scoring a name against a whole catalog rebuilt every
// catalog name's set on each call. Cleared when it gets large.
const TRIGRAM_CACHE_MAX = 50_000;
const trigramCache = new Map<string, Set<string>>();

function trigrams(value: string): Set<string> {
  const hit = trigramCache.get(value);
  if (hit) return hit;
  if (trigramCache.size >= TRIGRAM_CACHE_MAX) trigramCache.clear();
  const out = new Set<string>();
  trigramCache.set(value, out);
  for (const word of normalizeName(value).split(' ')) {
    if (!word) continue;
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  }
  return out;
}

// pg_trgm's word_similarity: the share of the needle's trigrams that appear in the haystack. "shrine" is fully
// inside "shrine expo hall", so it scores 1. Used for place matching, to agree with tour_suggest.
export function wordSimilarity(needle: string, haystack: string): number {
  const tn = trigrams(needle);
  if (tn.size === 0) return 0;
  const th = trigrams(haystack);
  let shared = 0;
  for (const g of tn) if (th.has(g)) shared++;
  return shared / tn.size;
}

export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const g of ta) if (tb.has(g)) shared++;
  const union = ta.size + tb.size - shared;
  return union === 0 ? 0 : shared / union;
}

type TrigramIndex = { sets: Set<string>[]; byGram: Map<string, number[]> };
const indexes = new WeakMap<readonly { name: string }[], TrigramIndex>();

function indexOf(items: readonly { name: string }[]): TrigramIndex {
  let idx = indexes.get(items);
  if (idx) return idx;
  const sets = items.map((it) => trigrams(it.name));
  const byGram = new Map<string, number[]>();
  sets.forEach((set, i) => {
    for (const g of set) {
      const list = byGram.get(g);
      if (list) list.push(i);
      else byGram.set(g, [i]);
    }
  });
  idx = { sets, byGram };
  indexes.set(items, idx);
  return idx;
}

// The items whose name scores at least `threshold` against `typed` (trigramSimilarity), best first, ties in list
// order, at most `limit`. The same answer as scoring every item, but only items sharing a trigram are scored. The
// index is built once per list, so the list must not change after the first call.
export function similarNames<T extends { name: string }>(
  typed: string,
  items: readonly T[],
  threshold: number,
  limit: number,
): Array<{ item: T; score: number }> {
  const ta = trigrams(typed);
  if (ta.size === 0 || items.length === 0) return [];
  const { sets, byGram } = indexOf(items);
  const shared = new Map<number, number>();
  for (const g of ta) {
    for (const i of byGram.get(g) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
  }
  const hits: Array<{ i: number; score: number }> = [];
  for (const [i, n] of shared) {
    const union = ta.size + sets[i].size - n;
    const score = union === 0 ? 0 : n / union;
    if (score >= threshold) hits.push({ i, score });
  }
  hits.sort((x, y) => y.score - x.score || x.i - y.i);
  return hits.slice(0, limit).map((h) => ({ item: items[h.i], score: h.score }));
}
