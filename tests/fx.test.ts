import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FX_SETTING, FX_URL, fxRates } from '../src/server/events/fx.ts';
import { priceLabel, toUsd, usdHint } from '../src/services/money.ts';

// Slice 64.3: cached exchange rates (docs/specs/ticket-currency.md).
const memoryStore = () => {
  const settings = new Map<string, unknown>();
  return { settings, getSetting: async (k: string) => (settings.get(k) as any) ?? null, putSetting: async (k: string, v: unknown) => void settings.set(k, v) } as any;
};
const fetcherOf = (status: number, body: unknown) => {
  const calls: string[] = [];
  return { calls, get: async (url: string) => (calls.push(url), { url, status, headers: {}, body: JSON.stringify(body) }) } as any;
};
const NOW = new Date('2026-12-08T20:00:00Z');

test('fx: rates are fetched once and cached for a day with their date and URL', async () => {
  const store = memoryStore();
  const fetcher = fetcherOf(200, { amount: 1, base: 'USD', date: '2026-12-08', rates: { CAD: 1.4262, EUR: 0.922 } });
  const fx = await fxRates(store, fetcher, NOW);
  assert.deepEqual(fx?.rates, { CAD: 1.4262, EUR: 0.922, USD: 1 });
  assert.equal(fx?.url, FX_URL);
  assert.equal(store.settings.get(FX_SETTING).date, '2026-12-08');
  await fxRates(store, fetcher, new Date(NOW.getTime() + 3600e3));
  assert.equal(fetcher.calls.length, 1, 'the same day reads the cache');
  await fxRates(store, fetcher, new Date(NOW.getTime() + 25 * 3600e3));
  assert.equal(fetcher.calls.length, 2, 'a day later asks again');
});

test('fx: a failed or odd answer keeps the old rates, or gives none', async () => {
  assert.equal(await fxRates(memoryStore(), fetcherOf(500, {}), NOW), null);
  assert.equal(await fxRates(memoryStore(), fetcherOf(200, { base: 'EUR', rates: { USD: 1.08 } }), NOW), null);
  const store = memoryStore();
  store.settings.set(FX_SETTING, { base: 'USD', date: '2026-12-01', fetchedAt: '2026-12-01T00:00:00Z', url: FX_URL, rates: { CAD: 1.4, USD: 1 } });
  assert.equal((await fxRates(store, fetcherOf(503, {}), NOW))?.date, '2026-12-01');
});

test('money: a price is written in its own currency, with a rough US figure', () => {
  assert.equal(priceLabel(40), '$40');
  assert.equal(priceLabel(424, 'CAD'), 'CA$424');
  assert.equal(priceLabel(168.07, 'EUR'), '€168.07');
  assert.equal(priceLabel(500, 'HKD'), '500 HKD');
  const rates = { CAD: 1.4262, USD: 1 };
  assert.equal(toUsd(424, 'CAD', rates), 297.29);
  assert.equal(toUsd(40, undefined, null), 40);
  assert.equal(toUsd(424, 'CAD', null), undefined);
  assert.equal(usdHint(424, 'CAD', rates), '≈ US$297');
  assert.equal(usdHint(40, undefined, rates), '');
  assert.equal(usdHint(168, 'EUR', rates), '');
});

// Slice 64.4: totals convert to US dollars with the rates; a price with no rate is left out.
import { summarize } from '../src/services/table.ts';
test('summarize totals convert other currencies and skip ones with no rate', () => {
  const ev = (id: string, ticketPrice: number, ticketCurrency?: string) => ({ id, name: id, startDate: '2026-01-01', companions: [], seen: [], ticketPrice, ...(ticketCurrency ? { ticketCurrency } : {}) }) as any;
  const rows = [ev('a', 100), ev('b', 150, 'CAD'), ev('c', 50, 'JPY')];
  const s = summarize(rows, '2026-12-08', { CAD: 1.5 });
  assert.equal(s.totalPrice, 200);
  assert.equal(s.priced, 2);
});
