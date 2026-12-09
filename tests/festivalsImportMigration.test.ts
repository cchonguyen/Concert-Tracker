import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const raw = readFileSync('supabase/migrations/0078_festivals_import.sql', 'utf8');
const sql = raw
  .split('\n')
  .map((line) => line.replace(/--.*$/, ''))
  .join('\n');

function tableBody(name: string): string {
  const m = sql.match(new RegExp(`create table if not exists public\\.${name} \\(([\\s\\S]*?)\\n\\);`, 'i'));
  assert.ok(m, `${name} is created`);
  return m[1];
}

test('0078 is safe to run twice and changes no existing table', () => {
  assert.doesNotMatch(sql, /create table (?!if not exists)/i);
  assert.doesNotMatch(sql, /create index (?!if not exists)/i);
  assert.doesNotMatch(sql, /alter table public\.(?!festival_import_)/i);
  assert.doesNotMatch(sql, /\b(drop table|truncate|delete from)\b/i);
  assert.match(sql, /drop trigger if exists festival_import_changes_append_only/i);
});

test('0078 batches keep counts only', () => {
  const body = tableBody('festival_import_batches');
  assert.match(body, /actor text not null/i);
  assert.match(body, /summary jsonb not null default/i);
  assert.match(body, /undone_at timestamptz/i);
  assert.doesNotMatch(body, /\b(csv|notes|companions|price|rating)\b/i);
});

test('0078 changes: allowed tables and actions, linked to a batch', () => {
  const body = tableBody('festival_import_changes');
  assert.match(body, /batch_id uuid not null references public\.festival_import_batches \(id\)/i);
  assert.match(body, /'event_series', 'brands', 'entities', 'event_editions', 'canonical_artists'/);
  assert.match(body, /action in \('created', 'filled', 'ticked'\)/);
  assert.match(body, /edition_change_id text/i);
});

test('0078 change log is append-only: no delete, only undone_at once', () => {
  assert.match(sql, /before update or delete on public\.festival_import_changes/i);
  assert.match(sql, /delete refused/);
  assert.match(sql, /old\.undone_at is null and new\.undone_at is not null/i);
});

test('0078 row level security on, service key only', () => {
  for (const t of ['festival_import_batches', 'festival_import_changes']) {
    assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`, 'i'));
  }
  assert.doesNotMatch(sql, /create policy/i);
  assert.match(sql, /revoke all on public\.festival_import_batches, public\.festival_import_changes from public, anon, authenticated/i);
  assert.doesNotMatch(sql, /grant [^;]* to (anon|authenticated)/i);
});
