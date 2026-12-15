# Scout: special set types (2026-12-15)

Files-Touched: 7
Contract-Change: no
Cross-Module: yes

- Stored: performances.set (0030) and logged_events.seen[].set, free text; normalizeSet in src/server/events/seen.ts.
- Extraction: readActName in src/server/lineup/actName.ts (SET_KEYWORDS list); review rows in src/components/LineupReview.tsx.
- UI: EventDetail.tsx act row and Set editor (DJ Set / Live buttons only).
- Badges: src/services/badges.ts (b2b, sunrise); new mapping file src/services/setTypes.ts; artist page count.

# Scout: surprise guests on an act's set (2026-12-15)

Files-Touched: 10 (personal only) to 14 (with shared lineup)
Contract-Change: yes
Cross-Module: yes

- Personal seen acts live in `logged_events` JSON (`SeenAct`, src/server/events/types.ts): add `guests` there, client patches via `toSeenInput`. No DB check, no migration.
- Shared lineup: `performances` has no guest concept; storing sourced guests needs migration 0085 (a host link or a `guest` role) and `writeEdition` audit.
- setlist.fm adapter (src/server/lineup/adapters/setlistfm.ts) fetches setlists but types only metadata; the API's `sets.set[].song[].with` names per-song guests. Reading it adds no requests.
- Screens and outputs: EventDetail.tsx (act rows), services/ticket.ts (stub), services/format.ts (CSV), services/artists.ts (counts).
- Billed "special guest" (billing.ts marker -> support) is untouched.
