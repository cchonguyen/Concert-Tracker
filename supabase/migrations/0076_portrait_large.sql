-- Large (640 px) artist portrait variant (docs/specs/artist-photo-showcase.md §1, Slice 62.1).
-- Shared catalog metadata only: never holds personal fields or member IDs.
--   portrait_key_lg      R2 key of the 640 px variant (artists/<hash>-640.webp), null when none yet.
--   lg_width             short side of the stored large variant; 0 means "checked, no large image exists".
--   portrait_keep_small  owner marks a portrait as not a photo (e.g. a drawing): never shown large.

alter table public.canonical_artist_portraits
  add column if not exists portrait_key_lg text,
  add column if not exists lg_width int,
  add column if not exists portrait_keep_small boolean not null default false;

-- Backfill picker for the large variant: ready, unlocked Spotify portraits with no large
-- variant and no "none found" marker, most-seen artists first (same order as 0073).
create or replace function public.portraits_needing_large(
  p_limit int
)
returns table (
  artist_key text,
  spotify_id text
)
language sql
stable
set search_path = ''
as $$
  select p.artist_key, p.spotify_id
  from public.canonical_artist_portraits p
  left join (
    select artist_key, count(distinct edition_id) as edition_count
    from public.performances
    group by artist_key
  ) perf
    on perf.artist_key = p.artist_key
  where p.portrait_status = 'ready'
    and p.portrait_source = 'spotify'
    and p.spotify_id is not null
    and not p.portrait_locked
    and p.portrait_key_lg is null
    and p.lg_width is null
  order by coalesce(perf.edition_count, 0) desc, p.artist_key asc
  limit greatest(coalesce(p_limit, 0), 0);
$$;

revoke all on function public.portraits_needing_large(int) from public, anon, authenticated;
grant execute on function public.portraits_needing_large(int) to service_role;
