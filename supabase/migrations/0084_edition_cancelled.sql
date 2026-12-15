-- An edition that was announced but did not happen (.spec/plans/data-hygiene.md).
-- A flag beside status, so a cancelled edition keeps its verified facts and is never offered as a match.
alter table public.event_editions add column if not exists cancelled boolean not null default false;
