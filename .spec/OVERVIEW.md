# Project Overview (Owner's Manual)

## What This App Does
- StubSets (formerly LiveArchive) helps people remember which events they went to and who they saw there. Full purpose and principles: [REQUIREMENTS.md](../REQUIREMENTS.md). How it works: [ARCHITECTURE.md](../ARCHITECTURE.md).

## Active External Services & Keys
- Cloudflare Workers (hosting at stubsets.com; concert.charliechonguyen.com forwards there, deployed only via GitHub Actions on merge to `main`), Cloudflare Access, Supabase, Gemini (paid key, model `gemini-3.5-flash-lite`), MusicBrainz, setlist.fm, Ticketmaster, Clashfinder, Brave Search (capped at 200 a month), Open-Meteo, Resend (email, sent only when its key is set). Key names are in `.env.example`; values live in `.env` (local) and Wrangler secrets (deployed), never in git.

## Current Build Status (as of 2026-12-15)
- **Live:** LiveArchive 3.0 design system (ticket stubs, 5 ticket stub styles, `PosterHeading`, `PostIt`, rotating contour + dot-grid `AppBackdrop`, accent `Logo`, playful `Tabs`, sliding `Segmented`, `btn-pop`), two-stage capture and lineup lookup, ticket-email import, share page + event share cards, Manage section, Global Archive (series, brands, editions, weekends, edition weather, series sync, artist entity cleanup), shared artist genres + vocabulary + taxonomy (macros, families, relations, Lineup DNA, Event Match, orbits, Constellation), invites and member accounts, private notes vault, guarded AI reader, event fetch Stages 0 to 5 with Stage 4b deep search, auto-verify.
- **Also live (2026-11-28 to 2026-12-15):** neon cleanup, Who I Saw fills concert lineups, Genres in Explore, tour and festival imports (tour ingestion v1, festivals CSV import, several organizers per brand, Workers Free request budget), artist portraits and big photo showcase, "Same artist?" panel, Spotlight panel, brand links, ticket currency, Manage consolidation, Format and badges, data hygiene tools (venue reuse and merge, cancelled editions), special set types, tour names, and surprise guests on event detail, the Artists list, ticket stub and CSV.
- **In progress:** surprise guests on the shared lineup (76.6 and 76.10 built; 76.12, 76.11, 76.7 and 76.8 open). The Muse Ember trial ends 2026-12-15 and the reader returns to Gemini by itself at 8 PM Pacific.
- **Waiting on Charlie:** the tour name research run (77.5), Format suggestions in Needs you, four ambiguous set notes in Data health.
- **Parked:** Genres in Explore idea 12 (compare with the archive's lineups).
- **Not started:** Global Editions admin Slice 5, open tickets in [docs/engineering-ticket-bank.md](../docs/engineering-ticket-bank.md) and [docs/tier3-specs.md](../docs/tier3-specs.md), social features.
- **Specs:** index and statuses in [docs/README.md](../docs/README.md). Decisions: [DECISIONS.md](DECISIONS.md).
