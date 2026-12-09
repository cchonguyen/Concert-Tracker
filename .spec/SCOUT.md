# Scout: festivals CSV import, many festivals in one file (2026-12-09)

Files-Touched: 11
Contract-Change: yes
Cross-Module: yes

- Reuse: festival upload (src/server/tours/csv.ts, dryRun.ts, commit.ts, routes.ts; TourImport.tsx; services/tourPrompt.ts). Today it handles one series per request, needs a headliner per row (csv.ts:215), 10-row chunks under a subrequest budget.
- Brands: src/server/brands/store.ts (rename, organization, merge with brand_history undo); brand creation via findOrCreateBrandId is unlogged.
- Organizers: shared `entities` kind organization, createEntity in src/server/entities/manage.ts (logged).
- Series: upsertSeries / POST /manage/canonical/series, unlogged, no undo.
- Placement: CanonicalArchive.tsx series section (Import a festival at ~1258).
- Possible migration (next free 0078) only if whole-import undo is wanted.
