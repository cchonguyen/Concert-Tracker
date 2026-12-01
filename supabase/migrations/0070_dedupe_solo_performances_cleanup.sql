-- 0070: Fixed solo-artist dedupe cleanup and merge_editions function.
-- Replaces 0069's ungrouped p.artist_key reference with a two-step dup_groups -> solo_dups CTE.

-- Part A: Update merge_editions so solo performances (no b2b partners) also deduplicate
-- across artist_key casing/whitespace and differing slot_id values.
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
      where k.edition_id = keep_id
        and (
          (k.artist_key = d.artist_key and coalesce(k.slot_id, '') = coalesce(d.slot_id, ''))
          or (
            (d.b2b is null or coalesce(array_length(d.b2b, 1), 0) = 0)
            and (k.b2b is null or coalesce(array_length(k.b2b, 1), 0) = 0)
            and lower(trim(k.artist_key)) = lower(trim(d.artist_key))
          )
        )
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

  -- Tour links (0066): remove the dropped edition's link where its series already links the kept edition, move the rest.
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

-- Part B: Idempotent cleanup of existing duplicate solo artist rows in public.performances.
with dup_groups as (
  select
    p.edition_id,
    lower(trim(p.artist_key)) as norm_key,
    (array_agg(p.id order by
      (p.artist_key = lower(trim(p.artist_key))) desc,
      (p.verification = 'verified') desc,
      p.confidence desc,
      p.id asc
    ))[1] as winner_id,
    case when bool_or(p.verification = 'verified') then 'verified' else 'candidate' end as merged_verification,
    max(p.confidence) as merged_confidence,
    (array_agg(p.billing order by (p.billing is not null) desc, (p.artist_key = lower(trim(p.artist_key))) desc, p.id asc))[1] as merged_billing
  from public.performances p
  where p.b2b is null or coalesce(array_length(p.b2b, 1), 0) = 0
  group by p.edition_id, lower(trim(p.artist_key))
  having count(*) > 1
),
solo_dups as (
  select
    dg.edition_id,
    dg.norm_key,
    dg.winner_id,
    dg.merged_verification,
    dg.merged_confidence,
    dg.merged_billing,
    coalesce((
      select array_agg(distinct d order by d)
      from public.performances p2, unnest(p2.days) d
      where p2.edition_id = dg.edition_id
        and (p2.b2b is null or coalesce(array_length(p2.b2b, 1), 0) = 0)
        and lower(trim(p2.artist_key)) = dg.norm_key
    ), '{}') as merged_days,
    coalesce((
      select array_agg(distinct s order by s)
      from public.performances p2, unnest(p2.stages) s
      where p2.edition_id = dg.edition_id
        and (p2.b2b is null or coalesce(array_length(p2.b2b, 1), 0) = 0)
        and lower(trim(p2.artist_key)) = dg.norm_key
    ), '{}') as merged_stages
  from dup_groups dg
),
updated_winners as (
  update public.performances w
  set
    verification = sd.merged_verification,
    confidence = sd.merged_confidence,
    billing = coalesce(w.billing, sd.merged_billing),
    days = sd.merged_days,
    stages = sd.merged_stages
  from solo_dups sd
  where w.id = sd.winner_id
  returning w.edition_id, sd.norm_key, sd.winner_id
),
deleted_dups as (
  delete from public.performances p
  using solo_dups sd
  where p.edition_id = sd.edition_id
    and (p.b2b is null or coalesce(array_length(p.b2b, 1), 0) = 0)
    and lower(trim(p.artist_key)) = sd.norm_key
    and p.id <> sd.winner_id
  returning p.edition_id, p.artist_key
),
per_edition as (
  select
    edition_id,
    jsonb_agg(artist_key order by artist_key) as removed_keys,
    count(*) as removed_count
  from deleted_dups
  group by edition_id
)
insert into public.edition_changes (edition_id, actor, reason, before, after)
select
  pe.edition_id,
  'owner',
  'dedupe: removed duplicate solo artist rows',
  jsonb_build_object('duplicateSoloKeys', pe.removed_keys),
  jsonb_build_object('removedCount', pe.removed_count)
from per_edition pe;
