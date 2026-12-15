# Scout: special set types (2026-12-15)

Files-Touched: 7
Contract-Change: no
Cross-Module: yes

- Stored: performances.set (0030) and logged_events.seen[].set, free text; normalizeSet in src/server/events/seen.ts.
- Extraction: readActName in src/server/lineup/actName.ts (SET_KEYWORDS list); review rows in src/components/LineupReview.tsx.
- UI: EventDetail.tsx act row and Set editor (DJ Set / Live buttons only).
- Badges: src/services/badges.ts (b2b, sunrise); new mapping file src/services/setTypes.ts; artist page count.
