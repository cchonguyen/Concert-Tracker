# System Specification & Contracts

The full spec lives in the project docs and the feature specs under `docs/specs/` (with completed specs in `docs/archive/`). For how the app works today, read [ARCHITECTURE.md](../ARCHITECTURE.md) and `docs/architecture/`.

- Requirements: [REQUIREMENTS.md](../REQUIREMENTS.md)
- Architecture: [ARCHITECTURE.md](../ARCHITECTURE.md)
- Rules: [AGENTS.md](../AGENTS.md)
- Design system: [docs/design-system/design-system.json](../docs/design-system/design-system.json)
- Active & `AGENTS.md`-referenced specs: [docs/README.md](../docs/README.md)

## Scope brief: Special Guests in lineups (triage 2026-12-15, waiting for Charlie's answers)

### 1. Scope (recommended reading: a third billing role)
- Add **Special guest** as its own billing role beside Headliner and Supporting, stored only when a source's own words say "special guest" (same marker and quote rules as today, R2.9). Today those acts are filed as Supporting and the words are lost.
- Event detail shows a "Special guests" group between Artist and Supporting; the role picker gets a fourth option; you can set it by hand like any role.
- Lineup review, lineup table, Fill gaps, ticket stub, Artists counts and CSV export learn the new role.
- One-time backfill in code: acts now Supporting whose stored quote says "special guest" become Special guest. No AI call.
- Shared and personal stay separate: the shared lineup role needs a source; your own seen act can be marked by you.
- Migration 0085 widens the billing check on `performances` and `performer_claims`.

### 2. Do NOT build
- No role from list order, font size or fame; no guessing who a guest is.
- No placeholder acts ("Special guest TBA", "Secret guest") stored as artists.
- No AI re-read of pages for the backfill.
- No change to how Concert or Festival is computed.

## Scope brief: festivals CSV import (approved by Charlie 2026-12-09; spec docs/specs/festivals-import.md, slices 65.1-65.10)

### 1. Scope
- One CSV holds many festivals (for example every LA-area festival), one row per edition or weekend. Columns add `brand`, `organizer` and an optional `weekend` to the existing festival upload header; `headliner` and `lineup` become optional in this import.
- One button in Manage (Global archive > Series, beside "Import a festival") opens the upload: "Copy AI prompt + CSV template" (region and years filled in), file pick, preview, Apply.
- Rows are grouped by festival name. Each group reuses the festival-mode dry run and commit (`src/server/tours/`, `docs/specs/festival-import-v1.md`): match an existing series by name, alias or festival key, or create a `kind: festival` series (one series per city under its brand).
- Brands and organizers are matched by name or alias and created when new. A series gets the brand, and a brand gets the organizer, only where that field is empty. A different existing value is shown for Charlie to choose.
- Editions fill empty fields only; dates and venues that differ from the archive are listed side by side, archive value kept unless Charlie ticks the file value. Imported editions are Verified (owner import). Edition writes go through `writeEdition`.
- Gaps found: series and brand creation are not logged today (no undo); multi-series needs a new route or a grouping parameter (contract change).

### 2. Do NOT build
- No model call inside the app: Charlie runs the AI elsewhere and uploads its CSV.
- No guessed acts, dates or venues; blank stays blank. No fetching festival websites.
- No fuzzy venue merging beyond today's exact name and alias match.
- No change to anyone's personal events, and no renaming, merging or deleting of existing series, brands or organizers.
