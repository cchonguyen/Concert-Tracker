-- Tour ingestion v1 (docs/specs/tour-ingestion-v1.md, slice 54.1).
-- Additive and idempotent: safe to run twice. Charlie applies it; the slices that need it wait until he says so.
-- Every new table has row level security on, no policies and no anon or member grant. The server's service key
-- does all reads and writes. Functions are revoked from public, anon and authenticated.
-- Nothing here references public.unaccent: the extensions live in the `extensions` schema.

-- 1. Extensions (trigram similarity for name and place matching).
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- 2. Existing tables gain the columns the tour work needs.
alter table public.event_series add column if not exists coverage_status text not null default 'draft';
alter table public.event_series drop constraint if exists event_series_coverage_status_check;
alter table public.event_series add constraint event_series_coverage_status_check
  check (coverage_status in ('draft', 'partial', 'verified_complete'));

alter table public.venue_aliases add column if not exists alias text;
create index if not exists venue_aliases_alias_trgm_idx
  on public.venue_aliases using gin (alias_normalized extensions.gin_trgm_ops);

create index if not exists canonical_artists_key_trgm_idx
  on public.canonical_artists using gin (key extensions.gin_trgm_ops);

alter table public.logged_events add column if not exists excluded_edition_ids text[] not null default '{}';

-- review_queue gains the missing-night report kind. Payload: { seriesSlug, date, venueText } only.
alter table public.review_queue drop constraint if exists review_queue_kind_check;
alter table public.review_queue add constraint review_queue_kind_check
  check (kind in ('override', 'merge_suggestion', 'provisional', 'formatting', 'failed_lookup', 'lineup_proposal', 'tour_stop'));

-- 3. Import batches: one row per tour upload. summary holds counts per outcome, never row text.
create table if not exists public.tour_import_batches (
  id uuid primary key default gen_random_uuid(),
  series_slug text not null references public.event_series(slug) on delete cascade,
  actor text not null,
  filename text,
  row_count integer not null,
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- 4. Tour stops that link to an edition, or hold a placeholder for a festival slot not yet in the archive.
create table if not exists public.tour_edition_links (
  id uuid primary key default gen_random_uuid(),
  series_slug text not null references public.event_series(slug) on delete cascade,
  edition_id text references public.event_editions(id) on delete set null,
  stop_type text not null check (stop_type in ('headline_stop', 'festival_slot', 'residency', 'support_slot')),
  leg_name text,
  weekends int[] not null default '{}',
  placeholder_date date,
  placeholder_end_date date,
  placeholder_event_name text,
  placeholder_city text,
  placeholder_region text,
  placeholder_country text,
  placeholder_key text,
  status text not null default 'scheduled' check (status in ('scheduled', 'postponed', 'cancelled')),
  source_url text,
  notes text,
  needs_location_review boolean not null default false,
  import_batch_id uuid references public.tour_import_batches(id) on delete set null,
  created_at timestamptz not null default now(),
  check (edition_id is not null or placeholder_date is not null)
);
create unique index if not exists tour_edition_links_edition_uidx
  on public.tour_edition_links (series_slug, edition_id) where edition_id is not null;
create unique index if not exists tour_edition_links_placeholder_uidx
  on public.tour_edition_links (series_slug, placeholder_key) where edition_id is null;

-- 5. Primary tour artists, chosen by the owner in the upload header. Never read from list order.
create table if not exists public.series_artists (
  series_slug text not null references public.event_series(slug) on delete cascade,
  artist_key text not null references public.canonical_artists(key) on delete cascade,
  role text not null check (role in ('headliner', 'co_headliner', 'leg_partner')),
  leg_name text not null default '',
  primary key (series_slug, artist_key, leg_name)
);

-- 6. Append-only change log for tour rows. Undo sets undone_at; nothing else changes.
create table if not exists public.tour_changes (
  id uuid primary key default gen_random_uuid(),
  table_name text not null check (table_name in ('tour_edition_links', 'series_artists')),
  row_key jsonb not null,
  old_value jsonb,
  new_value jsonb,
  actor text not null,
  reason text,
  import_batch_id uuid,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);

create or replace function public.tour_changes_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'tour_changes is append-only: delete refused';
  end if;
  -- Only undone_at may change, and only from null to a time.
  if old.undone_at is null and new.undone_at is not null
     and (new.id, new.table_name, new.row_key, new.old_value, new.new_value, new.actor, new.reason,
          new.import_batch_id, new.created_at)
       is not distinct from
         (old.id, old.table_name, old.row_key, old.old_value, old.new_value, old.actor, old.reason,
          old.import_batch_id, old.created_at) then
    return new;
  end if;
  raise exception 'tour_changes is append-only: only undone_at may be set, once';
end;
$$;
drop trigger if exists tour_changes_append_only on public.tour_changes;
create trigger tour_changes_append_only before update or delete on public.tour_changes
  for each row execute function public.tour_changes_append_only();

-- 7. Row level security: on, no policies, service key only.
alter table public.tour_import_batches enable row level security;
alter table public.tour_edition_links enable row level security;
alter table public.series_artists enable row level security;
alter table public.tour_changes enable row level security;

revoke all on public.tour_import_batches, public.tour_edition_links, public.series_artists, public.tour_changes
  from anon, authenticated;
grant select, insert, update, delete on public.tour_import_batches, public.tour_edition_links,
  public.series_artists, public.tour_changes to service_role;

-- 8. tour_suggest: editions for the capture bar. Drafts are never offered.
--    Place matches the venue name, a venue alias, the city or the edition name by word similarity (0.6 or more).
--    The artist matches an act in performances or the edition's subject. p_place is the normalized place text,
--    computed in code (normalizeName), and p_artist_keys are resolved canonical keys.
create or replace function public.tour_suggest(
  p_artist_keys text[],
  p_place text,
  p_from date,
  p_to date,
  p_exclude text[],
  p_limit int
)
returns table (
  edition_id text,
  series_slug text,
  name text,
  start_date date,
  end_date date,
  venue_id text,
  venue text,
  city text,
  region text,
  country text,
  subject_key text,
  place_score real
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select
    e.id,
    e.series_slug,
    e.name,
    e.start_date,
    e.end_date,
    e.venue_id,
    coalesce(v.name, e.venue),
    coalesce(v.city, e.city),
    coalesce(v.region, e.region),
    coalesce(v.country, e.country),
    e.subject_key,
    greatest(
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(v.name, e.venue, ''))),
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(e.city, ''))),
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(e.name)),
      coalesce((
        select max(extensions.word_similarity(lower(coalesce(p_place, '')), a.alias_normalized))
        from public.venue_aliases a
        where a.venue_id = e.venue_id
      ), 0)
    )::real as place_score
  from public.event_editions e
  left join public.canonical_venues v on v.id = e.venue_id
  where e.status <> 'draft'
    and (
      e.subject_key = any (coalesce(p_artist_keys, '{}'::text[]))
      or exists (
        select 1 from public.performances p
        where p.edition_id = e.id and p.artist_key = any (coalesce(p_artist_keys, '{}'::text[]))
      )
    )
    and (
      (e.start_date between p_from and p_to)
      or (e.end_date is not null and e.start_date <= p_to and e.end_date >= p_from)
    )
    and not (e.id = any (coalesce(p_exclude, '{}'::text[])))
    and greatest(
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(v.name, e.venue, ''))),
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(e.city, ''))),
      extensions.word_similarity(lower(coalesce(p_place, '')), lower(e.name))
    ) >= 0.6
  order by place_score desc, e.start_date asc, e.id asc
  limit greatest(coalesce(p_limit, 20), 1);
$$;

-- 9. tour_commit: writes one batch in one transaction. p_batch carries full rows (every column) for
--    'batch' (object), 'links', 'artists' and 'changes' (arrays). Editions are saved beforehand through writeEdition.
--    Duplicate links and credits are skipped, so a re-upload adds nothing.
create or replace function public.tour_commit(p_batch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n_links int := 0;
  n_artists int := 0;
  n_changes int := 0;
begin
  if p_batch is null or jsonb_typeof(p_batch) <> 'object' then
    raise exception 'tour_commit: a batch object is required';
  end if;

  if p_batch ? 'batch' and jsonb_typeof(p_batch->'batch') = 'object' then
    insert into public.tour_import_batches
    select (r).* from jsonb_populate_record(null::public.tour_import_batches, p_batch->'batch') as r
    on conflict do nothing;
  end if;

  if p_batch ? 'links' then
    insert into public.tour_edition_links
    select (r).* from jsonb_populate_recordset(null::public.tour_edition_links, p_batch->'links') as r
    on conflict do nothing;
    get diagnostics n_links = row_count;
  end if;

  if p_batch ? 'artists' then
    insert into public.series_artists
    select (r).* from jsonb_populate_recordset(null::public.series_artists, p_batch->'artists') as r
    on conflict do nothing;
    get diagnostics n_artists = row_count;
  end if;

  if p_batch ? 'changes' then
    insert into public.tour_changes
    select (r).* from jsonb_populate_recordset(null::public.tour_changes, p_batch->'changes') as r;
    get diagnostics n_changes = row_count;
  end if;

  return jsonb_build_object('links', n_links, 'artists', n_artists, 'changes', n_changes);
end;
$$;

revoke all on function public.tour_suggest(text[], text, date, date, text[], int) from public, anon, authenticated;
grant execute on function public.tour_suggest(text[], text, date, date, text[], int) to service_role;
revoke all on function public.tour_commit(jsonb) from public, anon, authenticated;
grant execute on function public.tour_commit(jsonb) to service_role;
revoke all on function public.tour_changes_append_only() from public, anon, authenticated;

-- 10. merge_canonical_series also re-points tour rows (same body as 0046, plus the two tour steps).
create or replace function public.merge_canonical_series(
  p_keep_slug text,
  p_drop_slug text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_keep public.event_series%rowtype;
  v_drop public.event_series%rowtype;
  v_merged_kind text;
  v_merged_aliases text[];
  v_merged_brand text;
  v_merged_city text;
  v_merged_region text;
  v_merged_country text;
  v_merged_lineup_url text;
  v_merged_priority text[];
  v_merged_cf jsonb;
  n_editions int;
begin
  if p_keep_slug is null or p_drop_slug is null or btrim(p_keep_slug) = '' or btrim(p_drop_slug) = '' then
    raise exception 'merge_canonical_series: both slugs are required';
  end if;
  if p_keep_slug = p_drop_slug then
    raise exception 'merge_canonical_series: keep and drop slugs are the same';
  end if;

  -- Lock both rows in deterministic order to avoid deadlocks.
  perform 1 from public.event_series where slug in (p_keep_slug, p_drop_slug) order by slug for update;

  select * into v_keep from public.event_series where slug = p_keep_slug;
  if not found then
    raise exception 'merge_canonical_series: series % not found', p_keep_slug;
  end if;

  select * into v_drop from public.event_series where slug = p_drop_slug;
  if not found then
    raise exception 'merge_canonical_series: series % not found', p_drop_slug;
  end if;

  select coalesce(array_agg(x order by ord), '{}'::text[])
  into v_merged_aliases
  from (
    select distinct on (lower(btrim(val))) btrim(val) as x, ord
    from unnest(
      coalesce(v_keep.aliases, '{}'::text[])
      || coalesce(v_drop.aliases, '{}'::text[])
      || case
           when lower(btrim(v_drop.name)) <> lower(btrim(v_keep.name)) then array[v_drop.name]
           else '{}'::text[]
         end
    ) with ordinality as t(val, ord)
    where btrim(val) <> ''
    order by lower(btrim(val)), ord
  ) sub;

  v_merged_kind := coalesce(v_keep.kind, v_drop.kind, 'festival');
  v_merged_brand := coalesce(nullif(btrim(v_keep.brand), ''), nullif(btrim(v_drop.brand), ''));
  if v_merged_kind = 'tour' then
    v_merged_city := null;
    v_merged_region := null;
    v_merged_country := null;
  else
    v_merged_city := coalesce(nullif(btrim(v_keep.city), ''), nullif(btrim(v_drop.city), ''));
    v_merged_region := coalesce(nullif(btrim(v_keep.region), ''), nullif(btrim(v_drop.region), ''));
    v_merged_country := coalesce(nullif(btrim(v_keep.country), ''), nullif(btrim(v_drop.country), ''));
  end if;
  v_merged_lineup_url := coalesce(nullif(btrim(v_keep.lineup_url), ''), nullif(btrim(v_drop.lineup_url), ''));
  v_merged_priority := case
    when v_keep.source_priority is not null and coalesce(array_length(v_keep.source_priority, 1), 0) > 0
      then v_keep.source_priority
    else v_drop.source_priority
  end;
  v_merged_cf := coalesce(v_drop.clashfinder_slugs, '{}'::jsonb) || coalesce(v_keep.clashfinder_slugs, '{}'::jsonb);

  update public.event_series
  set
    kind = v_merged_kind,
    brand = v_merged_brand,
    city = v_merged_city,
    region = v_merged_region,
    country = v_merged_country,
    aliases = v_merged_aliases,
    lineup_url = v_merged_lineup_url,
    source_priority = v_merged_priority,
    clashfinder_slugs = v_merged_cf
  where slug = p_keep_slug;

  update public.event_editions
  set series_slug = p_keep_slug
  where series_slug = p_drop_slug;
  get diagnostics n_editions = row_count;

  -- Tour rows follow the kept series. A clash on a unique key raises and rolls the whole merge back.
  update public.tour_edition_links set series_slug = p_keep_slug where series_slug = p_drop_slug;
  insert into public.series_artists (series_slug, artist_key, role, leg_name)
  select p_keep_slug, artist_key, role, leg_name from public.series_artists where series_slug = p_drop_slug
  on conflict do nothing;
  delete from public.series_artists where series_slug = p_drop_slug;

  delete from public.event_series where slug = p_drop_slug;

  return jsonb_build_object(
    'keep_slug', p_keep_slug,
    'drop_slug', p_drop_slug,
    'editions_moved', n_editions,
    'aliases_count', coalesce(array_length(v_merged_aliases, 1), 0)
  );
end;
$$;

revoke all on function public.merge_canonical_series(text, text) from public, anon, authenticated;
grant execute on function public.merge_canonical_series(text, text) to service_role;
