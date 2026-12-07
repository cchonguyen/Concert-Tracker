# Handoff: Spotlight panel (replaces "Coming up" in Stats)

**COMPLETED 2026-12-07:** Slices 61.1–61.4 merged and live (PRs #1376, #1379, #1384, #1385). Unused `comingUp()` removed in follow-up cleanup.

Parked 2026-12-07 at Charlie's request, for Gemini (Antigravity / AI Studio) to pick up.
Repo: `cchonguyen/Concert-Tracker`. Follow `.spec/EXTERNAL_AGENT_RULES.md` and `AGENTS.md`.

## The feature
Explore > Stats > the **Lately** card. The right column used to show "Coming up" (one line per genre, so one act with three genres appeared three times). It is now a rotating **Spotlight** panel. The "Gone quiet" block above it is unchanged.

Spec: `docs/specs/spotlight-panel.md`. Slices: `.spec/PROGRESS.md`, section "Spotlight panel", 61.1 to 61.4. Issues #1368 to #1371.

## Charlie's decisions (do not reopen)
- A new random card each time the page opens, with Previous/Next arrows and dots. **No auto-advance.**
- One card with data shows alone with no arrows. No cards means no panel.
- Cards: Coming up (tidied), On this day, Streak or gap, Most-seen artist this year (with photo), Next milestone.
- **Genre drift is dropped**, because the Lately column's Rising/Cooling already covers it.
- A streak needs **3 or more months in a row**. Below that, the card shows days since the last show.
- Each card hides when the person has no data for it. Never invent data.

## Status
| Slice | What | State |
|---|---|---|
| 61.1 | Panel and tidied Coming up | Merged (PR #1376), live |
| 61.2 | On this day and streak or gap | PR #1379, branch `claude/project-thread-e2ys54`. Typecheck and 2396 tests passed locally. First `pr-check` failed on scope (LatelyCard.tsx not in targets). Fixed by adding it to 61.2's Target files (commit 3545703, restamped 80fc443). Checks were re-running at handoff. Merge when green. |
| 61.3 | Most-seen artist this year | **Not committed.** Unfinished draft saved as `/mnt/project-files/spotlight-panel/slice-61.3-unfinished.patch`. It typechecks and passes the full test suite (2403 tests), but **nobody has reviewed it**. Review it before use. |
| 61.4 | Next milestone and docs | Not started |

## How the code is laid out
- `src/services/spotlight.ts`: pure card logic. `comingUpEvents`, `onThisDayCard`, `streakOrGap`, `spotlightCards` (returns only cards with data, in order), `startIndex`.
- `src/components/SpotlightPanel.tsx`: rotation UI and card bodies, switched on `card.kind`.
- `src/components/LatelyCard.tsx`: renders the panel in the right column. It still shows the panel when there is no genre data.
- `tests/spotlight.test.ts`: unit tests.

## What is left
1. **61.3:** `mostSeenThisYear(events, today)`. Only shows you went to this calendar year, counted as distinct events per act. Show it only when the top count is 2 or more. Show a runner-up only when its count is 2 or more. Break ties by name. The card shows `ArtistAvatar` (the monogram fallback is built in) with the count. Pass `portraits` from `StatsView` (it already calls `useMemberPortraits`) through `LatelyCard` to the panel. The patch above does this. Check it, then apply it or redo it.
2. **61.4:** `nextMilestone`. For shows, distinct artists and venues, the next target on the ladder 10, 25, 50, then every 50. The kind with the fewest remaining wins (ties go shows, then artists, then venues). Count shows and artists with `milestoneCounts` in `src/services/milestones.ts`. Count venues the same way as `homeSummary` in `src/services/home.ts`. Then update `ARCHITECTURE.md` (Stats/Lately section) and mark the spec Built in `docs/README.md`.
3. Optional: `comingUp()` in `src/services/genreInsights.ts` has no remaining callers in the Lately card. Remove it only if nothing else uses it.

## Rules that bite
- Checks: `npm run lint --silent` (tsc) and `npm test --silent`. Run both before committing.
- Start each slice with `node .harness/scripts/start-slice.mjs 61.3`. Bare `start-slice.mjs` picks the first open slice in the file, which is an unrelated one. Finish each slice with `node .harness/scripts/finish-slice.mjs "<msg>"`.
- The `pr-check` gate is strict. Every changed file must be in the slice's Target files. 61.3 lists `src/services/spotlight.ts, src/components/SpotlightPanel.tsx, src/components/StatsView.tsx, tests/spotlight.test.ts`. The patch also touches `LatelyCard.tsx`, so add it to the Target files first.
- A new doc in `docs/specs/` must be listed in `docs/README.md`, or the docs test fails.
- `.spec/HANDOFF_PACKET.md` is generated and gitignored. Delete it before running tests locally, or a docs-link test fails.
- Never deploy by hand. Merging to `main` deploys.
- The "Supabase Preview" check fails on `main` already. That is not caused by this work.
