-- 0079: group project proposals (docs/specs/manage-consolidation.md, "Shared collaborations", slice 67.10).
-- Additive and idempotent. Charlie applies it in the Supabase SQL editor before the code that writes it deploys.
-- Only widens review_queue's allowed kinds. Payload holds the group name and partner names only, never a personal field.

alter table public.review_queue drop constraint if exists review_queue_kind_check;
alter table public.review_queue add constraint review_queue_kind_check
  check (kind in ('override', 'merge_suggestion', 'provisional', 'formatting', 'failed_lookup', 'lineup_proposal', 'tour_stop', 'group_project'));
