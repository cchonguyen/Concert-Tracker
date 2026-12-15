-- 0085: surprise guests on shared performances (docs/specs/surprise-guests.md, Slice 76.5).
-- A surprise guest is an artist who came out unannounced during another act's set. It is a modifier on the host
-- performance, never a performance of its own, so it never counts as seeing the artist.
--
-- performances.guests holds [{ "artistKey", "name", "verification": "candidate" | "verified", "sources": [...] }].
-- Kept on the row so an edition still loads in one query. Every artistKey is a canonical_artists key (the app
-- creates it like any new act). No personal field is ever stored here.
--
-- Safe to run once on live data: the column is added with an empty default, and the two 0037 functions that copy
-- performance rows during artist rename, merge and undo learn the column, so those changes keep a row's guests.
-- Remapping a renamed or merged guest key inside guests is done by the app when it builds the change plan.
-- canonical_json_perf reads a missing guests value as [] so a change plan built before the app sends guests still
-- matches the stored rows (jsonb_populate_recordset leaves absent keys null, not the column default).
-- Known gap: canonical_artist_cleanup's B2B split (0062) makes new rows without guests; split rows had none today.

alter table public.performances add column if not exists guests jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'performances_guests_is_array') then
    alter table public.performances add constraint performances_guests_is_array check (jsonb_typeof(guests) = 'array');
  end if;
end;
$$;

create or replace function public.canonical_json_perf(p performances)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', p.id, 'edition_id', p.edition_id, 'artist_key', p.artist_key, 'name', p.name,
    'days', p.days, 'stages', p.stages, 'status', p.status, 'billing', p.billing,
    'confidence', p.confidence, 'sources', p.sources, 'slot_id', p.slot_id,
    'alias', p.alias, 'b2b', p.b2b, 'set', p."set",
    'guests', coalesce(p.guests, '[]'::jsonb)
  );
$$;

create or replace function public.canonical_artist_write(p_entry jsonb, p_from text, p_to text, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c jsonb := p_entry -> 'canonical';
  v_touched uuid[] := array(select elem::uuid from jsonb_array_elements_text(coalesce(c -> 'ownerTouched', '[]')) elem);
  v_owned int;
  v_events int;
begin
  update canonical_artists set mbid = null
   where key in (select x ->> 'key' from jsonb_array_elements(coalesce(c #> array['artists', p_from], '[]')) x)
     and mbid is not null;
  delete from performances
   where id in (select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(c #> array['performances', p_from], '[]')) x);
  delete from canonical_artists
   where key in (select x ->> 'key' from jsonb_array_elements(coalesce(c #> array['artists', p_from], '[]')) x);
  delete from artist_aliases
   where alias_normalized in (select x ->> 'alias' from jsonb_array_elements(coalesce(c #> array['aliases', p_from], '[]')) x);

  insert into canonical_artists (key, name, mbid, resolved_at)
  select r.key, r.name, r.mbid, r.resolved_at
    from jsonb_populate_recordset(null::canonical_artists, coalesce(c #> array['artists', p_to], '[]')) r;

  insert into performances (id, edition_id, artist_key, name, days, stages, status, billing, confidence, sources,
                            slot_id, alias, b2b, "set", guests)
  select r.id, r.edition_id, r.artist_key, r.name, r.days, r.stages, r.status, r.billing, r.confidence, r.sources,
         r.slot_id, r.alias, r.b2b, r."set", coalesce(r.guests, '[]'::jsonb)
    from jsonb_populate_recordset(null::performances, coalesce(c #> array['performances', p_to], '[]')) r;

  insert into artist_aliases (alias_normalized, canonical_name)
  select x ->> 'alias', x ->> 'name'
    from jsonb_array_elements(coalesce(c #> array['aliases', p_to], '[]')) x;

  if p_user_id is null then
    update entities t
       set kind = r.kind, name = r.name, name_normalized = r.name_normalized,
           attrs = r.attrs, merged_into_id = r.merged_into_id, updated_at = now()
      from jsonb_populate_recordset(null::entities, coalesce(c #> array['owner', p_to], '[]')) r
     where t.id = r.id;
  else
    update user_entities t
       set kind = r.kind, name = r.name, name_normalized = r.name_normalized,
           attrs = r.attrs, merged_into_id = r.merged_into_id, updated_at = now()
      from jsonb_populate_recordset(null::user_entities, coalesce(c #> array['owner', p_to], '[]')) r
     where t.user_id = p_user_id and t.id = r.id;
  end if;
  get diagnostics v_owned = row_count;
  if v_owned <> jsonb_array_length(coalesce(c #> array['owner', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  -- Owner aliases and links of the touched records: replaced as sets, after the entity rows they point at are written.
  if p_user_id is null then
    delete from entity_aliases where entity_id = any(v_touched);
    insert into entity_aliases (entity_id, kind, alias_normalized)
    select (x ->> 'entity_id')::uuid, x ->> 'kind', x ->> 'alias'
      from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_to], '[]')) x;

    delete from entity_links where from_id = any(v_touched) or to_id = any(v_touched);
    insert into entity_links (from_id, to_id, role, created_at)
    select (x ->> 'from_id')::uuid, (x ->> 'to_id')::uuid, x ->> 'role',
           coalesce((x ->> 'created_at')::timestamptz, now())
      from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_to], '[]')) x;
  else
    delete from user_entity_aliases where user_id = p_user_id and entity_id = any(v_touched);
    insert into user_entity_aliases (user_id, entity_id, kind, companion_token)
    select p_user_id, (x ->> 'entity_id')::uuid, x ->> 'kind', x ->> 'alias'
      from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_to], '[]')) x;

    delete from user_entity_links where user_id = p_user_id and (from_id = any(v_touched) or to_id = any(v_touched));
    insert into user_entity_links (user_id, from_id, to_id, role, created_at)
    select p_user_id, (x ->> 'from_id')::uuid, (x ->> 'to_id')::uuid, x ->> 'role',
           coalesce((x ->> 'created_at')::timestamptz, now())
      from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_to], '[]')) x;
  end if;

  -- Event seen text: only the seen column of rows already in the plan. No rows are inserted or deleted.
  update logged_events e
     set seen = x -> 'seen', updated_at = now()
    from jsonb_array_elements(coalesce(c #> array['events', p_to], '[]')) x
   where e.id = (x ->> 'id') and (p_user_id is null or e.user_id = p_user_id);
  get diagnostics v_events = row_count;
  if v_events <> jsonb_array_length(coalesce(c #> array['events', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;
end;
$$;

