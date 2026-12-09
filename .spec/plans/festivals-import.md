# Plan: festivals-import

Source spec: docs/specs/festivals-import.md. Asked for by Charlie on 2026-12-09; scope and decisions approved the same day.
Merging this plan records Charlie's approval of slices 64.1 to 64.10.
Numbered 64.x because 63.1 and 63.2 are already taken by Brand links (done).

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue.
- The migration PR (64.1) is held until Charlie says he applied 0078. Slices that write to the 0078 tables against Supabase (64.5 onward) do not merge before that.
- Reuse src/server/tours/ (parser, festival-mode dry run and commit, 10-row chunks, subrequest budget). Do not copy them.

- slice: 64.1
- slice: 64.2
- slice: 64.3
- slice: 64.4
- slice: 64.5
- slice: 64.6
- slice: 64.7
- slice: 64.8
- slice: 64.9
- slice: 64.10

Slices:
- 64.1 [CORE / DATA] Migration 0078: festival_import_batches and append-only festival_import_changes (`supabase/migrations/0078_festivals_import.sql`, `docs/architecture/12-data-model.md`, `docs/README.md`, tests).
- 64.2 [CORE / DATA] CSV: brand and organizer columns, headliner and lineup optional in festivals mode, rows grouped by festival and city (`src/server/tours/csv.ts`, `src/server/festivals/group.ts`, tests).
- 64.3 [CORE / DATA] Match plan for organizers, brands and series; fill-empty fields and conflicts (`src/server/festivals/match.ts`, tests).
- 64.4 [CORE / DATA] Many-series dry run that runs the festival-mode dry run per group (`src/server/festivals/dryRun.ts`, `src/server/tours/dryRun.ts`, tests).
- 64.5 [CORE / DATA] Import log store, Supabase and in-memory (`src/server/festivals/store.ts`, tests).
- 64.6 [CORE / DATA] Commit one chunk: create or fill organizers, brands, series, then editions through commitTourChunk, every change logged (`src/server/festivals/commit.ts`, `src/server/tours/commit.ts`, tests).
- 64.7 [CORE / DATA] Undo this import, in rounds, never over a later change (`src/server/festivals/undo.ts`, tests).
- 64.8 [CORE / DATA] Owner routes (`src/server/festivals/routes.ts`, `src/server/app.ts`, `docs/architecture/13-api.md`, tests).
- 64.9 [CORE / DATA] AI prompt + CSV template with region and years, and the API client (`src/services/festivalsPrompt.ts`, `src/services/festivalsImportApi.ts`, tests).
- 64.10 [UI / VISUAL] Import festivals screen in Global archive > Series, then docs (`src/components/FestivalsImport.tsx`, `src/components/CanonicalArchive.tsx`, `ARCHITECTURE.md`, `docs/architecture/05-importing-a-list.md`).
