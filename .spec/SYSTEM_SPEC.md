# System Specification & Contracts

The full spec lives in the project docs and the feature specs under `docs/specs/` (with completed specs in `docs/archive/`). For how the app works today, read [ARCHITECTURE.md](../ARCHITECTURE.md) and `docs/architecture/`.

- Requirements: [REQUIREMENTS.md](../REQUIREMENTS.md)
- Architecture: [ARCHITECTURE.md](../ARCHITECTURE.md)
- Rules: [AGENTS.md](../AGENTS.md)
- Design system: [docs/design-system/design-system.json](../docs/design-system/design-system.json)
- Active & `AGENTS.md`-referenced specs: [docs/README.md](../docs/README.md)

## Scope brief: Surprise guests in lineups (scope confirmed by Charlie 2026-12-14 PT; spec docs/specs/surprise-guests.md, slices 76.1-76.8)

Charlie means an unannounced guest who came out during an act's set (a vocalist, a cameo), not a billed "special guest". Billed special guests stay as they are today.

### 1. Scope
- On your own event, any act you saw can carry **surprise guests**: "Diplo came out during Major Lazer's set". Add, rename and remove them on event detail under the host act. Stored in your seen acts (`logged_events` JSON), so no migration for this part.
- Guests show under the host act in event detail, on the ticket stub where room allows, and in a CSV "Guests" column. Guest names link to the artist like any act.
- setlist.fm already returns per-song guests ("with X") in the setlists the app fetches today; those become one-tap "X came out?" offers, never auto-added. No extra requests.
- Guests go on the shared lineup as a modifier on the host act (several per act), rolled up from members like ticked acts. They never count as seeing the artist, but are real artists (same keys and autocomplete) listed in Artists with a guest count.

### 2. Do NOT build
- No guest guessed from fame, collaborations or other shows; no AI reading for guests.
- No "Special guest TBA" or "Secret guest" placeholders saved as artists.
- No change to billed special guests (they stay Supporting).
- A guest is never merged into the host act or counted as a B2B.

## Scope brief: special set types (triage 2026-12-15; approved by Charlie; spec docs/specs/special-set-types.md, slices 75.1-75.7)

### 1. Scope
- **Today:** an act's set is one free-text field (`set`), on the shared lineup (`performances.set`, migration 0030) and on each person's seen act (`logged_events.seen[].set`). It is filled from the lineup's own words by `readActName` (`src/server/lineup/actName.ts`: "(DJ Set)", "(Live)", "(Sunrise Set)", "pres. HOLO", ": Redux", a bare "DJ Set" suffix) and copied onto your seen act when you confirm. Event detail offers only two buttons, DJ Set and Live (`src/components/EventDetail.tsx`), and shows any other value as plain grey text. Badges already have "b2b on the bill" and "Sunrise set" (start 4 to 8 AM, `src/services/badges.ts`).
- **Change:** a blank set means a normal set and shows nothing. No act is asked to be marked DJ or Live. A set is flagged only when it is special, and the flag has a type from a fixed list, mapped in code from the stored wording (no migration). List from the live data review (2026-12-15: 5,970 shared acts, about 150 with a set value, about 90 distinct wordings; 32 of 542 seen acts marked):
  - How it is played: DJ set, Live, Hybrid, Acoustic or unplugged, Vinyl only, Audiovisual or in the round (A/V, 360, 5D, laser).
  - When: Opening, Sunset (incl. daybreak), Sunrise, Closing, Extended (all night long, open to close), After hours.
  - What is played: Genre set (keeps the genre word: House, Techno, Riddim, Hardstyle, K-Pop...), Throwback or classics, Anniversary or album show.
  - Named show or alias ("presents" productions such as HOLO, CHROMA, Xtreme; keeps the show name).
  - Left out (none found in the data): Debut, Farewell, Orchestral, Secret set.
- **Not set types (found stored in `set`, about a third of values):** band credits ("Jaret Ray Reddick (Bowling For Soup)", "of dvsn", "Desert Hearts Crew"), "with MC" credits, "& Friends", causes and talks on Warped Tour ("PETA2", "Keep A Breast"), "Set 2" repeat slots, and one B2B pair. These move out of `set` (credit text or the Special Guests role), through `writeEdition`.
- **Automatic sources (Charlie 2026-12-15):** only the lineup's own words (fetched or pasted lineups, ticket emails' billed names). Nothing is worked out from set times, so a time-slot type appears only when the bill says it.
- **Shared (Charlie 2026-12-15):** the flag lives on the shared edition's act like other shared edits (owner wins, logged, undoable) and shows for every member who saw that act. DJ Set and Live stay as buttons in the act editor, alongside the bigger list.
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
