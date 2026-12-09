// Pure name normalization shared by the server and the client. No Node imports.
// Lowercase, fold letters that do not decompose (ł, ø, æ ...), strip diacritics and
// punctuation, collapse whitespace. Used for merge keys and the verbatim check; never for display.
// Letters with no Unicode decomposition, so NFKD alone leaves them (Łaszewo stayed apart from Laszewo).
const FOLD: Record<string, string> = {
  ł: 'l', ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h', ŧ: 't',
};
const FOLD_RE = new RegExp(`[${Object.keys(FOLD).join('')}]`, 'g');

// Pure, so results are kept: an import compares every typed name with thousands of catalog names, and normalizing
// them again each time ran the festivals check past the Worker's CPU limit. Cleared when it gets large.
const CACHE_MAX = 50_000;
const cache = new Map<string, string>();

export function normalizeName(value: string): string {
  const hit = cache.get(value);
  if (hit !== undefined) return hit;
  if (cache.size >= CACHE_MAX) cache.clear();
  const out = normalizeUncached(value);
  cache.set(value, out);
  return out;
}

function normalizeUncached(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(FOLD_RE, (c) => FOLD[c] ?? c)
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
