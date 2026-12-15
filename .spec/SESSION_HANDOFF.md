# Session Handoff

- **Last Active Platform:** Claude Code (cloud)
- **Active Slice:** none
- **Active Branch / State:** `main`; no feature branch open. Docs hygiene went in on `claude/project-thread-5n7xch`.
- **Verification Status:** Verified via finish-slice.mjs (Slice 76.10; Slice 77.7 Manage post-its sit straight, design playbook); typecheck and unit tests pass on the docs hygiene branch; navigator check passes.
- **Immediate Next Step:** Surprise guests slices 76.12 and 76.11, then 76.7 and 76.8. Tour names 77.5 waits on Charlie.
- **Last updated:** 2026-12-15, documentation hygiene pass (finished slices moved to `.spec/archive/HISTORY-2026-12.md`, every `.spec/` file indexed in `.spec/ATLAS.md`, spec statuses in `docs/README.md` checked, migrations 0082 to 0085 written into `docs/architecture/12-data-model.md`).

## Open work
- **Surprise guests (spec `docs/specs/surprise-guests.md`):** 76.1 to 76.6, 76.9 and 76.10 built (personal guests, artist links, event detail, Artists list, ticket stub and CSV, migration 0085 `performances.guests`, shared lineup stores guests in PR #1636). 76.10 keeps guests through lineup re-checks. Open: 76.12 artist rename and merge carry guests, 76.11 guests in Global Editions, 76.7 members' guests roll up to the edition, 76.8 setlist.fm guest offers.
- **Tour names (spec `docs/specs/tour-names.md`, PR #1622):** 77.1 to 77.4 built (nights named "<tour> – <city>", Manage > Tools > Tour names). 77.5 waits on Charlie: tap Rename, then upload `/mnt/project-files/tour-names/tour-list.csv` (67 sourced nights; review in `review.md`). Ninajirachi's 2025 to April 2026 nights move to a new "I Love My Computer" series; only the two Fonda nights stay in "I Love My Computer and It Loves Me".
- **Muse Ember trial:** `READER_PROVIDER` is `muse` in `wrangler.jsonc`; the reader returns to Gemini by itself at 8 PM Pacific on 2026-12-15 (`docs/specs/muse-free-week.md`). Afterwards the setting can go back to Gemini in a small PR.
- **Waiting on Charlie in the app:** 62 Format suggestions in Manage > Needs you > Format suggestions and 15 old notes in Manage > Tools > Fill Formats; four set notes in Data health (Emotional Havoc, Life Of The Party, RUSH HOUR!, SEVENTEEN).
- **Import request budget:** 66.5 (background save) only if a real festivals file fails again.

## Recently finished (details in `.spec/archive/HISTORY-2026-12.md` and each spec)
- Special set types 75.1 to 75.9 (PRs #1609, #1611, #1619): 16 types read in code from the lineup's words (`src/shared/setTypes.ts`); 24 stored notes cleared, 14 kept as Named shows. No migration.
- Data hygiene 73.1 to 73.10 (plan `.spec/plans/data-hygiene.md`, migration 0084 cancelled flag): venue reuse and merge, cancelled editions, one country form, Data health "Editions stored twice" and "Shows not tied to a venue". The 73.8 cleanup run is done (23 venue groups, 18 duplicate editions, TML Winter 2020 and 2021 cancelled). The app still has no "remove act" control.
- Deep search for hard events, event fetch Stage 4b (71.1, 71.2, PR #1578): `src/server/events/deepSearch.ts`, at most 2 extra Brave queries (own allowance 60 a month under `stage1_deep`) and 2 reader pages, offered as `choose`, never applied.
- Free-plan limits and bug hunt (2026-12-14): production-sized fake Supabase (`tests/helpers/fakeSupabase.ts`, `tests/helpers/prodSeed.ts`, `inWorkerBudget`) with budget tests for Needs you, imports, genres CSV, Fill Formats, Fill locations, cron finders and the Gmail scan. Latent: `listSeries` asks for up to 5,000 rows but PostgREST caps responses at 1,000 (180 series live).
- Different artist IDs never merge (70.1555, `src/server/entities/sameArtist.ts`); the past €URO TRA$H merge was split by migration 0082.
- Format and badges 70.1 to 70.10 (migration 0081): `logged_events.format` is read-only; drop it in a later migration once the old notes are applied. Sunrise set has no set-time input wired yet.
- Earlier December work (Manage consolidation, festivals import, several organizers per brand, ticket currency, artist photo showcase, brand links, Spotlight panel, artist data hygiene, stubsets.com domain move) is done; see `docs/README.md` for each spec's status.

- **Open gaps:**
  - Tour import: the venue check list is empty in the tour routes (no venue list method on the store), so venue name matching is by alias only. "Same as" answers for venues are not saved yet; artist "same as" answers can save an alias.
  - Tour import commit writes new editions with `writeEdition` directly, not `upsertOccurrence`, because `upsertOccurrence` picks the series from the edition name.
  - Festivals import: a repeated festival row stays in the same request as its first row, and the server finishes such a row even when the budget is short.
  - Tour ingestion data changes Charlie approved, not recorded as done: Zedd in the Park 2024 to 2024-09-06 to 09-07, and the Max Styler Shrine 2026-10-03 night into a new "Max Styler 2026 World Tour" series, both through the logged, undoable path.
  - Artist data hygiene follow-up not started: 13 junk "lone slot" lineup rows such as self-b2b ("bullet tooth b2b bullet tooth").
