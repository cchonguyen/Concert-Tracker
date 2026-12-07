# Spotlight panel (replaces "Coming up" in the Lately card)

Status: Approved by Charlie 2026-12-07 (rotation per visit with arrows, genre drift dropped, streak cutoff 3 months).

## Why
"Coming up" listed one line per genre, so one planned act with three genres filled the slot three times,
and most members do not know their next lineup. The slot now rotates through short personal stats.

## Where
Right column of `LatelyCard` (Explore > Stats), below "Gone quiet". "Gone quiet" is unchanged.

## Rotation
- One card is picked at random each time the panel mounts (each visit).
- Previous / Next arrows and dots flip through the cards. No auto-advance.
- One card with data: shown alone, no controls. No card with data: the panel is not rendered.

## Cards (pure functions in `src/services/spotlight.ts`; each returns `null` without data)
Only events you went to count (`wentTo`), except Coming up, which reads upcoming events. Nothing is guessed.
1. **Coming up, tidied** — one line per upcoming event (soonest first, up to 3): event name, date, venue,
   and the distinct genres of its marked acts (up to 3 names, then "+N"). Hidden when nothing is planned.
2. **On this day** — went events with the same month and day in an earlier year (reuse `homeSummary` rule),
   newest first, with years ago. Hidden when none.
3. **Streak or gap** — run of consecutive calendar months with at least one went event that ends in this
   month or last month. Run of 3+ months: "N months in a row with a show". Otherwise: days since the last
   full-dated went event. Hidden when no went event has a full date.
4. **Most-seen artist this year** — act seen at the most distinct went events this calendar year, with
   portrait (`ArtistAvatar`, monogram fallback) and a runner-up. Shown only when the top count is 2+.
   Runner-up shown only when its count is 2+. Ties break by name.
5. **Next milestone** — for shows, distinct artists and venues, the next target on the ladder
   10, 25, 50, then every 50. The kind with the fewest remaining wins (ties: shows, artists, venues).

Genre drift is not built: the Lately card's Rising / Cooling column already covers it.

## Not changed
`comingUp()` in `genreInsights.ts` stays for any other caller until the panel replaces its last use.
No database or server change.
