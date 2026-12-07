-- Prioritize portrait backfill by distinct edition appearance count (Slice 59.7).
-- Returns eligible canonical artists needing a portrait ordered by distinct
-- edition appearances DESC, then key ASC, in a single service_role RPC call.

create or replace function public.artists_needing_portraits(
  p_limit int,
  p_now timestamptz default now()
)
returns table (
  key text,
  name text,
  mbid text,
  resolved_at timestamptz,
  alter_ego_of text
)
language sql
stable
set search_path = ''
as $$
  select
    a.key,
    a.name,
    a.mbid,
    a.resolved_at,
    a.alter_ego_of
  from public.canonical_artists a
  left join public.canonical_artist_portraits p
    on p.artist_key = a.key
  left join (
    select artist_key, count(distinct edition_id) as edition_count
    from public.performances
    group by artist_key
  ) perf
    on perf.artist_key = a.key
  where a.mbid is not null
    and (
      p.artist_key is null
      or (not p.portrait_locked and p.mbid is distinct from a.mbid)
      or (
        not p.portrait_locked
        and p.portrait_status = 'failed'
        and (p.retry_after is null or p.retry_after <= coalesce(p_now, now()))
      )
    )
  order by coalesce(perf.edition_count, 0) desc, a.key asc
  limit greatest(coalesce(p_limit, 0), 0);
$$;

revoke all on function public.artists_needing_portraits(int, timestamptz) from public, anon, authenticated;
grant execute on function public.artists_needing_portraits(int, timestamptz) to service_role;
