-- Ticket prices in their own currency (docs/specs/ticket-currency.md, Slice 64.1).
-- ISO 4217 code of logged_events.ticket_price ("CAD", "EUR"). Null means US
-- dollars, so every price stored before this keeps its meaning. Personal
-- field: lives only on logged_events, never on shared tables.

alter table public.logged_events
  add column if not exists ticket_currency text
  check (ticket_currency is null or ticket_currency ~ '^[A-Z]{3}$');
