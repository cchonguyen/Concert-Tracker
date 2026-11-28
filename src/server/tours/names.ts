// Name similarity for tour imports (docs/specs/tour-ingestion-v1.md, "Name matching").
// A trigram similarity like pg_trgm's: each word is padded and split into 3-character pieces, and the score is the
// shared share of pieces. It only proposes; a score never maps a name by itself.
import { normalizeName } from '../lineup/normalizeName';

export const SIMILAR_NAME_THRESHOLD = 0.6;

function trigrams(value: string): Set<string> {
  const out = new Set<string>();
  for (const word of normalizeName(value).split(' ')) {
    if (!word) continue;
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  }
  return out;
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
