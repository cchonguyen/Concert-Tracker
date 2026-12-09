-- 0078: festivals import log (docs/specs/festivals-import.md, slice 64.1).
-- Additive and idempotent. Charlie applies it in the Supabase SQL editor before the code that writes it deploys.
-- Every new table has row level security on, no policies and no anon or member grant. The server's service key
-- does all reads and writes. No personal field is stored: batches keep counts only, never row text.

-- 1. One row per uploaded festivals file.
create table if not exists public.festival_import_batches (
  id uuid primary key default gen_random_uuid(),
  actor text not null,
  filename text,
  row_count int not null check (row_count >= 0),
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  undone_at timestamptz
);

-- 2. Append-only log of everything a batch created, filled or ticked. Undo reads it newest first.
create table if not exists public.festival_import_changes (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.festival_import_batches (id) on delete restrict,
  table_name text not null check (table_name in ('event_series', 'brands', 'entities', 'event_editions', 'canonical_artists')),
  row_key jsonb not null,
  action text not null check (action in ('created', 'filled', 'ticked')),
  old_value jsonb,
  new_value jsonb,
  edition_change_id text,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists festival_import_changes_batch_idx
  on public.festival_import_changes (batch_id, created_at);

create or replace function public.festival_import_changes_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'festival_import_changes is append-only: delete refused';
  end if;
  -- Only undone_at may change, and only from null to a time.
  if old.undone_at is null and new.undone_at is not null
     and (new.id, new.batch_id, new.table_name, new.row_key, new.action, new.old_value, new.new_value,
          new.edition_change_id, new.created_at)
       is not distinct from
         (old.id, old.batch_id, old.table_name, old.row_key, old.action, old.old_value, old.new_value,
          old.edition_change_id, old.created_at) then
    return new;
  end if;
  raise exception 'festival_import_changes is append-only: only undone_at may be set, once';
end;
$$;
drop trigger if exists festival_import_changes_append_only on public.festival_import_changes;
create trigger festival_import_changes_append_only before update or delete on public.festival_import_changes
  for each row execute function public.festival_import_changes_append_only();

-- 3. Row level security: on, no policies, service key only.
alter table public.festival_import_batches enable row level security;
alter table public.festival_import_changes enable row level security;

revoke all on public.festival_import_batches, public.festival_import_changes from public, anon, authenticated;
grant select, insert, update, delete on public.festival_import_batches, public.festival_import_changes to service_role;

revoke all on function public.festival_import_changes_append_only() from public, anon, authenticated;
