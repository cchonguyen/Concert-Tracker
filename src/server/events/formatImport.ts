// Format suggestions for the owner (docs/specs/format-and-badges.md). Quoted page wording becomes one
// format_suggestion review item per edition and value; the owner accepts or dismisses each in Needs you.
// Accepting writes through writeEdition (logged, undoable) and never removes a house rule. No model calls.

import { writeEdition } from '../canon/editions';
import type { LineupStore } from '../lineup/store/types';
import type { Edition, FormatReason, ReviewQueueItem } from '../lineup/types';
import { formatLabel, HOUSE_RULES, isFormatKey, isHouseRuleKey } from '../../shared/formats';
import { matchFormatWord } from '../../shared/formatNotes';

export interface QuoteRow {
  editionId: string;
  value: string;
  quote: string;
  sourceUrl: string;
}

export interface QuoteItem {
  kind: 'format_suggestion';
  editionId: string;
  payload: { editionName: string; format: string | null; houseRules: string[] | null; by: 'quote'; quote: string; url: string };
}

const STOP = new Set(['or', 'and', 'show', 'party', 'night', 'event', 'set']);
const flat = (s: string) => s.toLowerCase().replace(/[‘’“”]/g, "'").replace(/\s+/g, ' ');

// The quote must itself say the value: one telling word of its label (or the label itself) appears in it.
export function quoteBacksValue(label: string, quote: string): boolean {
  const q = flat(quote);
  if (hasWords(q, flat(label))) return true;
  const age = /^(\d{2})\+$/.exec(label.trim());
  if (age) return new RegExp(`\\b${age[1]}\\b(\\s*(years?|yrs?)( of age)?)?\\s*(and|or|&)\\s*(older|over|up)`).test(q);
  // Whole words only: "rave" must not pass on "brave", nor "free" on "carefree".
  return flat(label)
    .split(/[^a-z0-9+]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .some((w) => hasWords(q, w));
}

// The phrase as whole words in the text, plurals allowed: "rave" is not in "brave", "free" is not in "carefree",
// but "concert" is in "concerts".
function hasWords(text: string, phrase: string): boolean {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const plural = /[a-z]$/.test(phrase) ? '(e?s)?' : '';
  return new RegExp(`(^|[^a-z0-9])${esc}${plural}($|[^a-z0-9])`).test(text);
}

// Quote rows to review items. Unknown values, unknown editions, rows whose quote does not say the value,
// values the edition already has and repeats of an open item are skipped with a reason.
export function planQuoteItems(rows: QuoteRow[], editions: Map<string, Edition>, open: ReviewQueueItem[]): { items: QuoteItem[]; skipped: Array<{ row: QuoteRow; why: string }> } {
  const items: QuoteItem[] = [];
  const skipped: Array<{ row: QuoteRow; why: string }> = [];
  const seen = new Set(open.filter((r) => r.kind === 'format_suggestion').map((r) => `${r.editionId}|${keyOf(r.payload)}`));
  for (const row of rows) {
    const hit = matchFormatWord(row.value ?? '');
    const ed = editions.get(row.editionId);
    const label = hit?.format ? formatLabel(hit.format) : HOUSE_RULES.find((r) => r.key === hit?.houseRule)?.label;
    let why: string | null = null;
    if (!hit || !label) why = 'not a listed Format or house rule';
    else if (!ed) why = 'edition not found';
    else if (!row.quote?.trim() || !/^https?:\/\//.test(row.sourceUrl ?? '')) why = 'no quote or link';
    else if (!quoteBacksValue(row.value, row.quote) && !quoteBacksValue(label, row.quote)) why = 'the quote does not say it';
    else if (hit.format ? ed.format === hit.format : ed.houseRules?.includes(hit.houseRule!)) why = 'already set';
    const key = hit ? (hit.format ?? `rule:${hit.houseRule}`) : '';
    if (!why && seen.has(`${row.editionId}|${key}`)) why = 'already waiting';
    if (why) {
      skipped.push({ row, why });
      continue;
    }
    seen.add(`${row.editionId}|${key}`);
    items.push({
      kind: 'format_suggestion',
      editionId: row.editionId,
      payload: { editionName: ed!.name, format: hit!.format ?? null, houseRules: hit!.houseRule ? [hit!.houseRule] : null, by: 'quote', quote: row.quote.trim(), url: row.sourceUrl },
    });
  }
  return { items, skipped };
}

function keyOf(p: Record<string, unknown>): string {
  if (typeof p.format === 'string') return p.format;
  const rules = Array.isArray(p.houseRules) ? p.houseRules : [];
  return rules.length === 1 ? `rule:${rules[0]}` : `rules:${rules.join(',')}`;
}

// Applies one format_suggestion: the Format replaces the edition's (the owner chose it). A quote adds its house
// rule; a member's proposal is the whole list they picked (on the event page), so accepting it sets that list,
// an empty one included.
export async function acceptFormatSuggestion(store: LineupStore, item: ReviewQueueItem): Promise<{ edition: Edition; changeId: string | null }> {
  const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
  const raw = item.editionId
    ? headerOnly
      ? await store.getEditionHeader!(item.editionId)
      : await store.getEdition(item.editionId)
    : null;
  if (!raw) throw Object.assign(new Error('That item\'s edition no longer exists.'), { status: 404 });
  const edition: Edition = 'performances' in raw ? (raw as Edition) : { ...raw, performances: [] };
  const p = item.payload as { format?: unknown; houseRules?: unknown; by?: unknown; quote?: unknown; url?: unknown };
  const format = typeof p.format === 'string' && isFormatKey(p.format) ? p.format : undefined;
  const rules = Array.isArray(p.houseRules) ? p.houseRules.filter((r): r is string => typeof r === 'string' && isHouseRuleKey(r)) : [];
  const memberList = p.by === 'member' && Array.isArray(p.houseRules);
  if (!format && !rules.length && !memberList) throw Object.assign(new Error('That suggestion has no Format or house rule.'), { status: 400 });
  const reason: FormatReason = p.by === 'quote' && typeof p.quote === 'string'
    ? { by: 'quote', reason: 'Quoted from a page, accepted by the owner', quote: p.quote, ...(typeof p.url === 'string' ? { url: p.url } : {}) }
    : { by: 'owner', reason: 'A member\'s suggestion, accepted by the owner' };
  const houseRules = memberList
    ? [...new Set(rules)].sort()
    : rules.length
      ? [...new Set([...(edition.houseRules ?? []), ...rules])].sort()
      : undefined;
  const next: Edition = {
    ...edition,
    updatedAt: new Date().toISOString(),
    ...(format ? { format, formatReason: reason } : {}),
    ...(houseRules ? { houseRules: houseRules.length ? houseRules : null } : {}),
  };
  const written = await writeEdition(store, {
    edition: next,
    before: edition,
    ...(headerOnly ? { headerOnly: true } : {}),
    actor: 'owner',
    reason: 'format suggestion accepted',
  });
  return { edition: next, changeId: written.change?.id ?? null };
}
