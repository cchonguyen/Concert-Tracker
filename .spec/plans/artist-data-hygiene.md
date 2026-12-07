# Plan: artist-data-hygiene

Source spec: docs/specs/artist-data-hygiene.md. Asked for by Charlie on 2026-12-07; scope approved the same day.
Merging this plan records Charlie's approval of slices 60.1 to 60.8.

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue.
- Migration PRs (60.3, 60.6) are held until Charlie says he applied them.

- slice: 60.1
- slice: 60.2
- slice: 60.3
- slice: 60.4
- slice: 60.5
- slice: 60.6
- slice: 60.7
- slice: 60.8

Slices:
- 60.1 [CORE / DATA] Letter folding in normalizeName (`src/server/lineup/normalizeName.ts`, tests).
- 60.2 [CORE / DATA] " x " splits only when both halves play solo in the lineup (`src/server/lineup/actName.ts`, `src/server/lineup/merge.ts`, tests).
- 60.3 [CORE / DATA] Migration 0072: re-key folded artists, remove 3 leftover duplicate rows, key guard trigger, performances foreign key (`supabase/migrations/0072_artist_key_guard.sql`, tests).
- 60.4 [CORE / DATA] Ambiguous name matches go to the check list (`src/server/tours/dryRun.ts`, `src/server/tours/commit.ts`, `src/server/lineup/routes.ts`, tests).
- 60.5 [CORE / DATA] Same-date edition check on import (`src/server/tours/dryRun.ts`, `src/server/tours/commit.ts`, `src/components/TourImport.tsx`, tests).
- 60.6 [CORE / DATA] "Same artist?" store: migration 0073 (checks + dismissed pairs) and the finder (`supabase/migrations/0073_artist_same_checks.sql`, `src/server/entities/sameArtist.ts`, tests).
- 60.7 [CORE / DATA] Routes and pipeline recording of ID collisions (`src/server/entities/routes.ts`, `src/server/lineup/pipeline.ts`, `src/services/lineupApi.ts`, tests).
- 60.8 [UI / VISUAL] "Same artist?" panel in Manage > Artists (`src/components/SameArtistPanel.tsx`, `src/components/ManageView.tsx`).
