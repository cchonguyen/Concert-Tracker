// Ticket prices in their own currency (docs/specs/ticket-currency.md). A
// price without a currency is US dollars. Rates are units per US dollar, from
// GET /api/fx; a rough estimate, never the rate on the day you paid.

import { isSampleMode } from './sampleMode';

export type FxTable = Record<string, number>;

const SIGNS: Record<string, string> = { USD: '$', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', MXN: 'MX$', EUR: '€', GBP: '£' };

const amount = (n: number) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// "$40", "CA$424", "€168.07"; a code the app has no sign for is written after.
export function priceLabel(value: number, currency?: string): string {
  const code = currency || 'USD';
  const sign = SIGNS[code];
  return sign ? `${sign}${amount(value)}` : `${amount(value)} ${code}`;
}

// The price in US dollars, or undefined when its currency has no rate.
export function toUsd(value: number, currency: string | undefined, rates: FxTable | null | undefined): number | undefined {
  const code = currency || 'USD';
  if (code === 'USD') return value;
  const rate = rates?.[code];
  return rate ? Math.round((value / rate) * 100) / 100 : undefined;
}

// "≈ US$297" beside a price paid in another currency; empty for US dollars
// or when no rate is cached.
export function usdHint(value: number, currency: string | undefined, rates: FxTable | null | undefined): string {
  if (!currency || currency === 'USD') return '';
  const usd = toUsd(value, currency, rates);
  return usd === undefined ? '' : `≈ US$${Math.round(usd).toLocaleString('en-US')}`;
}

let cached: Promise<FxTable | null> | null = null;

// The rates, asked for once per page load; never in sample mode.
export function loadFx(fetchImpl: typeof fetch = fetch): Promise<FxTable | null> {
  if (isSampleMode()) return Promise.resolve(null);
  cached ??= fetchImpl('/api/fx', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((body) => (body && typeof body.rates === 'object' ? (body.rates as FxTable) : null))
    .catch(() => null);
  return cached;
}
