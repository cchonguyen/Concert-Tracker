# Brand links: series and editions under each brand

Status: approved by Charlie 2026-12-08 (thread "Show series and editions under brands").

## What Charlie asked for
In Manage › Global archive › Brands, each brand should show links to its series and editions, not only the counts.

## Decisions (Charlie, 2026-12-08)
- Each brand's list stays folded until tapped.
- A series shows all its editions (no "latest 5" cut).

## Behaviour
- The brand row keeps its name, organization, counts, Rename, Merge and organization picker.
- A "Show series and editions" toggle opens the list. Series are listed by name; each series name links to the series in the Series tab (`seriesUrl(slug)`).
- Under each series, every shared edition is listed newest first (start date, then year; undated last, by name) with its date and status, each linking to the edition (`editionUrl(id)`).
- A series with no editions says so.
- Read-only. Nothing new is written, so no history or undo is needed.

## Data
- No migration. `event_series.brand_id` links series to brands; `event_editions.series_slug` links editions to series.
- `GET /api/manage/brands` (owner only) adds `series: [{ slug, name, editions: [{ id, name, year, startDate, status }] }]` to each brand. Counts are derived from the same lists.
- Shared columns only (id, series_slug, name, year, start_date, status). No personal fields.

## Slices
- 63.1 [CORE / DATA] Brand list sends its series and editions: `src/server/brands/plan.ts`, `src/server/brands/store.ts`, `src/server/brands/routes.ts`, `src/services/brandsApi.ts`, tests. Issue #1397.
- 63.2 [UI / VISUAL] Brands tab links: `src/components/CanonicalArchive.tsx`, `ARCHITECTURE.md` or its Manage chapter. Issue #1398.
