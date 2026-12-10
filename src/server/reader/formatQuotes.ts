import { normalizeName } from '../lineup/text';
import type { ExtractedFormat } from './types';

// Format words the Muse refresh collects from saved pages (fixed list from the "Make Format and Labels automatic"
// thread, approved by Charlie 2026-12-10). Stored only as suggestions with their quote; never written to editions.

export const FORMAT_VALUES = [
  'Festival', 'Camping festival', 'Club night', 'Warehouse party', 'Underground rave', 'Concert', 'Theater show',
  'Arena or stadium show', 'Amphitheatre show', 'Open-air party', 'Day party', 'Pool party', 'Rooftop party', 'Boat party',
  'Block party', 'Circuit party', 'Afterparty', 'Pre-party', 'Label or showcase night', 'Livestream or broadcast set',
  'Album or listening party', 'Silent disco', 'Convention or expo', 'Private event', 'Free public event',
  'No phones', '21+', '18+', 'All ages', 'Free',
] as const;

export const FORMAT_PROMPT_VERSION = 'format@1';

export const FORMAT_SYSTEM = `You copy what kind of event one event is, and its house rules, out of a web page. Rules:
- Use only the PAGE TEXT provided. Never use outside knowledge and never guess from the event's name or fame.
- The event is named below. Ignore other events the page lists.
- "formats": a list. Each item has "value", exactly one of: ${FORMAT_VALUES.join(', ')}; and "quote", an exact substring of the page text (up to 200 characters) whose words state that value for this event.
- Give a value only when the page's own words state it (for example "camping", "21+ only", "no phones", "boat party"). Leave it out when it only seems likely.
- If the page states none, return an empty list.`;

export const FORMAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    formats: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { value: { type: 'STRING', enum: [...FORMAT_VALUES] }, quote: { type: 'STRING' } },
        required: ['value', 'quote'],
      },
    },
  },
  required: ['formats'],
};

export function checkFormats(p: unknown): ExtractedFormat[] | null {
  const list = (p as { formats?: unknown } | null)?.formats;
  if (!Array.isArray(list)) return null;
  return list.filter(
    (f): f is ExtractedFormat => !!f && typeof f === 'object' && typeof (f as ExtractedFormat).value === 'string' && typeof (f as ExtractedFormat).quote === 'string',
  );
}

export interface FormatQuote {
  value: string;
  quote: string;
  sourceUrl: string;
}

// Keeps a value only when it is on the list and its quote is on the page (after the usual normalisation).
export function keepFormatQuotes(found: ExtractedFormat[], pageText: string, sourceUrl: string): FormatQuote[] {
  const page = normalizeName(pageText);
  const allowed = new Set<string>(FORMAT_VALUES);
  const out: FormatQuote[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    const value = f.value.trim();
    const quote = f.quote.trim();
    const q = normalizeName(quote);
    if (!allowed.has(value) || !q || !page.includes(q) || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, quote, sourceUrl });
  }
  return out;
}
