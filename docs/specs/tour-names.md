# Tour names on tour series and nights

Status: approved 2026-12-15 (Charlie, thread "Name tour series after the tour").

## Why
Charlie wants a tour series and its nights to carry the tour's own name ("CTRL ESCAPE", "I Love My Computer... And It Loves Me"), not only the artist's name. Live data on 2026-12-15: 156 of 265 tour nights are named "<first act> at <venue>" (made by the tour import), and 51 tour series are named only after an artist. Some artist-only series hold nights from several different tours (Martin Garrix, 66 nights from 2024 to 2026).

## Decisions (Charlie, 2026-12-15)
1. A tour night is named "<tour> – <city>", for example "CTRL ESCAPE – Los Angeles". (He picked option c over tour only and tour plus venue.)
2. Artist-only tour series: tour names are looked up on the web, per night, and offered for approval.
3. Existing tour names are checked on the web and spelled exactly as the tour spells them.

## Decided by Claude (flag it if you care)
- A tour series keeps the existing shape: brand = artist, qualifier = tour, shown "John Summit: CTRL ESCAPE". The night name uses the tour words only. A tour series with no brand uses its whole name as the tour.
- No city on the night: "<tour> – <venue>". Neither: the tour name alone.
- Only names the app made are renamed: "<act> at <venue>", a bare act, artist or series name, or an older "<tour> – <city>" of the same night. Any other name (for example "... - 2nd Show") stays and is listed, so the owner can rename it by hand.
- Artist-only tour series are skipped: a series with a brand and no qualifier ("Martin Garrix"), or with no brand whose nights read "<series name> at <venue>" ("Hardwell"). They have no tour words, and "<artist> – <city>" would only lose the venue.
- A night with no tour found on the web stays where it is. Nothing is guessed (AGENTS.md: never invent data).
- Series left empty after nights move are listed, never deleted.

## Rules
- **Night name** is built in code (`src/server/tours/nightName.ts`) from the series and the edition's own city and venue.
- **Tour import** names every new night with that rule.
- **Rename nights** (Manage > Tools > Tour names): preview of every tour night whose name the app made and that differs from the rule; Apply renames them through `writeEdition` (one logged, undoable change each), a few per request inside the Workers Free subrequest budget, resuming until done.
- **Tour list upload** (same screen): a CSV with `edition_id, artist, tour_name, source_url, quote`. Every row needs a source URL and a quote that holds the tour name word for word after normalisation; rows without one are refused. Preview groups rows by artist and tour. Apply finds the tour series by artist and tour name (or makes one, kind tour, brand = artist, qualifier = tour, through `saveSeriesLogged`), moves each night into it and renames it through `writeEdition`. An existing series whose tour name differs only in spelling is renamed to the sourced spelling through `saveSeriesLogged`. Every step is undoable from Activity.
- The research list is made outside the app (web search, one row per night with its source) and saved in the project's files for Charlie to read before he uploads it.

## Not in scope
- Members' own logged event names (`logged_events.name`) never change.
- No automatic tour lookup in the app; no model call.
- Festival series and their editions are untouched.
