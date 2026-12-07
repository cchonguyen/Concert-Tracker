// Pure name normalization shared by the server and the client. No Node imports.
// Lowercase, fold letters that do not decompose (ł, ø, æ ...), strip diacritics and
// punctuation, collapse whitespace. Used for merge keys and the verbatim check; never for display.
// Letters with no Unicode decomposition, so NFKD alone leaves them (Łaszewo stayed apart from Laszewo).
const FOLD: Record<string, string> = {
  ł: 'l', ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h', ŧ: 't',
};
const FOLD_RE = new RegExp(`[${Object.keys(FOLD).join('')}]`, 'g');

export function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(FOLD_RE, (c) => FOLD[c] ?? c)
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
