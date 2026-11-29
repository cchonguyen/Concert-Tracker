# Plan: festival-import-v1

Source spec: docs/specs/festival-import-v1.md. Asked for by Charlie on 2026-11-29.
Merging this plan records Charlie's approval of slices 56.1 to 56.3 (renumbered from 55.x, which the verify-by-default work took).

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue when it starts.

- slice: 56.1
- slice: 56.2
- slice: 56.3

Slices:
- 56.1 [CORE / DATA] CSV and dry run read a festival upload (`src/server/tours/csv.ts`, `src/server/tours/dryRun.ts`, tests).
- 56.2 [CORE / DATA] Commit saves festival editions as verified, with headliners billed (`src/server/tours/commit.ts`, `src/server/tours/routes.ts`, tests, ARCHITECTURE.md).
- 56.3 [UI / VISUAL] Upload screen choice, "Import a festival" entry and festival prompt (`src/components/TourImport.tsx`, `src/components/CanonicalArchive.tsx`).
