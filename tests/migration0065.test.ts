import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const raw = readFileSync('supabase/migrations/0065_tour_ingestion.sql', 'utf8');
// Comments stripped, whole-line and trailing.
const sql = raw
  .split('\n')
  .map((line) => line.replace(/--.*$/, ''))
  .join('\n');

const NEW_TABLES = ['tour_import_batches', 'tour_edition_links', 'series_artists', 'tour_changes'] as const;

function functionBody(name: string): string {
  const start = sql.search(new RegExp(`create or replace function public\\.${name}\\(`, 'i'));
  assert.ok(start >= 0, `${name} is defined`);
  const open = sql.indexOf('$$', start);
  const close = sql.indexOf('$$', open + 2);
  assert.ok(open > 0 && close > open, `${name} has a body`);
  return sql.slice(start, close + 2);
}

function tableBody(name: string): string {
  const m = sql.match(new RegExp(`create table if not exists public\\.${name} \\(([\\s\\S]*?)\\n\\);`, 'i'));
  assert.ok(m, `${name} is created`);
  return m[1];
}

test('0065 is additive and idempotent', () => {
  for (const t of NEW_TABLES) tableBody(t);
  assert.doesNotMatch(sql, /create table (?!if not exists)/i);
  assert.doesNotMatch(sql, /create index (?!if not exists)/i);
  assert.doesNotMatch(sql, /\bdrop table\b|\btruncate\b/i);
});

test('0065 installs pg_trgm and unaccent in the extensions schema, and never references public.unaccent', () => {
  assert.match(sql, /create extension if not exists pg_trgm with schema extensions/i);
  assert.match(sql, /create extension if not exists unaccent with schema extensions/i);
  assert.doesNotMatch(sql, /public\.unaccent/i);
});

test('0065 adds the reused columns and the tour_stop review kind', () => {
  assert.match(sql, /alter table public\.venue_aliases add column if not exists alias text/i);
  assert.match(sql, /alter table public\.logged_events add column if not exists excluded_edition_ids text\[\] not null default '\{\}'/i);
  assert.match(sql, /coverage_status in \('draft', 'partial', 'verified_complete'\)/i);
  const check = sql.match(/review_queue_kind_check[\s\S]*?check \(kind in \(([^)]*)\)\)/i);
  assert.ok(check, 'review_queue kind check is rewritten');
  for (const kind of ['tour_stop', 'lineup_proposal', 'merge_suggestion']) {
    assert.match(check[1], new RegExp(`'${kind}'`));
  }
});

test('0065 stop types, roles and statuses match the spec', () => {
  const links = tableBody('tour_edition_links');
  assert.match(links, /stop_type text not null check \(stop_type in \('headline_stop', 'festival_slot', 'residency', 'support_slot'\)\)/);
  assert.match(links, /check \(edition_id is not null or placeholder_date is not null\)/);
  assert.match(tableBody('series_artists'), /role in \('headliner', 'co_headliner', 'leg_partner'\)/);
});

test('0065 RLS is on for every new table, with no policies and no anon or member access', () => {
  for (const t of NEW_TABLES) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`, 'i'));
  }
  assert.doesNotMatch(sql, /create policy/i);
  assert.match(sql, /revoke all on public\.tour_import_batches, public\.tour_edition_links, public\.series_artists, public\.tour_changes\s+from anon, authenticated/i);
});

test('0065 change log is append-only: delete is refused, and only undone_at may be set once', () => {
  assert.match(sql, /create trigger tour_changes_append_only before update or delete on public\.tour_changes/i);
  const body = functionBody('tour_changes_append_only');
  assert.match(body, /raise exception[^;]*delete refused/i);
  assert.match(body, /old\.undone_at is null and new\.undone_at is not null/i);
});

test('0065 functions are locked down to the service role', () => {
  assert.match(sql, /revoke all on function public\.tour_suggest\(text\[\], text, date, date, text\[\], int\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.tour_suggest\(text\[\], text, date, date, text\[\], int\) to service_role/i);
  assert.match(sql, /revoke all on function public\.tour_commit\(jsonb\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.tour_commit\(jsonb\) to service_role/i);
});

test('0065 tour_suggest never offers drafts and never returns an excluded edition', () => {
  const body = functionBody('tour_suggest');
  assert.match(body, /e\.status <> 'draft'/);
  assert.match(body, /not \(e\.id = any \(coalesce\(p_exclude/);
});

test('0065 merge_canonical_series keeps the 0046 behaviour and re-points tour rows', () => {
  const body = functionBody('merge_canonical_series');
  assert.match(body, /update public\.event_editions[\s\S]*series_slug = p_keep_slug/);
  assert.match(body, /update public\.tour_edition_links set series_slug = p_keep_slug/);
  assert.match(body, /insert into public\.series_artists[\s\S]*on conflict do nothing/);
  assert.match(sql, /revoke all on function public\.merge_canonical_series\(text, text\) from public, anon, authenticated/i);
});
