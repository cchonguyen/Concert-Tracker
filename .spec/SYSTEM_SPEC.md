# System Specification & Contracts

The full spec lives in the project docs and the feature specs under `docs/specs/` (with completed specs in `docs/archive/`). For how the app works today, read [ARCHITECTURE.md](../ARCHITECTURE.md) and `docs/architecture/`.

- Requirements: [REQUIREMENTS.md](../REQUIREMENTS.md)
- Architecture: [ARCHITECTURE.md](../ARCHITECTURE.md)
- Rules: [AGENTS.md](../AGENTS.md)
- Design system: [docs/design-system/design-system.json](../docs/design-system/design-system.json)
- Active & `AGENTS.md`-referenced specs: [docs/README.md](../docs/README.md)

## Scope brief: special set types (triage 2026-12-15, waiting for Charlie's answers)

### 1. Scope
- **Today:** an act's set is one free-text field (`set`), on the shared lineup (`performances.set`, migration 0030) and on each person's seen act (`logged_events.seen[].set`). It is filled from the lineup's own words by `readActName` (`src/server/lineup/actName.ts`: "(DJ Set)", "(Live)", "(Sunrise Set)", "pres. HOLO", ": Redux", a bare "DJ Set" suffix) and copied onto your seen act when you confirm. Event detail offers only two buttons, DJ Set and Live (`src/components/EventDetail.tsx`), and shows any other value as plain grey text. Badges already have "b2b on the bill" and "Sunrise set" (start 4 to 8 AM, `src/services/badges.ts`).
- **Change:** a blank set means a normal set and shows nothing. No act is asked to be marked DJ or Live. A set is flagged only when it is special, and the flag has a type from a fixed list, mapped in code from the stored wording (no migration):
  - Format twist: DJ set, Live, Hybrid, Acoustic or stripped, Orchestral.
  - Time slot: Sunrise, Sunset, Opening, Closing, Extended or all night long.
  - Concept: Alias or "presents" show, Throwback or classics, Album in full or anniversary, Genre or themed set, Debut or premiere show, Farewell.
  - Surprise: Secret or unannounced set.
- **Automatic sources:** words on a fetched or pasted lineup (already extracted; widen the keyword list), ticket emails' billed names, and set times (Sunrise, Opening, Closing and Extended worked out from start, end and stage order, labelled Inferred with the reason).
- **Show:** a special-set pill on the act row, a "Special set" badge, and the count on the artist page.

### 2. Do NOT build
- No default or guessed set type: never DJ or Live from the artist's usual style, genre or memory. Blank stays blank.
- No model call to classify sets; mapping is code over stored source words.
- No change to how B2B pairs are stored (they stay separate seen acts).
- No surprise guests (unbilled acts joining a set): that is the Special Guests thread.
- No rewrite of stored `set` text; old "DJ Set" and "Live" marks keep showing.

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
