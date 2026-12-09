import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Several organizers per brand (migration 0080, docs/specs/multi-organizer-brands.md).
const sql = readFileSync('supabase/migrations/0080_brand_organizers.sql', 'utf8');
const code = sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

test('0080 adds the organizer list and copies each existing organizer into it', () => {
  assert.match(code, /add column if not exists organization_ids uuid\[\] not null default '\{\}'::uuid\[\]/);
  assert.match(code, /set organization_ids = array\[organization_id\]\s+where organization_id is not null\s+and organization_ids = '\{\}'::uuid\[\]/);
});

test('0080 keeps organization_id and drops nothing', () => {
  assert.doesNotMatch(code, /drop column|drop table|delete from/i);
});

test('0080 splits the combined organizer only while it still has the combined name', () => {
  assert.match(code, /where id = combined and name = 'Tomorrowland & Insomniac'/);
  assert.match(code, /b\.organization_ids = array\[combined\]/);
  assert.match(code, /insert into public\.brand_history/);
});
