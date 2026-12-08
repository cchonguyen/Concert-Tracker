import { useEffect, useState } from 'react';
import type { FxTable } from '../services/money';
import { isSampleMode } from '../services/sampleMode';

let cached: Promise<FxTable | null> | null = null;

// The rates from GET /api/fx, asked for once per page load; never in sample mode.
export function loadFx(fetchImpl: typeof fetch = fetch): Promise<FxTable | null> {
  if (isSampleMode()) return Promise.resolve(null);
  cached ??= fetchImpl('/api/fx', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((body: { rates?: unknown } | null) => (body && typeof body.rates === 'object' && body.rates ? (body.rates as FxTable) : null))
    .catch(() => null);
  return cached;
}

// The cached exchange rates, asked for only when one of the events has a price in a currency other than US dollars.
export function useFx(events: { ticketPrice?: number; ticketCurrency?: string }[]): FxTable | null {
  const needed = events.some((e) => e.ticketPrice != null && e.ticketCurrency != null && e.ticketCurrency !== 'USD');
  const [fx, setFx] = useState<FxTable | null>(null);
  useEffect(() => {
    if (!needed) return;
    let live = true;
    loadFx().then((rates) => { if (live) setFx(rates); });
    return () => { live = false; };
  }, [needed]);
  return fx;
}
