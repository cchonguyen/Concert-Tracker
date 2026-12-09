# Import festivals: many festivals from one CSV

Approved by Charlie, 2026-12-09. Plan: `.spec/plans/festivals-import.md`. Slices 65.1 to 65.10 in `.spec/PROGRESS.md`.

One CSV holds many festivals (for example every Los Angeles area festival), one row per edition or per weekend. One button in Manage > Global archive > Series loads it into the shared archive: series (`event_series`), editions (`event_editions`), brands (`brands`) and organizers (`entities`, kind `organization`). One "Undo this import" takes it all back.

This is the festival upload (`docs/specs/festival-import-v1.md`) run over many series at once. It reuses its parser, dry run, commit, 10-row chunks and subrequest budget (`src/server/tours/`). It does not rebuild them.

## What a row means

One row is one edition of one festival, or one weekend of an edition.

| Column | Required | Meaning |
| --- | --- | --- |
| `festival_name` (or `tour_name`) | yes | The festival series. Rows are grouped by it, then by `city`. |
| `brand` | no | The brand the series sits under (for example "Insomniac"). |
| `organizer` | no | The company behind the brand (an organization record). |
| `leg_name` | no | `Weekend 1`, `Weekend 2` sets the edition's weekend. Anything else is ignored. |
| `date` | yes | First day. Never inferred. A row without a full date is invalid. |
| `end_date` | no | Last day. Blank stays blank. |
| `event_name` | no | The edition's name. Blank gives "<festival> <year>", as today. |
| `venue`, `city`, `region`, `country` | no | Where. Blank stays blank. Venues match by exact name or alias only. |
| `status` | no | `scheduled`, `postponed` or `cancelled`. |
| `headliner` | no | Headliners, `;` between them. The column itself is the explicit billing marker, as in the festival upload. |
| `lineup` | no | Other acts, no billing. |
| `source_url` | no | Where the row came from. Stored on each act's source. |
| `notes` | no | Shown in the preview only. Never stored on a shared row. |

Rules that hold for every row:
- Never invent data. A blank cell stays blank. No dates, venues, acts or billing are guessed, and no website is fetched.
- Headliner and lineup may both be blank. The edition is then saved with no acts.
- `stop_type` and `primary_artists` are ignored if present.

## Acts and citations

Acts are saved exactly as the festival upload saves them (`actsOf` in `src/server/tours/commit.ts`): each act carries one source with `sourceType: 'user'`, `extractor: 'admin_curation'`, `evidence: 'billed'` and the row's `source_url`. This is the owner's curation, the same trusted source the festival upload and the manual lineup editor use. The owner's file is the source document; nothing is read by a model. Headliners get `billing: 'headliner'` because the column is the marker. Lineup acts get no billing.

## Matching (before anything is created)

All matching runs in the dry run and again in each commit chunk, on the server.

1. **Organizer:** exact `name_key` (normalizeName) or alias of an `entities` row of kind `organization`. Otherwise new.
2. **Brand:** exact `name_key` or alias of a `brands` row. Otherwise new.
3. **Series:** a `kind: festival` series by name, alias or festival key (the series slug key used by `matchSeries`), plus the same city. One series per city under its brand: "Beyond Wonderland" in San Bernardino and in Seattle are two series. A same-name series in another city is not a match. A tour series is never a match.
4. **Edition:** as the festival upload: an edition of the series that covers the row's date (`editionCoversDate`) or `matchEdition`; a second row for the same edition collapses into it (weekends merge). The "Same event?" check (slice 60.5) and the "Move or Link only" choice apply unchanged.

Ambiguous matches (two records with the same key) are never picked; the group is shown in the preview as a choice, and is skipped if Charlie does not pick.

## Fill empty only, and conflicts

- A matched record gets only fields that are empty today: series brand, city, region, country, aliases (added, never removed); brand organizer; edition end date, venue, city, region, country, status, weekends; acts are added, never removed.
- Conflicts are shown in the preview, archive value and file value side by side, archive value kept by default:
  - a series whose brand differs from the file's brand;
  - a brand whose organizer differs from the file's organizer;
  - an existing edition whose start date, end date or venue differs from the file.
- Charlie can tick the file value per conflict. A ticked value is written (logged, undoable). Nothing else is ever overwritten.
- Never renamed, merged or deleted: existing series, brands, organizers.

## Verified

Imported editions are Verified (owner import, ADR-010): new editions are saved `verified`, a matched provisional edition is promoted, as the festival upload does. Every edition write goes through `writeEdition` with actor `owner:<id>` and reason `Festivals import <batch id>`.

## Undo this import

One button on the finished screen, and on the batch in the import list, takes back everything the file did, newest change first:
- editions the file created are removed, acts it added are removed, fields it filled or Charlie ticked go back to their old value (through `undoEditionChange`, one call per logged edition change);
- series and brands the file created are removed, and fields it filled on existing ones go back. Organizations the file created stay, because shared organizer records are never deleted; undo lists them so Charlie can rename or merge them in Manage;
- artists the file created are removed only when no performance anywhere still points at them.

Undo never overwrites a later change: a field changed since the import (by anyone) is left as it is and listed as "changed since, kept". A created series, brand or organization that has gained other editions, series or brands since is kept and listed. Undo runs in the same 10-change rounds as the commit and can be re-run safely; a batch is marked undone only when every change is.

## Upload screen

- Manage > Global archive > Series shows **Import festivals** in the section header (not on a single series, unlike "Import a festival").
- **Copy AI prompt + CSV template:** two inputs, Region (default "Los Angeles area") and Years (for example `2025-2027`, default this year to next year). Copies a prompt and the header row. The prompt asks for one row per edition or weekend, dates and lineups from official pages only, blank when not known, and a `source_url` per row. No model is called inside the app.
- **Pick file** then **Preview:** groups by festival and city. Each group shows series new or matched, brand new or matched, organizer new or matched, then the rows with their outcome (new edition, fill, collapse, invalid). Conflicts carry a tick box "Use file value". Invalid rows say why.
- **Apply:** sends 10 rows per request with one batch id, a progress line, and resumes after a budget stop like the festival upload.
- **Done:** counts created and filled per kind, and **Undo this import**.
- Uses the shared UI (`src/components/ui/`), `PosterHeading`, `PostIt` for the "no guessing" note.

## Migration 0078 (`supabase/migrations/0078_festivals_import.sql`)

Additive, idempotent, RLS on with no policies, `service_role` only (revoke from public, anon, authenticated). Charlie applies it; the PR that adds it waits until he says it is applied, and later slices that write to it wait too.

1. `public.festival_import_batches`: `id uuid pk default gen_random_uuid()`, `actor text not null`, `filename text`, `row_count int not null`, `summary jsonb not null default '{}'` (counts only, never row text), `created_at timestamptz default now()`, `undone_at timestamptz`.
2. `public.festival_import_changes`: append-only log. `id uuid pk`, `batch_id uuid not null references festival_import_batches(id) on delete cascade`, `table_name text check in ('event_series','brands','entities','event_editions','canonical_artists')`, `row_key jsonb not null`, `action text check in ('created','filled','ticked')`, `old_value jsonb`, `new_value jsonb`, `edition_change_id text` (for `event_editions`, the `edition_changes` row to undo), `undone_at timestamptz`, `created_at timestamptz default now()`. Index on `(batch_id, created_at)`.
3. Trigger `festival_import_changes_append_only`: delete refused; update may only set `undone_at`, once (same pattern as `tour_changes` in 0065).
4. No change to existing tables. No personal field is stored.

## ARCHITECTURE.md sections to update

- `ARCHITECTURE.md`: a "Recent System Additions" line.
- `docs/architecture/05-importing-a-list.md`: the festivals import, grouping, matching, undo.
- `docs/architecture/12-data-model.md`: the two 0078 tables.
- `docs/architecture/13-api.md`: the new routes (below).
- `docs/README.md`: list this spec.

## Routes (owner only)

- `POST /api/manage/festivals-import/dry-run` `{ csv, filename }` returns groups, matches, conflicts, row outcomes. Changes nothing.
- `POST /api/manage/festivals-import/commit` `{ csv, filename, batchId, lines (at most 10), decisions: { ticks, picks, sameEvent } }` writes one chunk. The server re-reads the file and re-runs the dry run.
- `GET /api/manage/festivals-import/batches` lists batches with counts.
- `POST /api/manage/festivals-import/batches/:id/undo` undoes up to 10 changes per call and returns how many remain.
