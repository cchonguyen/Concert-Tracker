-- 0074: "Same artist?" list (docs/specs/artist-data-hygiene.md).
-- artist_id_collisions: the lookup found an artist's MusicBrainz ID already on another artist (it used to drop the ID
-- silently). artist_not_same: pairs the owner answered "Different", so the finder never proposes them again.
-- Shared catalog only, no personal fields. Owner routes use the service role; members have no access.

create table if not exists public.artist_id_collisions (
  artist_key text not null references public.canonical_artists(key) on delete cascade on update cascade,
  other_key text not null references public.canonical_artists(key) on delete cascade on update cascade,
  mbid text not null,
  found_at timestamptz not null default now(),
  primary key (artist_key, other_key),
  check (artist_key <> other_key)
);

create table if not exists public.artist_not_same (
  a_key text not null references public.canonical_artists(key) on delete cascade on update cascade,
  b_key text not null references public.canonical_artists(key) on delete cascade on update cascade,
  decided_at timestamptz not null default now(),
  primary key (a_key, b_key),
  check (a_key < b_key)
);

alter table public.artist_id_collisions enable row level security;
alter table public.artist_not_same enable row level security;
revoke all on public.artist_id_collisions from anon, authenticated;
revoke all on public.artist_not_same from anon, authenticated;
