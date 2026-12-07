# Canonical artist portraits

Status: Approved 2026-12-07 (Option B — leanest start: MusicBrainz `url-rels` → Spotify `GET /v1/artists/{id}`; architectural decisions locked in [DECISIONS.md](../../.spec/DECISIONS.md) ADR-011). Building Slice 59.1, followed by a mandatory read-only sample-audit checkpoint before Slice 59.2.

Related docs: [REQUIREMENTS.md](../../REQUIREMENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [AGENTS.md](../../AGENTS.md), [08-sources.md](../architecture/08-sources.md), [12-data-model.md](../architecture/12-data-model.md), [13-api.md](../architecture/13-api.md), [15-shared-ui.md](../architecture/15-shared-ui.md), [16-hosting.md](../architecture/16-hosting.md), [18-public-pages.md](../architecture/18-public-pages.md), [b3b-and-collaboration-aliases-spec.md](../archive/b3b-and-collaboration-aliases-spec.md), [artist-entity-cleanup.md](../archive/artist-entity-cleanup.md).

---

## 1. Purpose, principles, and invariants

Show real portraits for canonical artists across the archive while keeping every StubSets invariant intact:

1. **Never invent or guess.** No AI-generated portraits, no hardcoded artist-to-image maps, and no fuzzy name-only web/image searches. Automated resolution only starts from a verified MusicBrainz ID (`canonical_artists.mbid`) and follows an explicit direct Spotify URL relation (`open.spotify.com/artist/{id}`).
2. **Empty is valid.** Artists without an `mbid`, without a direct Spotify URL relation in MusicBrainz, or without a Spotify image stay in `missing` (`no_spotify_rel` or `spotify_no_image`) and render the deterministic monogram circle (`ArtistAvatar` in `src/components/ui/ArtistAvatar.tsx`, extracted from `src/components/ArtistsView.tsx`).
3. **Every portrait carries provenance.** Store `portrait_source`, `source_url`, `spotify_id`, `mbid`, `width`, `height`, `mime`, and `portrait_fetched_at`.
4. **Strict shared-catalog separation.** Portraits live exclusively on the shared catalog (`canonical_artist_portraits`) and never hold personal fields (`companions`, `notes`, `rating`, `price`, `attendance`; enforced by `assertNoPersonalFields`), member IDs, or `logged_events` data. Members receive portrait metadata only for their own seen acts and the editions they view.
5. **Sample mode isolation.** `/demo` (`src/demo/sampleData.ts`, `src/demo/sampleApi.ts`) never queries real `/api` endpoints or `/portraits/*` R2 storage; sample artists always render deterministic monogram fallbacks.
6. **Capture stays instantaneous.** Stage 1 capture (`CaptureBar.tsx`, `SuggestInput.tsx`) never fetches or renders portraits and never waits on portrait resolution.
7. **Spotify Terms trade-off (explicitly accepted).** Spotify Developer Terms prohibit permanent caching of Spotify image assets (same terms pattern documented in [08-sources.md](../architecture/08-sources.md)). For this private, non-commercial personal concert archive ([REQUIREMENTS.md](../../REQUIREMENTS.md) §2), Charlie explicitly accepts this personal-scale trade-off in ADR-011; provenance is stored on every row and any artist portrait can be suppressed or replaced in one tap.

---

## 2. Eligibility and identity model

- **Automated eligibility:** Any row in `canonical_artists` with `mbid IS NOT NULL` is eligible for automated portrait resolution.
  - No join to `event_editions` or `performances.verification` is required because `resolveArtist()` (`src/server/lineup/musicbrainz.ts`) already enforces an unambiguous exact match (`score >= 95`, `exact.length === 1`) before writing `canonical_artists.mbid`.
  - Artists without an `mbid` (including provisional/unverified member-typed acts) **never** trigger automated fetches and always render monograms.
- **Alter egos (`canonical_artists.alter_ego_of`):**
  - Each canonical artist with its own `mbid` resolves its own portrait independently (e.g., `Virtual Self` resolves its own portrait if it has an MBID).
  - At read/UI time, if an alter ego has no `ready` portrait of its own and is **not** explicitly `suppressed`, `resolveArtistPortraits` falls back (1-hop, cycle-safe) to its parent artist's `ready` portrait via `alter_ego_of`.
  - Slice 59.2 fixes the existing gap in `SupabaseLineupStore` (`getArtist`, `getArtists`, `listArtists`, `listUnresolvedArtists`) so `canonical_artists.alter_ego_of` is mapped onto `ArtistIdentity.alterEgoOf`.
- **Solo aliases (`artist_aliases`):**
  - When a solo alias maps to a single canonical artist key (not a collaboration moniker), `resolveArtistPortraits` follows `artist_aliases[key]` to resolve the canonical artist's portrait.
- **B2B / B3B+ and collaboration aliases:**
  - Per [b3b-and-collaboration-aliases-spec.md](../archive/b3b-and-collaboration-aliases-spec.md), `performances` and `SeenAct` store one row per constituent artist (`artistKey` + `slotId` + `b2b`), while `artist_aliases` maps named collaborative projects (e.g., `Kx5`, `Subjohnics`).
  - Named collaboration aliases without their own canonical solo portrait and B2B/B3B+ slots render overlapping constituent avatars (see Section 8) rather than inventing or searching for a group photo.

---

## 3. Sourcing pipeline, rate limits, and budget (Option B — leanest start)

v1 starts strictly with **MusicBrainz `url-rels` → Spotify `GET /v1/artists/{id}` → Silent `missing`**. Wikidata (`P1902`/`P18`) and Wikimedia Commons (`imageinfo`) fallbacks are intentionally omitted from Slices 59.1–59.6 and deferred until the Slice 59.1 sample audit or live production gaps justify adding them (see Section 11).

All metadata HTTP calls go through `createRateLimitedFetcher()` (`src/server/lineup/http.ts`), inheriting `User-Agent: StubSetsConcertTracker/2.0 ( <CONTACT_EMAIL> )`, SSRF checks (`assertPublicHttpUrl`), AXS refusal (`assertNotAxs`), `maxBytes` caps, and per-invocation `currentBudget()` accounting.

```
canonical_artists (mbid IS NOT NULL)
  │
  ▼ Stage A: MusicBrainz GET /ws/2/artist/{mbid}?inc=url-rels&fmt=json
  │   • 1500 ms host spacing, 7-day responseCache.ts TTL, MusicBrainzUnavailableError park
  │   • extracts: direct Spotify artist ID (open.spotify.com/artist/{id})
  │   • passively notes hasWikidataRel (zero extra requests) for Slice 1 audit diagnostics
  │   • if no Spotify URL-rel -> Stage C: portrait_status = 'missing', portrait_error = 'no_spotify_rel'
  │
  ▼ Stage B: Spotify GET /v1/artists/{id} (single-artist calls, paced at 300 ms)
  │   • Note: batched GET /v1/artists?ids= returns 403 Forbidden for Spotify Development Mode apps
  │   • OAuth Client Credentials (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET)
  │   • daily budget: SPOTIFY_PORTRAIT_DAILY_BUDGET (default 100 artist calls/UTC day) in quota_ledger
  │   • 429 breaker: Retry-After with minimum 15-minute cooldown in quota_ledger
  │   • selects smallest square image with width >= 300 (or closest >= 256; fallback largest >= 96)
  │   • on mid-batch budget exhaustion or 429 breaker: preserves already-fetched artists and
  │     pauses the remainder without marking them 'missing' (defers with retry_after = retryAt)
  │   • if Spotify returns no valid image -> Stage C: portrait_status = 'missing', portrait_error = 'spotify_no_image'
  │
  ▼ Stage C: Silent fallback
      • portrait_status = 'missing', portrait_source = 'none'
      • UI renders deterministic monogram fallback
```

### 3.1 Host spacing and secret redaction (`src/server/lineup/http.ts`)

`http.ts` strips a leading `www.` before looking up `HOST_INTERVAL_MS` (`parsed.hostname.replace(/^www\./, '')`). Keep only the hosts needed for v1:

- `HOST_INTERVAL_MS`:
  - `'musicbrainz.org': 1500` (existing)
  - `'accounts.spotify.com': 500` (added)
  - `'api.spotify.com': 300` (added)
  - `'i.scdn.co': 200` (added)
- `SECRET_ENV` addition:
  - `'SPOTIFY_CLIENT_SECRET'` (guarantees automatic redaction from logs, traces, and job errors via `redactSecrets`).

### 3.2 Stage A: MusicBrainz `artistUrlRels` (`src/server/lineup/musicbrainz.ts`)

Add `artistUrlRels(fetcher: Fetcher, mbid: string)`:

- Endpoint: `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(mbid)}?inc=url-rels&fmt=json`
- Goes through `mbGet()` so it automatically inherits:
  - `1500 ms` host spacing (`http.ts`) and `RETRY_HOSTS` 503/429 retry handling,
  - `source_response_cache` 7-day TTL (`MB_CACHE_TTL_MS` in `src/server/lineup/responseCache.ts` when `SOURCE_CACHE=on`),
  - `MusicBrainzUnavailableError` (with `retryAfterSeconds`) on `429`/`502`/`503`/`504` or network failure.
- Parses `relations` where `target-type === 'url'` and `ended !== true`:
  - **`spotifyId`:** first URL matching `^https?:\/\/open\.spotify\.com\/artist\/([A-Za-z0-9]{22})(?:[/?#]|$)` (accepts `streaming` / `free streaming` / `social network` relation types). Also records `spotifyUrl = https://open.spotify.com/artist/${spotifyId}`.
  - **`hasWikidataRel` (passive zero-extra-request diagnostic only):** `true` if any active URL-rel matches `^https?:\/\/(?:www\.)?wikidata\.org\/wiki\/Q\d+(?:[/?#]|$)`. Never triggers a Wikidata HTTP request; used strictly in the Slice 59.1 sample-audit funnel report so Charlie can see how many `no_spotify_rel` misses have a Wikidata link if we ever want to evaluate adding a fallback later.

### 3.3 Stage B: Spotify Client Credentials, single-artist fetch, budget & circuit breaker (`src/server/portraits/spotify.ts`)

- **Credentials:** `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` env vars/secrets. If either is absent, Stage B returns `{ configured: false }` and pauses/defers cleanly without writing `'missing'` rows.
- **OAuth Client Credentials token:**
  - `POST https://accounts.spotify.com/api/token` with `Content-Type: application/x-www-form-urlencoded`, `Authorization: Basic ${btoa(`${clientId}:${clientSecret}`)}`, body `grant_type=client_credentials`.
  - Charges `currentBudget()?.take()`, enforces 10-second timeout, never logs credentials or token, and caches `{ accessToken, expiresAtMs }` in isolate memory with a 60-second early-refresh margin.
- **Single-artist fetch (Dev Mode constraint):**
  - Live Slice 1 testing confirmed that Spotify Development Mode apps receive **`403 Forbidden`** on batched `GET https://api.spotify.com/v1/artists?ids=...`, whereas single-artist **`GET https://api.spotify.com/v1/artists/${encodeURIComponent(id)}`** returns **`200 OK`** with the full `images` array (`640×640`, `320×320`, `160×160`).
  - Stage B therefore fetches unique artist IDs sequentially through `GET https://api.spotify.com/v1/artists/{id}`, paced by the `api.spotify.com` `300 ms` host interval in `http.ts`.
  - For each returned artist, inspects `images: Array<{ url: string; width: number | null; height: number | null }>`:
    - Filter to valid `https://` URLs with positive dimensions (or unknown dimensions as last resort) and square-ish aspect ratio when known (`max/min <= 1.2`).
    - Selection order:
      1. Smallest square image with `width >= 300` (picks 320×320 over 640×640 to minimize transfer & storage),
      2. Otherwise closest image with `width >= 256`,
      3. Otherwise largest image with `width >= 96`,
      4. Otherwise `null` (`portrait_error = 'spotify_no_image'`).
- **Cross-invocation daily budget and 429 circuit breaker (persisted in `quota_ledger`):**
  - Uses existing `store.getQuota(key)` / `store.setQuota(usage)` (`quota_ledger` table, zero new migrations, dual-store parity in `SupabaseLineupStore` and `FileLineupStore`, same pattern as ADR-003):
    - **Daily call counter key:** `spotify:portraits:day:${utcDate}` (UTC `YYYY-MM-DD`). Cap: `SPOTIFY_PORTRAIT_DAILY_BUDGET` env var, default **`100`** single-artist `GET /v1/artists/{id}` calls per UTC day (**1 unit per artist call** = 100 artists/day, comfortably inside Spotify Dev Mode limits). The run reads the quota once before the loop, tracks `used + countThisRun` in memory, and flushes the updated counter in a single `setQuota()` write at the end of the run (or immediately on pause/429). When `used >= dailyBudget`, Stage B stops immediately with `{ paused: true, reason: 'daily_budget', retryAt: nextUtcMidnight }`.
    - **429 circuit breaker key:** `spotify:portraits:breaker`. On HTTP `429` from Spotify (token or `/v1/artists/{id}`), parse `Retry-After` header (seconds or HTTP-date) and compute cooldown `Math.max(retryAfterSeconds, 900)` (**minimum 15 minutes**). Persist `exhaustedUntil = new Date(now + cooldownMs).toISOString()` on `spotify:portraits:breaker`.
  - **Mid-batch pause semantics:** When Stage B pauses (unconfigured, daily budget reached mid-batch, or 429 breaker tripped mid-batch), **artists already fetched earlier in the batch are preserved and persisted**, while every unreached artist with a Spotify ID returns `deferred` with `retryAt` (never marked `'missing'` or `'failed'`) so the caller parks the remainder until `retryAt` without overwriting existing rows.
  - In read-only CLI mode (`scripts/portrait-sample-audit.ts`), an in-memory quota adapter implements the same interface so zero DB writes occur.

### 3.4 Binary download safety (`fetchBinary` in `src/server/lineup/http.ts`)

`Fetcher.get()` decodes responses with `TextDecoder` (which corrupts binary image bytes). Add a sibling `fetchBinary(url, opts)` helper in `src/server/lineup/http.ts` sharing the exact same SSRF, AXS, redirect, host-spacing, and budget primitives:

- **URL & redirect guards:** `assertPublicHttpUrl` + `assertNotAxs` on the initial URL and every redirect hop (max 3 redirects); each hop calls `currentBudget()?.take()`.
- **Timeout:** `10_000 ms` (10 seconds) via `AbortController`.
- **Byte cap:** `10 * 1024 * 1024` (**10 MiB** = `10_485_760` bytes), checked via both `Content-Length` header and streaming `Uint8Array` chunk accumulator (cancels stream immediately on overflow -> `portrait_error = 'download_too_large'`).
- **MIME & magic-byte validation:**
  - `Content-Type` (stripped of `; ...` parameters) must be `image/jpeg`, `image/png`, or `image/webp`.
  - Verify file signature magic bytes on the downloaded buffer so HTML/JSON error pages served with misconfigured headers are rejected (`portrait_error = 'invalid_mime'`):
    - JPEG: `FF D8 FF`
    - PNG: `89 50 4E 47 0D 0A 1A 0A`
    - WebP: `RIFF` at bytes `0..3` and `WEBP` at bytes `8..11`
- Returns `{ url, status, contentType, bytes: Uint8Array }`.

---

## 4. Slice 59.1 sample-audit checkpoint (mandatory gate)

Before writing migrations, provisioning R2 buckets, or changing any UI/queue code (Slices 59.2–59.6), Slice 59.1 delivers a read-only CLI audit script:

- **Path:** `scripts/portrait-sample-audit.ts`
- **Hard read-only rule:** Zero database writes (`canonical_artist_portraits`, `quota_ledger`, `source_response_cache` are never mutated) and zero R2 writes.
- **CLI flags:**
  - `--limit <N>` (default `20`): sample up to `N` real `canonical_artists` rows with `mbid IS NOT NULL` from Supabase (deterministic ordering or spread across catalog).
  - `--keys <k1,k2,...>`: audit specific normalized artist keys (e.g., solo artists, alter egos, niche DJs, major headliners).
  - `--fixture <path>`: offline JSON fixture (`Array<{ key, name, mbid }>`) for deterministic offline/CI runs without Supabase credentials.
  - `--out <path>` (default `.tmp/portrait-sample-audit.html`, gitignored): output path for the self-contained visual HTML report.
- **Report contents (`.tmp/portrait-sample-audit.html`):**
  - **Funnel summary header:**
    1. **Total sampled**
    2. **MB direct Spotify link** (`open.spotify.com/artist/{id}` present)
    3. **Spotify portrait found** (image URL resolved and inspected)
    4. **Missing (`no_spotify_rel`)** — with zero-request diagnostic sub-count: **of which `N` had a `wikidata.org` relation in MB** (quantifies exact potential upside before deciding if Wikidata/Wikimedia fallbacks are ever worth adding)
    5. **Missing (`spotify_no_image`)** (Spotify link present, empty `images[]`)
    6. **Errors / Paused** (MusicBrainz unavailable, Spotify unconfigured/budget/429 paused, download/validation failure)
  - Per-artist row/card showing: artist `name`, `key`, `mbid` (linked to MusicBrainz), resolution trace (`MB url-rels` -> `Spotify`), `hasWikidataRel` diagnostic badge (when `no_spotify_rel`), upstream `source_url`, natural `width × height`, MIME, byte size, fast-path vs `env.IMAGES` resize decision preview, and visual previews at `256×256` and `96×96` (with `object-cover object-[50%_20%]`) alongside the deterministic monogram fallback (or explicit skip/miss reason).
- **Gate:** Charlie visually inspects `.tmp/portrait-sample-audit.html` and confirms hit rate, portrait accuracy, and crop framing before Slice 59.2 starts (or decides whether the `no_spotify_rel` + `hasWikidataRel` gap warrants adding a fallback).

---

## 5. Storage, image normalization/resizing, and serving

### 5.1 Storage bindings and paths

- **Cloudflare R2 (`wrangler.jsonc`):**
  - Add `"r2_buckets": [{ "binding": "PORTRAITS_BUCKET", "bucket_name": "stubsets-portraits" }]`.
  - Add `"images": { "binding": "IMAGES" }`.
  - **PR preview isolation:** Under `"previews"` in `wrangler.jsonc`, do **not** bind the production `PORTRAITS_BUCKET` (omit `r2_buckets` in previews so PR previews can never mutate production portrait storage).
- **Local Node development (`server.ts`):**
  - Stores objects on disk under `${DATA_DIR || './data'}/portraits/` (e.g., `data/portraits/artists/<hash>.jpg`).
- **Content-hashed object keys:**
  - Hash `<hash>` = first 32 lowercase hex characters of `SHA-256(primaryBytes)` (128-bit collision resistance, tidy URLs).
  - Key grammar (strictly validated on read and write):
    `^artists\/[0-9a-f]{16,64}(?:-(?:256|96))?\.(?:webp|jpg|png)$`
  - Because filenames are content-hashed, replacing an artist's portrait writes a new key (never mutates bytes under an old immutable URL). Old orphaned keys may be cleaned up asynchronously or left for periodic GC; no stale CDN cache is ever served.

### 5.2 Normalization & resizing decision thresholds (`src/server/portraits/resize.ts`)

1. **Pure-TS dimension parser (zero WASM):**
   - Parse natural `{ width, height }` directly from JPEG (`SOF0`/`SOF1`/`SOF2` markers), PNG (`IHDR` bytes 16–23), and WebP (`VP8`, `VP8L`, `VP8X` headers).
   - If dimensions cannot be parsed, reject with `portrait_error = 'invalid_image_header'`.
   - **Minimum dimension floor:** Reject any image with `width < 64 || height < 64` (`portrait_error = 'image_too_small'`).
2. **Store-as-is fast path (skip `env.IMAGES`):**
   Keep the downloaded bytes untouched as a **single** R2 object (`portrait_key = artists/<hash>.<ext>`, `portrait_key_96 = null`) when **all** five conditions hold:
   - `source === 'spotify'` (automated upstream only; custom `manual` admin uploads always normalize to strip EXIF metadata and enforce output format),
   - `mime` is `'image/jpeg'` or `'image/webp'` (PNGs normalize to WebP for size),
   - Square aspect ratio within 5% tolerance: `Math.max(width, height) / Math.min(width, height) <= 1.05`,
   - Dimensions within compact bounds: `Math.min(width, height) >= 96` and `Math.max(width, height) <= 640`,
   - Compact payload size: `bytes.byteLength <= 153_600` (**150 KB**).
   - *Expected hit rate:* Spotify's 320×320 (~25–45 KB) and most 640×640 (~60–120 KB) square JPEGs satisfy all five criteria and incur zero Cloudflare Images transform usage.
3. **Cloudflare Images Binding (`env.IMAGES`) normalization path:**
   Used whenever the fast path does **not** qualify (non-square `> 1.05`, oversized `> 640px` or `> 150 KB`, `image/png`, or **any** custom admin upload):
   - **Primary variant (`portrait_key = artists/<hash>-256.webp`):**
     `env.IMAGES.input(stream).transform({ width: 256, height: 256, fit: 'cover', gravity: { x: 0.5, y: 0.2 } }).output({ format: 'image/webp', quality: 82 })`
   - **Thumbnail variant (`portrait_key_96 = artists/<hash>-96.webp`):**
     `env.IMAGES.input(stream).transform({ width: 96, height: 96, fit: 'cover', gravity: { x: 0.5, y: 0.2 } }).output({ format: 'image/webp', quality: 78 })`
   - Top-weighted face bias (`gravity: { x: 0.5, y: 0.2 }`, matching CSS `object-[50%_20%]`) keeps artists' heads centered in non-square photos and custom uploads.
   - `<hash>` is computed from the 256px WebP output bytes and shared by both `-256.webp` and `-96.webp`.
4. **Local Node dev fallback (when `env.IMAGES` is absent):**
   - Validates MIME, magic bytes, minimum `64×64` floor, and `<= 10 MiB` cap, then stores bounded source bytes directly at `DATA_DIR/portraits/artists/<hash>.<ext>` (`portrait_key_96 = null`). UI `object-cover object-[50%_20%]` maintains consistent framing.

### 5.3 Same-origin `/portraits/*` serving & `PUBLIC_PREFIXES` parity

- **Worker route (`worker/index.ts` -> `src/server/portraits/routes.ts`):**
  - Intercepted in `worker/index.ts` immediately after `frontDoor()` and **before** `env.ASSETS.fetch()`.
  - Add `"/portraits/*"` to `assets.run_worker_first` in `wrangler.jsonc` so Workers Static Assets never serves `404.html` for `/portraits/*`.
  - Mirror the exact route in `server.ts` reading from `DATA_DIR/portraits/` (with `path.resolve` containment check).
  - Supports `GET` and `HEAD` only (other methods return `405 Method Not Allowed`).
  - Validates object key against `^artists\/[0-9a-f]{16,64}(?:-(?:256|96))?\.(?:webp|jpg|png)$` (rejects `..`, `%2e`, or malformed keys with `404` before touching R2/disk).
  - **Response headers:**
    - `Content-Type`: strictly derived from validated extension (`image/webp`, `image/jpeg`, `image/png`)
    - `Cache-Control: public, max-age=31536000, immutable`
    - `Access-Control-Allow-Origin: *` (prevents `<canvas>` tainting in `ShareCards.tsx`)
    - `X-Content-Type-Options: nosniff`
    - `ETag: "<etag>"` (returns `304 Not Modified` when `If-None-Match` matches)
- **Public allowlist & CSP parity (required for `tests/publicPages.test.ts`):**
  - Same-origin `/portraits/*` satisfies `img-src 'self'` in `SHARE_HEADERS` (`src/server/share/page.ts`).
  - Add `'/portraits/'` to `PUBLIC_PREFIXES` in `src/server/site/publicPaths.ts` (content-hashed shared catalog portraits carry zero personal fields).
  - Add `Disallow: /portraits/` to `robotsTxt()` in `src/server/site/publicPaths.ts`.
  - Add `` `/portraits/*` `` to the **Public allowlist** bullet in `docs/architecture/18-public-pages.md` (verified by `tests/publicPages.test.ts`).
  - **Deploy note:** Add `/portraits/*` to the Cloudflare Access bypass policy in Cloudflare Zero Trust alongside the other `PUBLIC_PREFIXES`.

---

## 6. Database schema, RLS, dual-store parity, and 0037/0061/0062 safety

### 6.1 Migration `supabase/migrations/0071_artist_portraits.sql`

Portraits live in a dedicated sibling table rather than adding columns to `canonical_artists`, keeping the fixed 4-column `canonical_json_artist` projection in `0037_canonical_artist_atomic_changes.sql` and the cleanup functions in `0061_artist_cleanup.sql` / `0062_artist_cleanup_universe_fallback.sql` untouched:

```sql
-- Canonical artist portraits (docs/specs/artist-portraits.md, ADR-011).
-- Dedicated sibling table to avoid altering canonical_artists or the 0037/0061/0062 RPC projections.
-- Shared catalog metadata only: never holds personal fields or member IDs.

create table if not exists public.canonical_artist_portraits (
  artist_key text primary key references public.canonical_artists(key) on delete cascade,
  mbid text,
  portrait_status text not null check (portrait_status in ('ready', 'missing', 'failed', 'suppressed')),
  portrait_key text,
  portrait_key_96 text,
  portrait_source text check (portrait_source in ('spotify', 'manual', 'none')),
  spotify_id text,
  portrait_locked boolean not null default false,
  portrait_fetched_at timestamptz,
  portrait_error text,
  source_url text,
  width int,
  height int,
  mime text,
  retry_after timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists canonical_artist_portraits_status_idx
  on public.canonical_artist_portraits (portrait_status);

create index if not exists canonical_artist_portraits_retry_idx
  on public.canonical_artist_portraits (retry_after)
  where retry_after is not null and not portrait_locked;

alter table public.canonical_artist_portraits enable row level security;

drop policy if exists "members_read" on public.canonical_artist_portraits;
create policy "members_read"
  on public.canonical_artist_portraits
  for select to authenticated
  using (true);
```

- **RLS:** `members_read` allows authenticated reads (`using (true)`); no write policy exists, so only `service_role` (server) can insert, update, or delete (exact pattern of `canonical_artists` in `0026`/`0039`).
- **Column semantics:**
  - `portrait_status`:
    - `'ready'` — `portrait_key` is populated and points to a valid object in R2/disk.
    - `'missing'` — resolved cleanly with no linked media (`portrait_error = 'no_spotify_rel'` or `'spotify_no_image'`).
    - `'failed'` — transient/download/validation failure (`portrait_error` populated; `retry_after` set with backoff).
    - `'suppressed'` — owner explicitly chose monogram (`portrait_locked = true`; never overwritten automatically, never falls back to alter-ego parent).
  - `portrait_source`: `'spotify' | 'manual' | 'none'` (extensible via a small future `ALTER TABLE` if a secondary source like Wikimedia is ever enabled).
  - `portrait_key` — primary R2 key (`artists/<hash>.jpg` for as-is fast path, or `artists/<hash>-256.webp` when normalized via `env.IMAGES`).
  - `portrait_key_96` — optional 96px thumbnail R2 key (`artists/<hash>-96.webp`) when generated via `env.IMAGES`; null when single as-is object is stored.
  - `portrait_locked` — `true` for manual uploads, owner Spotify URL links, and owner suppression; automated sweeps skip locked rows.
  - `mbid` — snapshot of `canonical_artists.mbid` at fetch time; if `canonical_artists.mbid` later changes on an unlocked row, `listArtistsNeedingPortraits` treats the row as eligible for re-fetch.

### 6.2 TypeScript contract & dual-store parity (`LineupStore`)

Add to `src/server/lineup/types.ts`:

```ts
export type PortraitStatus = 'ready' | 'missing' | 'failed' | 'suppressed';
export type PortraitSource = 'spotify' | 'manual' | 'none';

export interface ArtistPortrait {
  artistKey: string;
  mbid?: string;
  portraitStatus: PortraitStatus;
  portraitKey?: string;
  portraitKey96?: string;
  portraitSource?: PortraitSource;
  spotifyId?: string;
  portraitLocked: boolean;
  portraitFetchedAt?: string;
  portraitError?: string;
  sourceUrl?: string;
  width?: number;
  height?: number;
  mime?: string;
  retryAfter?: string;
  updatedAt: string;
}

export interface PortraitHealthCounts {
  eligibleWithMbid: number;
  ready: number;
  missing: number;
  failed: number;
  suppressed: number;
  manual: number;
  unfetched: number;
}
```

Add to `LineupStore` (`src/server/lineup/store/types.ts`), implemented identically in `SupabaseLineupStore` and `FileLineupStore`:

- `getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null>`
- `getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]>` (chunked by 200 keys in Supabase)
- `listArtistPortraits(): Promise<ArtistPortrait[]>` (paged by 1000 in Supabase, for owner Global Archive > Artists)
- `upsertArtistPortrait(portrait: ArtistPortrait): Promise<void>`
- `upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void>` (single batch upsert in Supabase)
- `deleteArtistPortrait(artistKey: string): Promise<void>`
- `listArtistsNeedingPortraits(limit: number, now?: Date): Promise<ArtistIdentity[]>` — returns up to `limit` `canonical_artists` rows where `mbid IS NOT NULL` AND either:
  1. no `canonical_artist_portraits` row exists, OR
  2. `portrait_locked = false` AND `portrait_status = 'failed'` AND `(retry_after IS NULL OR retry_after <= now)`, OR
  3. `portrait_locked = false` AND `canonical_artist_portraits.mbid IS DISTINCT FROM canonical_artists.mbid` (MBID changed).
- `portraitHealthCounts(): Promise<PortraitHealthCounts>`

**`alter_ego_of` fix in `SupabaseLineupStore` (Slice 59.2):**
- `getArtist`, `getArtists`, `listArtists`, and `listUnresolvedArtists` in `src/server/lineup/store/supabaseStore.ts` currently drop `r.alter_ego_of`. Map `...(r.alter_ego_of ? { alterEgoOf: r.alter_ego_of } : {})` in all four readers.
- In `upsertArtist`, include `...(a.alterEgoOf !== undefined ? { alter_ego_of: a.alterEgoOf ?? null } : {})` so MBID resolution (which omits `alterEgoOf`) never wipes an existing `alter_ego_of` link.

### 6.3 Critical cascade-delete protection on `0037` / `0061` / `0062` (Slice 59.4)

**Important PostgreSQL constraint behavior:** `canonical_artist_write` in `supabase/migrations/0037_canonical_artist_atomic_changes.sql` (lines 356–363) deletes and re-inserts `canonical_artists` rows for **every** key in `artists.before` — including unchanged keys during `canonical-alias-add`/`canonical-alias-remove` and the surviving target key during `canonical-merge`. Similarly, `canonical_artist_cleanup` (`0061`/`0062`) deletes source `canonical_artists` rows during rename, merge, blocklist, and split.

Because `canonical_artist_portraits.artist_key` references `canonical_artists(key) on delete cascade` and `0037`/`0061`/`0062` are intentionally left untouched, a bare RPC call would **cascade-delete** portraits (including `portrait_locked = true` manual uploads) for touched keys.

To prevent any portrait loss across both `SupabaseLineupStore` and `FileLineupStore`:

1. **`applyCanonicalArtistChange` & `undoCanonicalArtistChange` (`supabaseStore.ts`, `fileStore.ts`) + `applyArtistChangePlan` (`canonicalManage.ts`):**
   - **Before** executing the RPC / delete-and-reinsert write, snapshot `beforePortraits = await getArtistPortraits(touchedKeys)` (covering all keys in `artists.before` and `artists.after`).
   - **Immediately after** the change commits, restore/carry portraits inside `runReserved()` (so subrequest budget exhaustion can never drop a restore):
     - **`canonical-alias-add` / `canonical-alias-remove`:** Re-upsert all snapshotted portraits whose `artistKey` still exists in `artists.after`.
     - **`canonical-rename` (`oldKey -> newKey`):** Re-upsert `beforePortraits.get(oldKey)` under `artistKey: newKey` (preserving `portraitLocked`, `portraitKey`, `portraitKey96`, etc.). If `newKey` already had a portrait and `oldKey` did not, keep `newKey`'s portrait.
     - **`canonical-merge` (`sourceKey -> targetKey`):** Precedence rule: if `target` portrait exists and (`target.portraitLocked` OR `target.portraitStatus === 'ready'`), restore `target`'s portrait on `targetKey`; otherwise if `source` portrait exists, re-upsert `source`'s portrait onto `targetKey`.
     - **`undoCanonicalArtistChange`:** Restore snapshotted portraits onto the restored `artists.before` keys (reversing rename key mapping where applicable).
2. **`runArtistCleanup` (`supabaseStore.ts`, `fileStore.ts`, dry-run = false only):**
   - Snapshot `beforePortraits` for all source and target keys named in the cleanup batch before calling `canonical_artist_cleanup`.
   - After commit (inside `runReserved()`), carry surviving portraits for `rename` (`oldKey -> newKey`) and `merge` (`sourceKey -> targetKey`, same precedence rule: target locked/ready wins, else source moves to target). `blocklist` and `split` deletions intentionally let `ON DELETE CASCADE` drop the deleted source's portrait row.

---

## 7. Queue, cron schedule, and Worker subrequest budget

### 7.1 Queue job (`LookupJob.kind = 'resolve_portraits'`)

- Extend `LookupJob.kind` in `src/server/lineup/types.ts`: `'lineup' | 'resolve_artists' | 'resolve_portraits'`.
- Runs on existing `LOOKUP_QUEUE` (`max_concurrency: 1`, `max_batch_size: 1` in `wrangler.jsonc`), guaranteeing per-host rate limits hold inside the isolate.
- **Batch size:** `PORTRAITS_PER_RUN = 5` artists per queue invocation (~7.5s worst-case MusicBrainz wall time at 1500ms spacing).
- **Worst-case subrequest accounting (`src/server/lineup/budget.ts`):**
  - Default fallback limit is `50` with `RESERVE = 4` (ordinary ceiling **`46`**); production `wrangler.jsonc` sets `SUBREQUEST_LIMIT = 200` (ordinary ceiling **`196`**).
  - One `resolve_portraits` step (`N = 5` artists, Option B — single-artist Spotify `GET /v1/artists/{id}`, no Wikidata or Wikimedia calls):
    - `getJob` + `updateJob('running')`: `2`
    - `listArtistsNeedingPortraits(5)`: `2`
    - Stage A MusicBrainz (5 artists × up to 3 calls: cache read + MB fetch + cache write): `15` (5 external + 10 cache)
    - Stage B Spotify (cold token `1` + pre-loop quota read `2` + 5 single-artist `GET /v1/artists/{id}` calls + single post-loop quota write `1`): `9` (6 external + 3 DB)
    - Binary image downloads (`fetchBinary` for up to 5 artists): `5` (5 external; R2 `put` and `env.IMAGES` binding transforms do not consume external HTTP `countingFetch` subrequests)
    - Batch upsert `upsertArtistPortraits`: `1`
    - Check remaining `listArtistsNeedingPortraits(1)`: `1`
    - Final `updateJob` (inside `runReserved`) + `trace.finish`: `2`
    - **Total worst case: `37` subrequests** (`16` external HTTP + `21` DB/cache) — safely under the `46` fallback ceiling and `159` calls below the `196` production ceiling (`SUBREQUEST_LIMIT: 200`).
- **Self-requeueing & pausing:**
  - When `remaining.length > 0` and at least one artist progressed without hitting a global pause, `runJob` leaves `job.status = 'queued'`, `job.nextAttemptAt = undefined`; `worker/index.ts` sends `{ jobId }` back to `LOOKUP_QUEUE` (same pattern as `resolve_artists`).
  - On `MusicBrainzUnavailableError`: already-processed artists in the batch are persisted first, then throws `QuotaExhaustedError(musicBrainzRetryAt(...), ..., 'job')` (exponential backoff 5 min -> 6 hr, honoring `Retry-After`).
  - On Spotify unconfigured, daily budget exhaustion, or 429 breaker: `no_spotify_rel` artists already resolved in Stage A are persisted as `'missing'`, while artists with Spotify IDs are left untouched (never marked `'missing'`) and the job parks in `waiting_quota` until `retryAt`.
  - Failed single-artist downloads/errors set `portrait_status = 'failed'`, `portrait_error`, and exponential `retry_after` (`1h`, `6h`, `24h`, `72h`, capped at `7d`) so one broken upstream image never blocks the queue.

### 7.2 Triggers and cron schedule (`worker/index.ts`, `src/server/lineup/pipeline.ts`)

- **Hourly cron sweep (minute `:50`):**
  - Existing cron slots in `worker/index.ts` are `:00` (requeue MB 503), `:02/:17/:32/:47` (research backfill), `:10` (member backfill), `:20` (canon backfill), `:30` (provisional recheck), `:40` (auto-link).
  - At `now.getUTCMinutes() === 50`, check for an existing active (`queued`/`running`/`waiting_quota`) `resolve_portraits` job; if none exists and `(await deps.store.listArtistsNeedingPortraits(1, now)).length > 0`, enqueue one `resolve_portraits` job and send it to `LOOKUP_QUEUE`.
- **Post-MBID trigger:**
  - At the end of `runResolveArtists()` (`src/server/lineup/pipeline.ts`), if `>= 1` artist received a newly resolved `mbid`, enqueue a deduped `resolve_portraits` job so newly confirmed artists acquire portraits promptly without waiting for minute `:50`.
- **Owner manual backfill:**
  - Clicking **Backfill missing portraits** in `Global archive > Artists` calls `POST /api/manage/canonical/portraits/backfill`, which enqueues (or kicks an existing queued) `resolve_portraits` job.

---

## 8. Identity resolution, monogram fallback, and UI surface matrix

### 8.1 Member read API (`src/server/portraits/memberRoutes.ts`, mounted in `src/server/app.ts`)

Member reads use `GET` exclusively so `src/services/lineupApi.ts` automatically applies in-memory caching + request deduplication AND `src/demo/sampleApi.ts` isolates sample mode cleanly without triggering write guards:

- `GET /api/portraits` (authenticated member or owner):
  - Returns `{ portraits: Record<string, ArtistPortraitView>, alterEgoOf: Record<string, string>, aliases: Record<string, string> }` scoped to the signed-in member's own seen artist keys (plus their `artist_aliases` targets and 1-hop `alter_ego_of` parents).
- `GET /api/portraits?editionId=<id>`:
  - Returns the same payload shape for all performers on canonical edition `<id>` (handles 200+ act festival lineups in one short cacheable GET).
- `GET /api/portraits?keys=k1,k2,...` (up to 50 comma-separated keys):
  - Direct lookup for ad-hoc artist lists (e.g., review queue or newly added seen acts).
- `ArtistPortraitView` (public-safe subset sent to members):
  ```ts
  export interface ArtistPortraitView {
    artistKey: string;
    status: 'ready' | 'suppressed';
    url256?: string;      // e.g. '/portraits/artists/<hash>-256.webp' or '/portraits/artists/<hash>.jpg'
    url96?: string;       // e.g. '/portraits/artists/<hash>-96.webp' (falls back to url256 when absent)
    source?: 'spotify' | 'manual';
  }
  ```
- **Sample mode (`src/demo/sampleApi.ts`):** Answers `'/api/portraits'` with `{ portraits: {}, alterEgoOf: {}, aliases: {} }` (zero network calls, zero R2 fetches).

### 8.2 Identity resolution (`resolveArtistPortraits` in `src/services/portraits.ts`)

Pure deterministic helper used by `ArtistAvatar`:

```ts
export interface PortraitCandidateInput {
  key?: string;
  name: string;
  /** Constituent acts for a B2B/B3B slot (from slotId/b2b grouping). */
  constituents?: Array<{ key?: string; name: string }>;
}

export interface ResolvedAvatarItem {
  key: string;
  name: string;
  url?: string;          // url96 when size <= 64 && url96 exists, else url256
  initials: string;
  hue: number;
}

export interface ResolvedArtistPortraits {
  mode: 'single' | 'b2b' | 'stack';
  items: ResolvedAvatarItem[]; // max 3 visible items when compact (<= 32px)
  overflow: number;            // > 0 when > 3 constituents in compact mode -> renders "+N" pill
}
```

Resolution order for each artist / billing entry:

1. **Multi-artist slot (`constituents.length >= 2`, OR `readActName(name).parts.length >= 2` when no direct `ready` solo/group portrait exists):**
   - Resolve each constituent independently through the single-artist steps below (deduped by key, preserving billing order).
   - If `2` constituents -> `mode: 'b2b'` (2 overlapping circular avatars: `-6px` overlap for size `<= 32px`, `-8px` for size `> 32px`, each carrying a `2px` cutout ring `ring-2 ring-surface-1`).
   - If `3+` constituents -> `mode: 'stack'`: in compact rows (`size <= 32px`), cap at **3** visible overlapping circles plus a compact `+N` overflow pill (`bg-neutral-soft text-text-muted font-mono text-[10px]`).
2. **Single artist resolution (`key = normalizeName(name)`):**
   - Look up `own = portraits[key]`.
   - If `own?.status === 'suppressed'` -> **stop** (render monogram; never inherit an alter-ego parent over an explicit owner suppression).
   - If `own?.status === 'ready'` -> return its image (`size <= 64 ? (own.url96 ?? own.url256) : own.url256`).
   - **Solo alias fallback:** If `aliases[key]` maps to a target canonical key `aliasKey` whose `readActName(aliases[key]).parts.length === 1`:
     - Check `portraits[aliasKey]` (if `ready`, return it; if `suppressed`, stop).
   - **Collaboration alias fallback:** If `aliases[key]` resolves to a multi-artist name (`readActName(...).parts.length >= 2`), resolve its constituents via Rule 1.
   - **Alter-ego fallback:** Look up `parentKey = alterEgoOf[aliasKey ?? key]` (1-hop, ignoring self-cycles). If `portraits[parentKey]?.status === 'ready'`, inherit parent's portrait.
   - **Provisional / unverified / missing fallback:** Return `{ url: undefined, initials, hue }` -> renders deterministic monogram.

### 8.3 Deterministic monogram fallback & design-system tokens (`src/components/ui/ArtistAvatar.tsx`)

- Extracted from the existing `hue` and `initials` helpers in `src/components/ArtistsView.tsx`:
  - `hue(key)`: `[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)`
  - `initials(name)`: strips leading `The `, splits on `[\s&+]+`, takes first letter/digit of up to 2 tokens, uppercased, fallback `'?'`.
- Styling uses semantic `--la-*` tokens (`src/styles/tokens.css`, `docs/design-system/design-system.json`):
  - Circular frame: `rounded-full shrink-0 overflow-hidden bg-surface-3 border border-line`
  - Image crop: `h-full w-full object-cover object-[50%_20%]` with `loading="lazy"` and `decoding="async"`; `onError` falls back silently to the monogram circle (never shows a broken image icon).
  - Monogram fill: deterministic `hsl(${hue} 45% 32%)` with `text-white/95` (maintains >= 4.5:1 AA contrast across all 10 light/dark themes in `tests/themeContrast.test.ts`).
  - Stacked B2B/B3B cutout ring: `ring-2 ring-surface-1` (cleanly separates overlapping portraits on both light and dark surfaces).
  - Overflow `+N` pill: `rounded-full bg-neutral-soft px-1.5 font-mono text-[10px] font-medium text-text-muted ring-2 ring-surface-1`.
- Sizes: `xs` (`24px`), `sm` (`28px`), `md` (`40px`), `lg` (`48px`), `xl` (`96px`), `preview` (`128px` / `256px` in admin curation).

### 8.4 UI surface matrix

| Surface / File | Portrait behavior (Slices 59.5–59.6) | Size / Variant | Notes |
| --- | --- | --- | --- |
| `src/components/ArtistsView.tsx` | **Render** via `<ArtistAvatar>` in `ArtistRow` (compact) and `ArtistCard` (detailed) | `28px` (`96` variant) / `40px` (`96` variant) | Replaces inline `Avatar` component |
| `src/components/CanonicalArtistEntry.tsx` | **Render + Curate** in dedicated Portrait section | `128px`–`256px` (`256` variant) | Provenance, Refetch, Link Spotify URL, Upload, Suppress |
| `src/components/CanonicalArchive.tsx` | **Render + Filter + Backfill** in `ArchiveArtists` | `28px` (`96` variant) | Status filter strip, health counts, Backfill Missing button |
| `src/components/DataHealth.tsx` | **Owner health summary** alongside `SeriesHealth` (`isOwner` only) | Text counts + deep link | Links to `Global archive > Artists` filtered by `failed` / `missing` |
| `src/components/EventDetail.tsx` | **Render** on Seen acts (`Artist` & `Supporting`) rows/chips | `24px`–`28px` (`96` variant) | Supports B2B/B3B stacked avatars via `slotId` / `b2b` |
| `src/components/LineupTable.tsx` | **Render** on lineup rows (`groupReviewSlots`) | `24px` (`96` variant) | Supports B2B/B3B stacked avatars (capped at 3 + `+N`) |
| `src/components/StatsView.tsx` | **Render** in Top Artists ranking & Year in Review "Most seen" | `28px` (`96` variant) | Uses member-scoped `/api/portraits` cache |
| `src/components/LatelyCard.tsx` | **No inline avatars** inside prose sentences | n/a | Genre-trend prose card; keep typography uncluttered |
| `src/components/PosterHeader.tsx` | **Deferred** (Ticket Stub Portraits) | n/a | Post-Slices 59.1–59.6 visual mockup sign-off |
| `src/components/ShareCards.tsx` | **Deferred** visually; **CORS-ready** | n/a | `/portraits/*` emits `Access-Control-Allow-Origin: *` so future canvas draws never taint |
| `src/components/CaptureBar.tsx` | **Excluded** | n/a | Stage 1 capture must stay instantaneous (`REQUIREMENTS.md` Principle 2) |
| `src/components/SuggestInput.tsx` | **Excluded** | n/a | Lightweight autocomplete input; no image requests while typing |
| `/s/*` (`src/server/share/page.ts`) | **Deferred** visually; **CSP & public-path ready** | n/a | Same-origin `/portraits/*` + `PUBLIC_PREFIXES` satisfies `img-src 'self'` CSP |
| `/demo` (`src/demo/sampleApi.ts`) | **Monograms only** | `28px` / `40px` | Sample mode returns empty portrait map; zero `/api` or R2 calls |

---

## 9. Owner audit and curation controls (Slice 59.5)

All owner curation endpoints live behind `ownerOnly` (`403` for non-owner members) in `src/server/portraits/adminRoutes.ts` (mounted in `src/server/app.ts` with a `6mb` body limit on the upload route):

| Method & Route | Purpose |
| --- | --- |
| `GET /api/manage/canonical/artists` | Existing list enriched with optional `portrait` summary (`portraitStatus`, `portraitSource`, `portraitKey`, `portraitKey96`, `portraitLocked`, `portraitError`) and top-level `portraitHealth: PortraitHealthCounts` |
| `GET /api/manage/canonical/artists/:key` | Existing detail enriched with full `portrait: ArtistPortrait \| null` |
| `POST /api/manage/canonical/artists/:key/portrait/refetch` | Runs immediate single-artist MBID `url-rels` -> Spotify resolution (body `{ unlock?: boolean }`), writes R2 + DB, returns updated `ArtistPortrait` |
| `POST /api/manage/canonical/artists/:key/portrait/spotify` | Body `{ url: string }` (`https://open.spotify.com/artist/<id>` or `spotify:artist:<id>` or raw 22-char ID); validates ID, fetches Spotify artist image, stores in R2, sets `portrait_source = 'spotify'`, `portrait_locked = true` |
| `POST /api/manage/canonical/artists/:key/portrait/upload` | Accepts base64/binary image upload (`image/jpeg`, `image/png`, `image/webp`, `<= 5 MiB`); validates magic bytes & `>= 64×64`, normalizes via `env.IMAGES` (256/96 WebP, `50% 20%`), stores in R2, sets `portrait_source = 'manual'`, `portrait_locked = true` |
| `POST /api/manage/canonical/artists/:key/portrait/suppress` | Body `{ suppressed: boolean }`: when `true`, sets `portrait_status = 'suppressed'`, `portrait_locked = true`, `portrait_source = 'none'`; when `false`, unlocks and resets to re-fetchable (or immediately refetches if artist has MBID) |
| `POST /api/manage/canonical/portraits/backfill` | Enqueues (or kicks) a `resolve_portraits` job for all eligible canonical artists with `mbid IS NOT NULL` missing a portrait; returns `{ jobId, queued: boolean, eligibleCount: number }` |

**UI controls in `Global archive > Artists` (`CanonicalArchive.tsx` + `CanonicalArtistEntry.tsx`) & `DataHealth.tsx`:**

1. **`CanonicalArchive.tsx` (`ArchiveArtists`):**
   - Health summary line: `N ready · N missing · N failed · N manual · N suppressed · N no MBID`.
   - Status filter pills (`Segmented` / `FilterControls`): `All`, `Ready`, `Missing`, `Failed`, `Manual`, `Suppressed`, `No MBID`.
   - Primary action button: **Backfill missing portraits** (disabled when `unfetched === 0` or job active; shows inline status notice).
   - Artist list rows show `28px` `<ArtistAvatar>` + quiet status pill (`Manual`, `Suppressed`, `Failed`, `Missing` — `Ready` stays quiet to avoid visual noise).
2. **`CanonicalArtistEntry.tsx`:**
   - **Portrait** section with `128px` square preview (click to inspect `256px`), source/status pills, locked badge, clickable upstream `source_url`, `spotify_id`, `portrait_fetched_at`, and `portrait_error` if present.
   - Four explicit controls:
     1. **Refetch from MBID** (disabled when artist has no `mbid`)
     2. **Link Spotify URL** (inline input + Save)
     3. **Upload custom image** (file picker accepting `image/jpeg,image/png,image/webp`, client-side 5 MB check)
     4. **Suppress / Use monogram** (toggles to **Restore auto-fetch** when suppressed)
3. **`DataHealth.tsx` (owner-only block alongside `SeriesHealth`):**
   - Quiet summary card when `failed > 0 || unfetched > 0` showing counts and a direct link into `Global archive > Artists` pre-filtered to `failed` or `missing`.

---

## 10. Implementation slices (59.1–59.6)

- **Slice 59.1 (Active — pauses at sample-audit checkpoint):** MusicBrainz `artistUrlRels` (direct Spotify ID + passive `hasWikidataRel` diagnostic), `http.ts` host intervals (`accounts.spotify.com`, `api.spotify.com`, `i.scdn.co`) / `SPOTIFY_CLIENT_SECRET` redaction / `fetchBinary`, Spotify Client Credentials + single-artist `GET /v1/artists/{id}` + `quota_ledger` budget/429 breaker (`spotify.ts`), Stage A/B/C resolver (`resolve.ts`), read-only `scripts/portrait-sample-audit.ts`, and `tests/portraitResolve.test.ts`. **Hard pause for Charlie's `.tmp/portrait-sample-audit.html` sign-off.**
- **Slice 59.2:** Migration `0071_artist_portraits.sql` + RLS, `ArtistPortrait` types, `LineupStore` dual-store methods in `SupabaseLineupStore` (including `alter_ego_of` mapping fix) and `FileLineupStore`, `tests/portraitStore.test.ts`.
- **Slice 59.3:** Pure-TS image dimension parser + compact-square as-is fast path + `env.IMAGES` 256/96 WebP normalization (`resize.ts`), R2 + local disk storage (`storage.ts`), `/portraits/*` Worker + Node serving route (`routes.ts`), `wrangler.jsonc` (`PORTRAITS_BUCKET`, `IMAGES`, `run_worker_first`), `PUBLIC_PREFIXES` + `18-public-pages.md` parity, `tests/portraitRoutes.test.ts`.
- **Slice 59.4:** `resolve_portraits` queue job (`job.ts`, `pipeline.ts`, `PORTRAITS_PER_RUN = 5`), `:50` hourly cron sweep & post-MBID trigger (`worker/index.ts`), and `0037`/`0061`/`0062` snapshot-and-restore cascade protection on rename/merge/alias/cleanup (`canonicalManage.ts`, `supabaseStore.ts`, `fileStore.ts`), `tests/portraitJob.test.ts`.
- **Slice 59.5:** Owner portrait curation API (`adminRoutes.ts`, `entities/routes.ts`, `app.ts`, `lineupApi.ts`) and UI (`CanonicalArtistEntry.tsx`, `CanonicalArchive.tsx`, `DataHealth.tsx`), `tests/portraitAdminRoutes.test.ts`.
- **Slice 59.6:** Member read API (`GET /api/portraits` in `memberRoutes.ts`), pure `resolveArtistPortraits` (`src/services/portraits.ts`), shared `<ArtistAvatar>` (`src/components/ui/ArtistAvatar.tsx`), `sampleApi.ts` isolation, integration in `ArtistsView.tsx`, `EventDetail.tsx`, `LineupTable.tsx`, `StatsView.tsx`, and docs (`ARCHITECTURE.md`, `docs/design-system/design-system.json`, `docs/architecture/15-shared-ui.md`), `tests/portraitResolveUi.test.ts`.

---

## 11. Out of scope and explicit deferrals

- **Deferred fallbacks — Wikidata (`wbgetentities` `P1902`/`P18`) and Wikimedia Commons (`imageinfo` + `extmetadata` attribution/license):** Deliberately excluded from Slices 59.1–59.6 (Option B — leanest start). Revisit only if the Slice 59.1 sample-audit funnel (`no_spotify_rel` with `hasWikidataRel = true`) or live production coverage gaps show a meaningful gap that justifies the extra hops, licensing/attribution columns, and non-square image handling.
- **Ticket Stub Portraits & Print Art Treatments** (`PosterHeader.tsx` stub artwork, `ShareCards.tsx` visual portrait rendering, halftone/duotone print treatments): explicitly deferred until after Slices 59.1–59.6 and dedicated visual mockup sign-off.
- **Public `/s/*` share page portraits:** Infrastructure (`PUBLIC_PREFIXES`, same-origin `/portraits/*`, `img-src 'self'` CSP) ships in Slice 59.3, but HTML rendering on `/s/*` is deferred to a follow-up pass.
- **Provisional / unverified artists without `mbid`:** Never fetched; always render deterministic monograms.
- **Standalone group portraits for B2B/B3B/collaborations:** Never fetched or searched; rendered as overlapping constituent avatars.
- **Fuzzy name-only image search or AI-generated portraits:** Permanently out of scope (violates `REQUIREMENTS.md` Principle 1).
