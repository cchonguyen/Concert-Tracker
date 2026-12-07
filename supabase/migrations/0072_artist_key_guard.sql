-- 0072: artist key guard (docs/specs/artist-data-hygiene.md, slice 60.3).
-- 1. Re-key artists whose key still holds letters that normalizeName now folds (ł ø æ ...),
--    through canonical_artist_cleanup 'rename', which keeps the old key as an alias and moves
--    lineup rows, seen lists and genres.
-- 2. Remove the 3 leftover duplicate lineup rows from the 2026-12-07 cleanup (approved by Charlie).
-- 3. Refuse non-standard artist keys from now on (trigger), and tie performances.artist_key to
--    canonical_artists(key).

-- translate() maps by position: ł→l, ø→o, đ→d, ð→d, ı→i, ħ→h, ŧ→t.
create or replace function public.artist_key_fold(p text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select btrim(regexp_replace(
    replace(replace(replace(replace(
      translate(lower(p), 'łøđðıħŧ', 'loddiht'),
      'æ', 'ae'), 'œ', 'oe'), 'ß', 'ss'), 'þ', 'th'),
    '\s+', ' ', 'g'))
$$;

-- The stored key form that normalizeName (src/server/lineup/normalizeName.ts) produces.
create or replace function public.artist_key_is_standard(p text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p is not null
     and p <> ''
     and p = lower(p)
     and p = btrim(p)
     and p !~ '\s{2,}'
     and p !~ '[!-/:-@\[-`{-~]'
     and p !~ '[łøæœßđðþıħŧ]'
     and p !~ '[àáâãäåāăąçćĉċčďèéêëēĕėęěĝğġģĥìíîïĩīĭįĵķĺļľñńņňòóôõöōŏőŕŗřśŝşšţťùúûüũūŭůűųŵýÿŷźżž]'
$$;

-- 1. Re-key.
do $$
declare
  v_rows jsonb;
  v_report jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'status', 'rename',
           'artist', a.name,
           'artistKey', a.key,
           'mbid', a.mbid,
           'canonicalArtist', a.name,
           'canonicalNewKey', public.artist_key_fold(a.key),
           'line', row_number
         )), '[]'::jsonb)
    into v_rows
  from (
    select a.*, row_number() over (order by a.key) as row_number
    from public.canonical_artists a
    where a.key ~ '[łøæœßđðþıħŧ]'
      and not exists (select 1 from public.canonical_artists b where b.key = public.artist_key_fold(a.key))
  ) a;

  if jsonb_array_length(v_rows) > 0 then
    v_report := public.canonical_artist_cleanup(v_rows, false, 'system:artist-key-guard', 'Re-key folded letters (migration 0072)');
    if jsonb_array_length(coalesce(v_report->'failedResolutions', '[]'::jsonb)) > 0 then
      raise exception 'artist re-key failed: %', v_report->'failedResolutions';
    end if;
  end if;
end $$;

-- 2. Leftover duplicates: a second Niiko x Swae / SOB X RBE row in a slot of its own next to the act's own row.
delete from public.performances
where id in (
  'fc73029d-07e7-4e71-94ec-7489b462a2ce',
  '74d15587-5bde-46cb-a348-78d712da372c',
  'b7433db1-1919-4e57-94e2-5ea1721dc368'
);

-- 3. Guard.
create or replace function public.canonical_artists_key_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if not public.artist_key_is_standard(new.key) then
    raise exception 'artist key "%" is not in the standard form (lowercase, folded letters, no punctuation)', new.key
      using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists canonical_artists_key_guard on public.canonical_artists;
create trigger canonical_artists_key_guard
  before insert or update of key on public.canonical_artists
  for each row execute function public.canonical_artists_key_guard();

-- Lineup rows always point at a stored artist. Deferred so a function may write the artist later in the same transaction.
alter table public.performances drop constraint if exists performances_artist_key_fkey;
alter table public.performances
  add constraint performances_artist_key_fkey
  foreign key (artist_key) references public.canonical_artists(key)
  on update cascade
  deferrable initially deferred;
