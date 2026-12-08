# StubSets architecture

This is the source of truth for how StubSets captures events, finds lineups and stores what you have seen. Anyone changing the app, person or AI agent, should read it first and keep it current. What the app is for, and the principles behind it, are in [REQUIREMENTS.md](REQUIREMENTS.md); the rules an agent must follow are summarized in [AGENTS.md](AGENTS.md).

## Goal

You type one line about an event you went to. It is saved at once (stage 1), and the app looks up its date and place from structured sources, suggesting rather than overwriting. Later, whenever you like, you ask it to find who played (stage 2): it finds the lineup with a citation for every act, lets you confirm it and tick who you saw, and stores the result so the same edition never has to be looked up again. When an API has no capacity, the lookup waits in a queue. It never guesses.

## Invariants

These are enforced in code. A change that breaks one is a bug, even if the output looks more complete.

1. **No claim without evidence.** Every act in a lineup carries at least one source URL and the text it was found in (`PerformerClaim.quotedSpan`). Facts (dates, venue) carry their source too.
2. **The reader model is a reader, never a memory.** The reader model (Gemini today) only extracts names from text the app fetched and stored. A name is kept only if its quoted span occurs in the stored page and the name occurs in the span (`isVerbatim` in `src/server/lineup/text.ts`).
3. **Confidence is computed, never asked for.** It comes from which sources agree and how often each source has been right in your reviews (`src/server/lineup/merge.ts`). No model is asked for a confidence score, a URL it did not find, or a date it was not shown.
4. **Empty is a valid answer.** If no source lists a lineup, the lookup ends as `no_data` and you enter acts by hand. There are no default dates, cities, venues, stages, ratings or setlists anywhere.
5. **Resolve once, reuse forever.** An edition (series plus date, or year when the date is unknown) is confirmed once; later lookups read it from the database with zero network calls.
6. **Quota is a resource, not an error path.** Every model call passes the guarded reader (`src/server/reader/`), which tracks the call budget and a spend budget and parks a job with a retry time when capacity runs out (see [Quota and the queue](docs/architecture/10-quota-and-the-queue.md)). There is no fallback model cascade and no heuristic substitute.
7. **The lineup is a fact about the world; what you saw is a fact about you.** Canonical editions and your event log are stored separately. "Artists" counts only acts you marked as seen.
8. **No hardcoded knowledge.** No lists of festivals, venues or artists in code. Fix a data source or add an adapter instead.
9. **Your word wins.** Stage 1 suggestions never overwrite a field you typed. Every event field records its source (`LoggedEvent.sources`): you, or a source URL.

## Sections

Each section lives in its own file under `docs/architecture/`:

- [Two stages](docs/architecture/01-two-stages.md)
- [Stage 1: capture and details](docs/architecture/02-stage-1-capture-and-details.md)
- [Artist, Supporting and type](docs/architecture/03-artist-supporting-and-type.md)
- [Stage 1 from email](docs/architecture/04-stage-1-from-email.md)
- [Importing a list](docs/architecture/05-importing-a-list.md)
- [Google Sheets sync](docs/architecture/06-google-sheets-sync.md)
- [Artist genres](docs/architecture/07-artist-genres.md)
- [Sources](docs/architecture/08-sources.md)
- [Lookup pipeline](docs/architecture/09-lookup-pipeline.md)
- [Quota and the queue](docs/architecture/10-quota-and-the-queue.md)
- [Learning loops](docs/architecture/11-learning-loops.md)
- [Data model](docs/architecture/12-data-model.md)
- [API](docs/architecture/13-api.md)
- [Navigation and Home](docs/architecture/14-navigation-and-home.md)
- [Shared UI](docs/architecture/15-shared-ui.md)
- [Hosting](docs/architecture/16-hosting.md)
- [Share page](docs/architecture/17-share-page.md)
- [Public pages](docs/architecture/18-public-pages.md)
- [Multi-user](docs/architecture/19-multi-user.md)
- [Activity log and Recently deleted](docs/architecture/20-activity-log-and-recently-deleted.md)
- [Configuration](docs/architecture/21-configuration.md)
- [Testing](docs/architecture/22-testing.md)
- [Roadmap](docs/architecture/23-roadmap.md)
- [Release checks (S4)](docs/architecture/24-release-checks-s4.md)

## Recent System Additions (Details in Section Docs)

- **Shared artist genres, vocabulary, taxonomy & orbits** ([docs/architecture/07-artist-genres.md](docs/architecture/07-artist-genres.md), [docs/specs/genre-taxonomy-phase-a.md](docs/specs/genre-taxonomy-phase-a.md)): one shared genre set per artist (`writeArtistGenres`, `artist_genre_changes`), resolved through the owner's vocabulary, scene families, and macro genres; member additions (`user_artist_genres`) layer on top for that member only. B2B sets count as whole viewings per artist (or combo alias). Orbits (`artist_orbits`) and lineup co-occurrence live in shared tables.
- **Shared editions & member notices** ([docs/architecture/08-sources.md](docs/architecture/08-sources.md), [docs/architecture/12-data-model.md](docs/architecture/12-data-model.md)): member entries create `provisional` editions (name, date, venue, city, state) verified by the owner or by matching sources/member ticks (`docs/auto-verify-spec.md`). The member notice is **version 4**.
- **Artist entity cleanup** ([docs/archive/artist-entity-cleanup.md](docs/archive/artist-entity-cleanup.md)): single-transaction preview and apply (`canonical_artist_cleanup`) for blocklisting, merging, set unwrapping, B2B splitting, renaming, and alter-ego linking in Global Archive > Artists.
- **Venue name autocomplete** ([docs/specs/venue-autocomplete.md](docs/specs/venue-autocomplete.md)): the venue box in Event Details and Manage's venue rename list shared venue names (names only, `GET /api/canon/venues/suggest`) and your own past venues while typing. Picking a venue fills empty city, state and country from the shared venue records when they name one place.
- **Tour ingestion** ([docs/specs/tour-ingestion-v1.md](docs/specs/tour-ingestion-v1.md)): owner imports a tour from CSV (dry run, then commit three rows a request). Each commit request classifies only its own rows, keeps two calls free for the final `tour_commit`, and hands back rows it could not reach inside the 50-call budget as `pendingLines`, which the import screen sends again with the same batch. Tour nights are shared editions. Members' Enter and Change date match tour stops; a date off the tour makes a provisional night from the night left behind (name, new date, venue, city, state), links the member's show to it, and opens an owner review row (`tour_stop`) pointing at it; the inbox puts that same night on the tour or keeps it as its own show, so no member's show needs changing afterwards. Festival placeholders link to festival editions from the tour ledger. The same upload takes a festival series ([docs/specs/festival-import-v1.md](docs/specs/festival-import-v1.md)): one row per edition or weekend, matched by date within the series, saved verified with the headliner column as headliner billing, and no tour links.
- **Canonical artist portraits** ([docs/specs/artist-portraits.md](docs/specs/artist-portraits.md)): shared portraits live in `canonical_artist_portraits` (`supabase/migrations/0071_artist_portraits.sql`, zero personal fields) and are fetched automatically only for canonical artists with a verified MusicBrainz ID (`resolve_portraits` queue job in `src/server/portraits/job.ts`, triggered after MBID resolution and on the `:50` hourly cron sweep: MusicBrainz `url-rels` → single-artist Spotify API with daily quota and 429 breaker in `quota_ledger`). Compact square Spotify images store as-is in R2 (`PORTRAITS_BUCKET`, `src/server/portraits/storage.ts`, local disk fallback); oversized/non-square images and custom owner uploads normalize via `env.IMAGES` (`src/server/portraits/resize.ts`, 256 px and 96 px WebP with top-weighted `50% 20%` framing). Content-hashed `/portraits/*` assets serve same-origin with immutable caching and CORS (`src/server/portraits/routes.ts`); owner curation lives under `src/server/portraits/adminRoutes.ts`, while members read public-safe metadata through `GET /api/portraits` (`src/server/portraits/memberRoutes.ts`, scoped to their own seen acts, a requested edition, or up to 50 keys; sample mode returns an empty map) and render via `ArtistAvatar` (`src/components/ui/ArtistAvatar.tsx`, `src/services/portraits.ts`). Snapshot-and-restore hooks preserve portraits across `0037` / `0061` / `0062` canonical artist writes and cleanups. A large 640 px variant (`artists/<hash>-640.webp`, migration `0076`, [docs/specs/artist-photo-showcase.md](docs/specs/artist-photo-showcase.md)) is stored beside it when Spotify has an image at least 600 px on its short side (or an owner upload is that big); `lg_width = 0` marks "checked, none". Once no artist needs a normal portrait, the same `resolve_portraits` job backfills large variants (`portraits_needing_large` RPC, most-seen first, 5 per run, same Spotify budget and breaker, never changing `portrait_key` or locked/suppressed rows). `GET /api/portraits` adds `urlLg` only when a large variant exists and the owner has not switched on "Keep small (not a photo)" (`portrait_keep_small`, Manage > Artists). Big uses go through `PhotoBanner` (`src/components/ui/PhotoBanner.tsx`, wash alone without `urlLg`). Tapping an artist on Ranking > Artists opens the artist page (`src/components/ArtistPage.tsx`, `#artist=<key>` in the address so Back closes it): banner with the name, post-it counts and every went show, all from the member's own events. An event whose show is named after exactly one act (the display-only inferred Headliner rule) shows that act's large photo in the ticket header (`PhotoLayer` from `PhotoBanner.tsx`, inside `PosterHeader`); no large photo, no layer. Ranking > Artists has a third view, Photos (`src/components/RankingTiles.tsx`, remembered with the other views): square torn-paper tiles in Most seen order, laid out by the tested `placeTiles` helper (`src/services/rankingTiles.ts`: 7, 13 or 19 artists so rows are full; #1 3×3, #2 2×2; 2 columns under 700 px); big tiles use only `urlLg`, otherwise the letter tile. Share > Event cards adds a "Most seen" 1200×630 canvas card (totals, top three, and a 3×2 grid of the six most-seen acts' large photos, drawn in the browser from same-origin `/portraits/*`), and the public share page shows the same 3×2 collage above its Most seen list when at least one of the six has a large photo (`withCollagePhotos` in `src/server/share/door.ts`, names the page already lists only).
- **Ticket price currency** ([docs/specs/ticket-currency.md](docs/specs/ticket-currency.md)): `logged_events.ticket_currency` (`supabase/migrations/0077_ticket_currency.sql`, personal field) holds the ISO code of `ticket_price`; null means US dollars. The store writes it only when the event carries the key, so saves work before the migration.
- **Stats Spotlight panel** ([docs/specs/spotlight-panel.md](docs/specs/spotlight-panel.md)): replaces the per-genre "Coming up" list in the right column of `LatelyCard` (`src/components/LatelyCard.tsx`) with `SpotlightPanel` (`src/components/SpotlightPanel.tsx`), backed by pure browser-side helpers in `src/services/spotlight.ts`. Picks a random card on mount with Previous/Next controls and dots (no auto-advance; hides controls when only one card has data, and hides the panel when none do). Cards: Coming up (one line per planned event with deduplicated genres), On this day, Streak or gap (3+ consecutive months with a show, else days since the last dated went show), Most-seen artist this year (with `ArtistAvatar` and runner-up when count >= 2), and Next milestone (closest target on 10, 25, 50, then every 50 across shows, distinct artists, and venues).
