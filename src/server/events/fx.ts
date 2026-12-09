import type { LineupStore } from '../lineup/store/types';
import type { Fetcher } from '../lineup/types';
import { parseJson } from '../lineup/http';

// Rough exchange rates for showing a ticket price paid in another currency
// next to a US figure, and for totals (docs/specs/ticket-currency.md). Daily
// reference rates from Frankfurter (European Central Bank data, free, no
// key), base US dollars, cached in a setting with their date and URL and
// fetched again at most once a day, only when a page asks. One rate for all
// dates: an estimate, not the rate on the day you paid.

export const FX_SETTING = 'fx_rates';
export const FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD';
const DAY_MS = 864e5;

export interface FxRates {
  base: 'USD';
  date: string; // the rates' own date (YYYY-MM-DD)
  fetchedAt: string;
  url: string;
  rates: Record<string, number>; // units of each currency per US dollar
}

function valid(body: any): Record<string, number> | null {
  if (!body || body.base !== 'USD' || typeof body.rates !== 'object') return null;
  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(body.rates)) {
    if (/^[A-Z]{3}$/.test(code) && typeof value === 'number' && Number.isFinite(value) && value > 0) rates[code] = value;
  }
  return Object.keys(rates).length ? rates : null;
}

// The cached rates, refreshed when a day old. A failed fetch keeps the old
// rates (or none): prices are then shown without a US figure.
export async function fxRates(store: LineupStore, fetcher: Fetcher, now: Date): Promise<FxRates | null> {
  const cached = await store.getSetting<FxRates>(FX_SETTING);
  if (cached && now.getTime() - Date.parse(cached.fetchedAt) < DAY_MS) return cached;
  try {
    const res = await fetcher.get(FX_URL, { timeoutMs: 8000, maxRetries: 1 });
    const rates = res.status === 200 ? valid(parseJson<any>(res)) : null;
    if (!rates) return cached;
    const body = parseJson<any>(res);
    const next: FxRates = {
      base: 'USD',
      date: typeof body.date === 'string' ? body.date : now.toISOString().slice(0, 10),
      fetchedAt: now.toISOString(),
      url: FX_URL,
      rates: { ...rates, USD: 1 },
    };
    await store.putSetting(FX_SETTING, next);
    return next;
  } catch {
    return cached;
  }
}
