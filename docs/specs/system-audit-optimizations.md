# System Audit Optimizations (2026-12-01)

Three phased slices addressing findings from the Cloudflare Workers Observability, Supabase Logs/Advisors, and PostgreSQL performance audit.

## Slices

- **Slice 57.1: Smart Placement, subrequest budget crash fixes, 500 logging, and DB security/FK indexes**
  - Enable Cloudflare Smart Placement (`"placement": { "mode": "smart" }`) and raise `SUBREQUEST_LIMIT` to `200` in `wrangler.jsonc`.
  - Fix `runReserved` double-charge bugs in `src/server/lineup/pipeline.ts` and `worker/index.ts`, and guard cron `dueJobs` with `runReserved` + `try/catch`.
  - Skip `healAfterWrite` on brand-new editions in `src/server/canon/editions.ts` and pass `before: null` / `before: current` in `src/server/tours/commit.ts`.
  - Log HTTP 500s via `console.error` + `redactSecrets` in Express route error helpers (`src/server/lineup/http.ts` + route handlers).
  - Add idempotent migration `supabase/migrations/0067_audit_security_and_fk_indexes.sql` revoking `authenticated`/`anon`/`PUBLIC` `EXECUTE` on 4 `SECURITY DEFINER` RPCs and indexing 6 unindexed foreign keys.

- **Slice 57.2: Cron N+1 overhaul, MusicBrainz resilience, cache pruning, and stale review job cleanup**
  - Move heavy cron sweeps (`dedupeProvisionalEditions`, `runMemberBackfill`, `runCanonBackfill`, `recheckProvisional`, `runAutoLink`) to hourly staggered minute slots while keeping `dueJobs` on `* * * * *`.
  - Refactor `runAutoLink` (`src/server/canon/autoLink.ts`) to use a dirty watermark and a single batched event fetch instead of 14 per-member `listEvents()` queries.
  - Add `musicbrainz.org` (7-day TTL) to `source_response_cache` (`src/server/lineup/responseCache.ts`), move cache pruning to daily `runRetention` (`src/server/events/retention.ts`), and handle `MusicBrainzUnavailableError` gracefully on `GET /api/events/:id/name-artists`.
  - Auto-close stale `needs_review` `lookup_jobs` when `writeEdition` confirms/verifies an edition with a lineup.

- **Slice 57.3: API waterfall parallelization and frontend GET caching / dedup**
  - Parallelize `GET /api/lineup/status`, `GET /api/events`, and `GET /api/manage/canonical/venue-fill`, and optimize `listCanonicalEditionsPage` performance summaries.
  - Add lightweight client-side GET cache + in-flight deduplication + mutation invalidation in `src/services/lineupApi.ts`.
  - Decouple `EventDetail` `nameArtists` effect from `event.seen.length`.
