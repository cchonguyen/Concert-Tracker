-- 0080: a brand may have several organizers (docs/specs/multi-organizer-brands.md).
-- Additive and idempotent. Charlie applies it in the Supabase SQL editor before the code that reads
-- organization_ids deploys.
--
-- brands.organization_ids holds every organizer, in order. brands.organization_id stays and the app keeps it
-- equal to the first id (or null), so its foreign key and older reads keep working.

alter table public.brands
  add column if not exists organization_ids uuid[] not null default '{}'::uuid[];

update public.brands
set organization_ids = array[organization_id]
where organization_id is not null
  and organization_ids = '{}'::uuid[];

create index if not exists brands_organization_ids_idx on public.brands using gin (organization_ids);

-- One-off fix (Charlie, 2026-12-09): the organizer "Tomorrowland & Insomniac" is two organizers.
-- The combined record becomes "Tomorrowland" (same id, shared record and the owner's copy), and the one brand that
-- used it, CORE Los Angeles, gets Tomorrowland and Insomniac. The brand change is written to brand_history so it can
-- be undone in Manage. Every step checks the names first, so re-running it changes nothing.
do $$
declare
  combined constant uuid := 'b7ced511-71fe-48bc-8974-cb170dcba8e3';
  insomniac constant uuid := '9492845d-53d2-490b-8a2a-e8978c8f4a93';
  core constant uuid := '9ff8e4fb-bcc7-4648-b3b5-9042fc2bd46a';
  b record;
begin
  update public.entities
  set name = 'Tomorrowland', name_normalized = 'tomorrowland', updated_at = now()
  where id = combined and name = 'Tomorrowland & Insomniac';

  update public.user_entities
  set name = 'Tomorrowland', name_normalized = 'tomorrowland', updated_at = now()
  where id = combined and name = 'Tomorrowland & Insomniac';

  select id, name, aliases, organization_ids into b from public.brands where id = core;
  if found
     and b.organization_ids = array[combined]
     and exists (select 1 from public.entities where id = insomniac and kind = 'organization' and merged_into_id is null)
  then
    update public.brands
    set organization_ids = array[combined, insomniac], organization_id = combined, updated_at = now()
    where id = core;

    insert into public.brand_history (id, operation, brand_id, merged_from_id, manifest)
    values (
      gen_random_uuid(),
      'organization',
      core,
      null,
      jsonb_build_object(
        'operation', 'organization',
        'brandId', core,
        'before', jsonb_build_object('name', b.name, 'aliases', to_jsonb(b.aliases), 'organizationIds', jsonb_build_array(combined)),
        'after', jsonb_build_object('name', b.name, 'aliases', to_jsonb(b.aliases), 'organizationIds', jsonb_build_array(combined, insomniac)),
        'seriesMoved', '[]'::jsonb,
        'at', to_jsonb(now())
      )
    );
  end if;
end $$;
