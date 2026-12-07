# Canonical artist portraits

Status: Approved 2026-12-07 (architectural decisions locked in [DECISIONS.md](../../.spec/DECISIONS.md) ADR-011). Building Slice 59.1, followed by a mandatory sample-audit checkpoint before Slice 59.2.

Related docs: [REQUIREMENTS.md](../../REQUIREMENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [AGENTS.md](../../AGENTS.md), [08-sources.md](../architecture/08-sources.md), [12-data-model.md](../architecture/12-data-model.md), [16-hosting.md](../architecture/16-hosting.md), [18-public-pages.md](../architecture/18-public-pages.md).

## 1. Purpose and principles

Show real portraits for canonical artists across the archive while keeping every existing invariant intact:

1. **Never invent or guess.** No AI-generated portraits, no hardcoded artist-to-image maps, and no fuzzy text search guesses. Only deterministic links starting from a verified MusicBrainz ID (`canonical_artists.mbid`).
2. **Empty is valid.** Artists without an unambiguous upstream image stay in `missing` (`no_linked_media`) and render the deterministic initials/hue circle (`Avatar` in `src/components/ArtistsView.tsx`).
3. **Every portrait carries provenance.** Store `source_type`, `source_url`, `external_id`, `license`, `attribution`, and `checked_at`.
4. **Shared catalog separation.** Portraits belong exclusively to `canonical_artists` (shared catalog) via `canonical_artist_portraits`. They never hold personal fields (`assertNoPersonalFields`), member IDs, or `logged_events` data.
5. **Sample mode isolation.** `/demo` (`src/demo/sampleData.ts`, `src/demo/sampleApi.ts`) never queries `/api` or real portrait storage; demo artists always use initials fallback.
6. **Deferred scope.** *Ticket Stub Portraits* (rendering artist portraits inside `src/components/PosterHeader.tsx` or `src/components/ShareCards.tsx` ticket stub artwork) is explicitly deferred until after Slices 59.1–59.6.

## 2. Eligibility

- Any row in `canonical_artists` where `mbid IS NOT NULL` is eligible for portrait resolution.
- No join to `event_editions` or `performances.verification` is required because `resolveArtist` (`src/server/lineup/musicbrainz.ts`) already enforces an unambiguous exact match (`score >= 95`, `exact.length === 1`) before writing an `mbid`.
- **Alter egos (`canonical_artists.alter_ego_of`)**: Each canonical artist row with its own `mbid` resolves independently. At UI/read time, an alter ego without its own `ready` portrait may fall back to its parent artist's portrait (`SupabaseLineupStore` will map `alter_ego_of` onto `ArtistIdentity.alterEgoOf` in Slice 59.2).
- **B2B / B3B & collaboration aliases**: Per [b3b-and-collaboration-aliases-spec.md](../archive/b3b-and-collaboration-aliases-spec.md), `performances` and `SeenAct` store one row per constituent artist (`artistKey` + `slotId` + `b2b`), while `artist_aliases` maps collaboration monikers. Member views render stacked mini portraits for the constituent artists in a B2B/B3B slot.

## 3. Resolution pipeline (Slice 59.1)

All external HTTP calls go through `createRateLimitedFetcher()` (`src/server/lineup/http.ts`) with `User-Agent: StubSetsConcertTracker/2.0 ( <CONTACT_EMAIL> )`, private-IP SSRF checks (`assertPublicHttpUrl`), AXS refusal (`assertNotAxs`), `maxBytes` caps, and per-invocation `currentBudget()` accounting.

```
canonical_artists (mbid)
  └─► 1. MusicBrainz: GET /ws/2/artist/<mbid>?inc=url-rels&fmt=json (1.5s spacing, 7d cache)
        ├─ extracts: wikidata QID, spotify artist ID, wikimedia image filename/URL
        └─► 2. Wikidata (batched ≤50 QIDs): wbgetentities (props=claims)
              ├─ extracts: P1902 (Spotify artist ID), P18 (Wikimedia Commons filename)
              ├─► 3. Spotify (primary when available, batched ≤50 IDs): GET /v1/artists?ids=
              │     ├─ Client Credentials (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET)
              │     ├─ Daily budget: SPOTIFY_PORTRAIT_DAILY_BUDGET (default 100 calls/UTC day)
              │     └─ HTTP 429 breaker: Retry-After with minimum 15-minute cooldown
              ├─► 4. Wikimedia Commons fallback: action=query&prop=imageinfo&iiurlwidth=512
              │     └─ validates JPEG/PNG/WebP MIME & size; stores license + extmetadata attribution
              └─► 5. None found -> status = 'missing', reason = 'no_linked_media'
```

### Upstream source rules

1. **MusicBrainz (`src/server/lineup/musicbrainz.ts`)**:
   - Add `artistUrlRels(fetcher, mbid)` querying `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`.
   - Automatically inherits `1500 ms` spacing (`http.ts`), `source_response_cache` 7-day TTL (`src/server/lineup/responseCache.ts`), and `MusicBrainzUnavailableError` parking on `429`/`502`/`503`/`504`/network errors.
2. **Wikidata (`src/server/portraits/resolve.ts`)**:
   - Batch up to 50 QIDs per request (`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=...&props=claims&format=json`).
   - Extract `P1902` (Spotify artist ID) and `P18` (Wikimedia Commons filename). Direct `spotify` / `image` URL-rels from MusicBrainz take precedence if Wikidata omits them.
3. **Spotify (`src/server/portraits/spotify.ts`)**:
   - Uses OAuth Client Credentials (`POST https://accounts.spotify.com/api/token`) when `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` are set (`SPOTIFY_CLIENT_SECRET` added to `SECRET_ENV` in `http.ts` so it is always redacted from logs).
   - Fetches `GET https://api.spotify.com/v1/artists?ids=...` in batches of up to **50 IDs per call**.
   - Guarded by `SPOTIFY_PORTRAIT_DAILY_BUDGET` (default `100` API calls per UTC day, tracked in `quota_ledger` when wired to the store) and a circuit breaker on HTTP `429` that persists `exhausted_until` for at least **15 minutes** (`max(Retry-After, 900s)`). When unconfigured, out of daily budget, or breaker-open, resolution skips Spotify cleanly (falling back to Wikimedia Commons if available, or parking/deferring retry when Spotify is the only candidate).
4. **Wikimedia Commons (`src/server/portraits/resolve.ts`)**:
   - Resolves `P18` or `image` file titles via `https://commons.wikimedia.org/w/api.php?action=query&titles=File:...&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=512&format=json`.
   - Accepts only `image/jpeg`, `image/png`, or `image/webp` within `maxBytes`; skips SVGs, PDFs, or missing files.
   - Extracts license (`LicenseShortName` / `LicenseUrl`) and artist credit (`Artist` stripped of HTML tags) into `license` and `attribution`.

### Slice 1 Sample-Audit Checkpoint (Required Gate)

Before creating database migrations, R2 buckets, or queue/UI changes:

- `scripts/portrait-sample-audit.ts` runs the Slice 1 resolver read-only against a sample of ~15–25 real `canonical_artists` rows with MBIDs from Supabase (or `--keys` / offline `--fixture` JSON).
- Writes **zero** database rows and **zero** R2 objects.
- Outputs a self-contained visual HTML report at `.tmp/portrait-sample-audit.html` (never committed) showing for each artist: name, key, MBID, resolution trace (`MB url-rels` -> `Wikidata QID` -> `Spotify`/`Wikimedia`), source URL, license/attribution, MIME/dimensions, and embedded 256×256 + 96×96 previews (or explicit skip/miss reason).
- Charlie reviews `.tmp/portrait-sample-audit.html` and confirms accuracy before Slice 59.2 begins.

## 4. Storage, resizing, and serving (Slice 59.3)

- **Object storage**: Cloudflare R2 bucket binding `PORTRAITS_BUCKET` in `wrangler.jsonc`. Local Node dev (`server.ts`) uses a disk directory under `DATA_DIR/portraits/`.
- **Resizing strategy**:
  - **Compact square upstream images** (e.g., Spotify 640×640 / 300×300 square JPEGs within dimension/byte bounds) are stored as-is (avoiding unnecessary Worker transforms).
  - **Non-square or oversized originals** (e.g., Wikimedia Commons photos) and **custom owner uploads** are resized via the **Cloudflare Images Binding (`env.IMAGES`)** into `256×256` and `96×96` WebP using top-weighted face framing (`fit: 'cover'`, gravity `50% 20%`). In local Node dev when `env.IMAGES` is absent, bounded source bytes are stored directly.
- **Same-origin Worker route**:
  - Served at `/portraits/<key>` (content-hashed filenames such as `<sha256>-256.webp` or `<sha256>.jpg`) directly by `worker/index.ts` (before `ASSETS`) and mirrored in `server.ts`.
  - Response headers:
    - `Cache-Control: public, max-age=31536000, immutable`
    - `Access-Control-Allow-Origin: *` (prevents `<canvas>` tainting in `ShareCards.tsx`)
    - `X-Content-Type-Options: nosniff`
    - `Content-Type` matching stored image bytes
  - Same-origin `/portraits/*` satisfies the strict `img-src 'self'` CSP in `src/server/share/page.ts`. If portraits are exposed on public `/s/*` share pages, `/portraits/` is added to `PUBLIC_PREFIXES` (`src/server/site/publicPaths.ts`), `docs/architecture/18-public-pages.md`, `wrangler.jsonc` `run_worker_first`, and the Cloudflare Access bypass list (content-hashed shared catalog images carry zero personal fields).

## 5. Data model and dual-store contract (Slice 59.2)

Migration `supabase/migrations/0071_artist_portraits.sql` adds a sibling table rather than altering `canonical_artists`, keeping the fixed 4-column projection in `0037_canonical_artist_atomic_changes.sql` (`canonical_json_artist`) and `0061`/`0062` (`canonical_artist_cleanup`) untouched:

```sql
create table if not exists public.canonical_artist_portraits (
  artist_key text primary key references public.canonical_artists(key) on delete cascade,
  mbid text,
  status text not null check (status in ('ready', 'missing', 'failed', 'suppressed')),
  source_type text check (source_type in ('spotify', 'wikimedia', 'manual', 'none')),
  source_url text,
  external_id text,
  license text,
  attribution text,
  content_hash text,
  object_key_256 text,
  object_key_96 text,
  width int,
  height int,
  mime text,
  reason text,
  owner_locked boolean not null default false,
  checked_at timestamptz not null default now(),
  retry_after timestamptz,
  updated_at timestamptz not null default now()
);
```

- **RLS**: Enable row level security; `members_read` (`for select to authenticated using (true)`), `service_role` writes only (same pattern as `canonical_artists` in `0026`/`0039`).
- **Dual-store parity**: `LineupStore` portrait methods (`getArtistPortrait`, `getArtistPortraits`, `upsertArtistPortrait`, `listArtistsNeedingPortraits`) behave identically in `SupabaseLineupStore` and `FileLineupStore`. Slice 59.2 also fixes `SupabaseLineupStore` (`getArtist`, `getArtists`, `listArtists`) to select and map `alter_ego_of` onto `ArtistIdentity.alterEgoOf`.
- **Rename & merge propagation (Slice 59.4)**: `canonicalManage.ts` (`renameArtist`, `mergeArtists`) moves portrait records with the artist key (on merge, an existing `owner_locked` or `ready` target portrait wins; otherwise the source portrait moves to the target key).

## 6. Queue, cron, and subrequest budget (Slice 59.4)

- `LookupJob.kind` adds `'resolve_portraits'`, processed on `LOOKUP_QUEUE` (`max_concurrency: 1`, `max_batch_size: 1`) so per-host rate limits hold inside the isolate.
- Each queue step processes at most **5 artists** (batching Wikidata `wbgetentities` and Spotify `/v1/artists?ids=` across the batch), keeping total external + Supabase subrequests well inside both `budget.ts` (`50` fallback) and `wrangler.jsonc` (`SUBREQUEST_LIMIT: 200`).
- Cron in `worker/index.ts` schedules a dedicated hourly minute slot (e.g., `:05`) to enqueue `resolve_portraits` when `canonical_artists` rows with `mbid IS NOT NULL` lack a `canonical_artist_portraits` row or have passed `retry_after`. Post-confirm/post-ingest flows that resolve MBIDs also queue portrait resolution.

## 7. Owner curation & UI integration (Slices 59.5–59.6)

- **Owner curation (`Global archive > Artists`, Slice 59.5)**:
  - `src/components/CanonicalArtistEntry.tsx` and `src/components/CanonicalArchive.tsx` display the 256×256 portrait preview, source badge, upstream link + license/attribution, `"Refresh portrait"`, `"Suppress"` (`status = 'suppressed', owner_locked = true`), and optional owner image upload (`env.IMAGES` 256/96 WebP).
- **Member surfaces (Slice 59.6)**:
  - Shared `ArtistAvatar` (`src/components/ui/ArtistAvatar.tsx`) renders `/portraits/<objectKey>` (`96` for list rows/chips, `256` for cards/headers) with `loading="lazy"` and automatic fallback to the deterministic `hue`/`initials` badge on missing/error, plus stacked avatars for B2B/B3B slots and `alter_ego_of` read fallback.
  - Integrated into `src/components/ArtistsView.tsx`, `src/components/EventDetail.tsx`, `src/components/LineupTable.tsx`, and `src/components/StatsView.tsx`.
