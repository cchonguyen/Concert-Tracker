-- Canonical artist portraits (docs/specs/artist-portraits.md, ADR-011).
-- Dedicated sibling table to avoid altering canonical_artists or the 0037/0061/0062 RPC projections.
-- Shared catalog metadata only: never holds personal fields or member IDs.

create table if not exists public.canonical_artist_portraits (
  artist_key text primary key references public.canonical_artists(key) on delete cascade,
  mbid text,
  portrait_status text not null check (portrait_status in ('ready', 'missing', 'failed', 'suppressed')),
  portrait_key text,
  portrait_key_96 text,
  portrait_source text check (portrait_source in ('spotify', 'manual', 'none')),
  spotify_id text,
  portrait_locked boolean not null default false,
  portrait_fetched_at timestamptz,
  portrait_error text,
  source_url text,
  width int,
  height int,
  mime text,
  retry_after timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists canonical_artist_portraits_status_idx
  on public.canonical_artist_portraits (portrait_status);

create index if not exists canonical_artist_portraits_retry_idx
  on public.canonical_artist_portraits (retry_after)
  where retry_after is not null and not portrait_locked;

alter table public.canonical_artist_portraits enable row level security;

drop policy if exists "members_read" on public.canonical_artist_portraits;
create policy "members_read"
  on public.canonical_artist_portraits
  for select to authenticated
  using (true);
