import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { newEvent } from '../src/server/events/service.ts';

// Slice 64.1: ticket prices in their own currency (docs/specs/ticket-currency.md).
const sql = readFileSync('supabase/migrations/0077_ticket_currency.sql', 'utf8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

test('0077 adds a nullable three-letter currency to logged_events only', () => {
  assert.match(sql, /alter table public\.logged_events\s+add column if not exists ticket_currency text/);
  assert.match(sql, /check \(ticket_currency is null or ticket_currency ~ '\^\[A-Z\]\{3\}\$'\)/);
  assert.doesNotMatch(sql, /event_editions|canonical_|drop /i);
});

const store = new SupabaseLineupStore({} as any) as any;

test('store: a price in US dollars saves without the currency column (works before 0077)', () => {
  const row = store.eventToRow({ ...newEvent('Show', new Date()), ticketPrice: 40 });
  assert.equal(row.ticket_price, 40);
  assert.equal('ticket_currency' in row, false);
});

test('store: a CA$ price saves and reads back with its currency; clearing it writes null', () => {
  const event = { ...newEvent('VELD', new Date()), ticketPrice: 424, ticketCurrency: 'CAD' };
  const row = store.eventToRow(event);
  assert.equal(row.ticket_currency, 'CAD');
  assert.equal(store.rowToEvent(row).ticketCurrency, 'CAD');
  assert.equal(store.eventToRow({ ...event, ticketCurrency: undefined }).ticket_currency, null);
  assert.equal('ticketCurrency' in store.rowToEvent({ ...row, ticket_currency: null }), false);
});
