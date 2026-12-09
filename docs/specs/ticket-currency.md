# Ticket prices in their own currency

Approved by Charlie 2026-12-08 ("Approve plan"; his words: "store as Canadian dollars and do a conversion as needed with cached conversion rates (rough estimate is ok, doesn't have to be exact)").

## Why
A Front Gate receipt for VELD (Toronto) totals "CA$848.00". The reader dropped the "CA" and stored CA$424 a ticket as US$424. PR #1409 stopped that by giving no price for a non-US total. This plan keeps such prices, in their own currency.

## What
- **Stored:** `logged_events.ticket_currency` (ISO 4217 code, migration 0077). Null means US dollars, so every existing price keeps its meaning. Written only when set, so saves work before the migration.
- **From email:** `ticketPriceOf` reads the currency from the total as written: `$` USD, `US$` USD, `CA$` CAD, `A$`/`AU$` AUD, `NZ$` NZD, `MX$` MXN, `€` EUR, `£` GBP. Any other prefix still gives no price. Import rows and browser-scan proposals carry `ticketCurrency`; the event takes it with the price.
- **Typed:** a price you type keeps the event's currency; the price editor shows it.
- **Rates:** `src/server/events/fx.ts` fetches daily reference rates from Frankfurter (European Central Bank data, free, no key), base USD, through the shared fetcher, and caches them in the `fx_rates` setting with the date and URL. Refreshed at most once a day, only when a page asks (`GET /api/fx`). Rough is fine: one rate for all dates, not the rate on the day of purchase.
- **Shown:** the price as paid ("CA$424"), with a rough US figure beside it ("≈ US$310") when a rate is cached. Totals (Stats "Spent", the Table summary) convert each price to US dollars; a price whose currency has no cached rate is left out of the total and counted apart.
- **Data:** both VELD 2027 events get `ticket_currency = 'CAD'` once 0077 is applied (their amounts are already the CA$ figures).

## Not in scope
Historical rates per purchase date; choosing a display currency other than US dollars.

## Slices
See `.spec/PROGRESS.md` section "Ticket currency" (64.1 to 64.5).

## Data fix done (64.5)
2026-12-09, after Charlie applied 0077: both VELD 2027 events (Front Gate receipts paid in CA$) set to `ticket_currency = 'CAD'`, prices unchanged (424 and 411.6). Personal field on `logged_events`, so no edition change row. `email_imports` stores no price, so nothing to change there.
