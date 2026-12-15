# Scout: Special Guests in event lineups (2026-12-15)

Files-Touched: 15
Contract-Change: yes
Cross-Module: yes

- Today: billing is `headliner | support` (src/server/lineup/billing.ts). "special guest" is already a marker word, but it is read as `support`, so a special guest shows under Supporting and the label is lost.
- Storage: `performances.billing` and `performer_claims.billing` have a DB check `in ('headliner','support')` (migration 0005). A third role needs migration 0085. Personal `SeenAct.role` (logged_events JSON) has no DB check.
- Readers that set a role: billing.ts (titles and quotes), gemini.ts prompt, adapters/ticketmaster.ts, src/server/events/artists.ts (name markers), canon/inferredBilling.ts.
- Screens and outputs: EventDetail.tsx (Artist / Supporting groups, Headliner/Artist/Supporting picker), LineupReview.tsx, LineupTable.tsx, FillGaps.tsx, services/format.ts (artistsOf/supportOf, CSV), services/ticket.ts (stub), services/artists.ts (headliner/support counts).
- Backfill possible in code: stored source quotes that say "special guest" can be re-read with no AI call.
- Not covered anywhere today: an unbilled surprise guest who came on during someone's set.
