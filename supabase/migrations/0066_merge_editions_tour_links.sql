-- 0066: merge_editions also moves tour links (fix for "tour_edition_links_check" on merge).
-- 0065 added tour_edition_links with "on delete set null" on edition_id and a check that a row with no edition
-- holds a placeholder date. 0042's merge deleted the dropped edition without moving its tour links, so the
-- delete set edition_id to null on a link with no placeholder date, and the whole merge rolled back.
-- Now the dropped edition's links move to the kept edition. A link whose series already links the kept edition
-- is a duplicate and is removed (the unique index allows one link per series and edition).
-- Everything else is 0042 unchanged. The call stays atomic: any failure rolls the whole merge back.

create or replace function public.merge_editions(
  keep_id text,
  drop_id text,
  p_actor text default 'system',
  p_reason text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_keep public.event_editions%rowtype;
  v_drop public.event_editions%rowtype;
  n_events int;
  n_attendance int;
  n_perf_moved int;
  n_perf_dup int;
  n_ext int;
  n_jobs int;
  n_review int;
  n_tour_moved int;
  n_tour_dup int;
  v_summary jsonb;
begin
  if keep_id is null or drop_id is null or keep_id = '' or drop_id = '' then
    raise exception 'merge_editions: both ids are required';
  end if;
  if keep_id = drop_id then
    raise exception 'merge_editions: keep_id and drop_id are the same edition';
  end if;

  perform 1 from public.event_editions where id in (keep_id, drop_id) order by id for update;
  select * into v_keep from public.event_editions where id = keep_id;
  if not found then
    raise exception 'merge_editions: edition % not found', keep_id;
  end if;
  select * into v_drop from public.event_editions where id = drop_id;
  if not found then
    raise exception 'merge_editions: edition % not found', drop_id;
  end if;

  update public.logged_events set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_events = row_count;

  update public.attendance set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_attendance = row_count;

  delete from public.performances d
  where d.edition_id = drop_id
    and exists (
      select 1 from public.performances k
      where k.edition_id = keep_id and k.artist_key = d.artist_key
        and coalesce(k.slot_id, '') = coalesce(d.slot_id, '')
    );
  get diagnostics n_perf_dup = row_count;
  update public.performances set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_perf_moved = row_count;

  update public.edition_external_ids set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_ext = row_count;

  update public.lookup_jobs set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_jobs = row_count;

  update public.review_queue set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_review = row_count;

  -- Tour links: remove the dropped edition's link where its series already links the kept edition, move the rest.
  delete from public.tour_edition_links d
  where d.edition_id = drop_id
    and exists (
      select 1 from public.tour_edition_links k
      where k.edition_id = keep_id and k.series_slug = d.series_slug
    );
  get diagnostics n_tour_dup = row_count;
  update public.tour_edition_links set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_tour_moved = row_count;

  v_summary := jsonb_build_object(
    'keep_id', keep_id, 'drop_id', drop_id,
    'events_moved', n_events, 'attendance_moved', n_attendance,
    'performances_moved', n_perf_moved, 'performances_duplicate_dropped', n_perf_dup,
    'external_ids_moved', n_ext, 'lookup_jobs_moved', n_jobs, 'review_rows_moved', n_review,
    'tour_links_moved', n_tour_moved, 'tour_links_duplicate_dropped', n_tour_dup);

  insert into public.edition_changes (edition_id, actor, reason, before, after)
  values (keep_id, coalesce(nullif(p_actor, ''), 'system'), p_reason,
          jsonb_build_object('merged_edition', to_jsonb(v_drop)),
          jsonb_build_object('merged_into', keep_id) || v_summary);

  delete from public.event_editions where id = drop_id;

  return v_summary;
end;
$$;

revoke all on function public.merge_editions(text, text, text, text) from public, anon, authenticated;
grant execute on function public.merge_editions(text, text, text, text) to service_role;

-- Check (run after applying; expect true):
--   select prosrc like '%tour_edition_links%' from pg_proc where proname = 'merge_editions';

-- Rollback: re-run 0042_merge_editions.sql (merges of editions with tour links then fail again).
