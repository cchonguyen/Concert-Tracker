-- Allow 7-day TTL for MusicBrainz responses (1 req/s rate limit, slow-changing
-- artist metadata), while preserving the 24-hour cap for all other cached sources.
alter table source_response_cache drop constraint if exists source_response_cache_ttl;
alter table source_response_cache
  add constraint source_response_cache_ttl check (
    (source_type = 'musicbrainz' and expires_at <= fetched_at + interval '7 days')
    or (source_type <> 'musicbrainz' and expires_at <= fetched_at + interval '24 hours')
  );
