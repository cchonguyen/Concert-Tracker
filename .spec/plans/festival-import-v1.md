# Plan: festival-import-v1

Source spec: docs/specs/festival-import-v1.md. Asked for by Charlie on 2026-11-29.
Merging this plan records Charlie's approval of slices 55.1 to 55.3.

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue when it starts.

- slice: 55.1
- slice: 55.2
- slice: 55.3

Slices:
- 55.1 [CORE / DATA] CSV and dry run read a festival upload (`src/server/tours/csv.ts`, `src/server/tours/dryRun.ts`, tests).
- 55.2 [CORE / DATA] Commit saves festival editions as verified, with headliners billed (`src/server/tours/commit.ts`, `src/server/tours/routes.ts`, tests, ARCHITECTURE.md).
- 55.3 [UI / VISUAL] Upload screen choice, "Import a festival" entry and festival prompt (`src/components/TourImport.tsx`, `src/components/CanonicalArchive.tsx`).
