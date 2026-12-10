-- 0081: shared Format on editions (docs/specs/format-and-badges.md, slice 70.2).
-- Additive and idempotent. Charlie applies it in the Supabase SQL editor before the code that reads it deploys.
-- format: one key from src/shared/formats.ts. format_reason: how it was filled ({by, reason, inputs, quote?, url?}).
-- house_rules: keys from the same file (No phones, 21+, ...). No personal field.

alter table public.event_editions add column if not exists format text;
alter table public.event_editions add column if not exists format_reason jsonb;
alter table public.event_editions add column if not exists house_rules text[];

alter table public.review_queue drop constraint if exists review_queue_kind_check;
alter table public.review_queue add constraint review_queue_kind_check
  check (kind in ('override', 'merge_suggestion', 'provisional', 'formatting', 'failed_lookup', 'lineup_proposal', 'tour_stop', 'group_project', 'format_suggestion'));
