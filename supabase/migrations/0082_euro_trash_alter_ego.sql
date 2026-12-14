-- 0082: split "€URO TRA$H" back out of "YELLOW CLAW" as its alter ego (approved by Charlie 2026-12-11, issue #1557).
-- The 2026-11-04 merge joined two artists with different MusicBrainz IDs, which the merge rule now refuses
-- (docs/specs/artist-data-hygiene.md, "Different IDs never merge"). Its own undo refuses because the records changed since.
--
-- State checked 2026-12-11: "Euro Tra$h" (key `euro tra h`, MBID 18a7b523-...) already exists with its own 2022 set.
-- The 2025 EDC Las Vegas €URO TRA$H set (May 17, Beatbox Art Car) sits inside YELLOW CLAW's row there as a second
-- source, and the alias `uro tra h` points at YELLOW CLAW. No member's seen list names either artist on that edition.
--
-- This writes one logged canonical artist change (user_entity_history, the owner's, undoable from Manage like any
-- other), the same way canonical_apply_artist_change does:
--   1. YELLOW CLAW's row on 2025 EDC Las Vegas keeps only its own YELLOW CLAW source.
--   2. A new Euro Tra$h row holds the €URO TRA$H set and its source, verbatim.
--   3. The alias `uro tra h` points at Euro Tra$h.
-- Then Euro Tra$h is linked as an alter ego of Yellow Claw (canonical_artists.alter_ego_of, as the cleanup's
-- link_alter_ego does). If any of these records changed before this runs, it changes nothing and says so.

do $$
declare
  v_uid uuid := '42153c1e-0d9b-4c47-9a89-b4d0d9116214';
  v_yc jsonb;
  v_yc_after jsonb;
  v_new jsonb;
  v_entry jsonb;
begin
  select to_jsonb(p) into v_yc from public.performances p
   where p.id = 'f731af40-af51-47a0-9e33-fb1d3c854335'
     and p.edition_id = 'c857357f-9f69-4747-af68-16cff7fe76b1'
     and p.artist_key = 'yellow claw';
  if v_yc is null
     or not exists (select 1 from public.canonical_artists where key = 'euro tra h' and mbid = '18a7b523-b623-4a5a-bc18-283f4d9cd5c8')
     or exists (select 1 from public.performances where edition_id = 'c857357f-9f69-4747-af68-16cff7fe76b1' and artist_key = 'euro tra h')
     or (select count(*) from jsonb_array_elements(v_yc -> 'sources') s where s ->> 'quotedSpan' = '€URO TRA$H') <> 1
     or (select canonical_name from public.artist_aliases where alias_normalized = 'uro tra h') is distinct from 'YELLOW CLAW' then
    raise notice '0082: records changed since 2026-12-11; nothing written';
    return;
  end if;

  v_yc_after := jsonb_set(v_yc, '{sources}',
    (select jsonb_agg(s) from jsonb_array_elements(v_yc -> 'sources') s where s ->> 'quotedSpan' <> '€URO TRA$H'));
  v_new := v_yc || jsonb_build_object(
    'id', gen_random_uuid(), 'artist_key', 'euro tra h', 'name', '€URO TRA$H',
    'days', jsonb_build_array('2025-05-17'), 'stages', jsonb_build_array('Beatbox Art Car'),
    'status', 'billed', 'billing', null, 'confidence', 0.998,
    'sources', (select jsonb_agg(s) from jsonb_array_elements(v_yc -> 'sources') s where s ->> 'quotedSpan' = '€URO TRA$H'),
    'slot_id', null, 'alias', null, 'set', null);

  v_entry := jsonb_build_object(
    'id', gen_random_uuid(),
    'operation', 'canonical-merge',
    'createdAt', now(),
    'summary', 'Split "€URO TRA$H" (2025 EDC Las Vegas set) out of "YELLOW CLAW" into "Euro Tra$h", its alter ego (different MusicBrainz IDs)',
    'canonical', jsonb_build_object(
      -- Keyed by the merged spelling, which has no artist row: the change then touches only the rows it lists,
      -- and never deletes and re-inserts an artist record (which would drop its picture and genres).
      'key', 'uro tra h',
      'artists', jsonb_build_object('before', '[]'::jsonb, 'after', '[]'::jsonb),
      'performances', jsonb_build_object('before', jsonb_build_array(v_yc), 'after', jsonb_build_array(v_yc_after, v_new)),
      'aliases', jsonb_build_object(
        'before', jsonb_build_array(jsonb_build_object('alias', 'uro tra h', 'name', 'YELLOW CLAW')),
        'after', jsonb_build_array(jsonb_build_object('alias', 'uro tra h', 'name', 'Euro Tra$h'))),
      'owner', jsonb_build_object('before', '[]'::jsonb, 'after', '[]'::jsonb),
      'events', jsonb_build_object('before', '[]'::jsonb, 'after', '[]'::jsonb),
      'ownerTouched', '[]'::jsonb,
      'activity', '[]'::jsonb));

  perform public.canonical_artist_lock(v_entry, v_uid);
  if public.canonical_artist_state(v_entry, 'db', v_uid) is distinct from public.canonical_artist_state(v_entry, 'before', v_uid) then
    raise notice '0082: records changed since 2026-12-11; nothing written';
    return;
  end if;

  insert into public.user_entity_history (user_id, id, operation, manifest, created_at)
  values (v_uid, (v_entry ->> 'id')::uuid, 'canonical-merge', v_entry, now());
  perform public.canonical_artist_write(v_entry, 'before', 'after', v_uid);

  update public.canonical_artists set alter_ego_of = 'yellow claw' where key = 'euro tra h';
end $$;

-- Check after applying:
--   select artist_key, name, days, stages from public.performances where edition_id = 'c857357f-9f69-4747-af68-16cff7fe76b1' and artist_key in ('yellow claw', 'euro tra h');
--   select key, alter_ego_of from public.canonical_artists where key = 'euro tra h';
--   select canonical_name from public.artist_aliases where alias_normalized = 'uro tra h';
