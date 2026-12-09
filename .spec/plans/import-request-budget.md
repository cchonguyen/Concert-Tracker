# Plan: import-request-budget

Source spec: docs/specs/import-request-budget.md. Charlie approved the audit fix list on 2026-12-09 ("go").
Merging this plan records his approval of slices 66.1 to 66.4. Slice 66.5 (background save) waits until 66.1 to 66.4
are live and a real file has been tried.

- slice: 66.1
- slice: 66.2
- slice: 66.3
- slice: 66.4

Slices:
- 66.1 [CORE / DATA] Production-sized budget test for the festivals and tour saves (`tests/importBudget.test.ts`, `tests/helpers/pagedStore.ts`).
- 66.2 [CORE / DATA] Store lookup of artists and aliases by normalized names (`src/server/lineup/store/types.ts`, `src/server/lineup/store/supabaseStore.ts`, `src/server/lineup/store/fileStore.ts`, tests).
- 66.3 [CORE / DATA] Save requests use targeted artist reads instead of the whole catalog (`src/server/tours/dryRun.ts`, `src/server/tours/commit.ts`, `src/server/festivals/commit.ts`, tests).
- 66.4 [CORE / DATA] Festival save reads organizations only and series by name; docs (`src/server/festivals/dryRun.ts`, `src/server/festivals/commit.ts`, `docs/architecture/16-hosting.md`, tests).
