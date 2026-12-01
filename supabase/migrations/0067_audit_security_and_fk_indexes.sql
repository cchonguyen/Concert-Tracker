-- Revoke authenticated/anon/PUBLIC EXECUTE on SECURITY DEFINER RPCs (Worker uses service_role only)
REVOKE EXECUTE ON FUNCTION public.owner_user_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.owner_user_id() TO service_role;

REVOKE EXECUTE ON FUNCTION public.canonical_apply_artist_change(text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.canonical_apply_artist_change(text, jsonb, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.canonical_artist_fingerprint(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.canonical_artist_fingerprint(jsonb, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.canonical_undo_artist_change(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.canonical_undo_artist_change(uuid, uuid) TO service_role;

-- Covering indexes for the 6 unindexed foreign keys reported by Supabase performance advisor
CREATE INDEX IF NOT EXISTS idx_artist_orbits_parent_genre_key ON public.artist_orbits (parent_genre_key);
CREATE INDEX IF NOT EXISTS idx_canonical_artists_alter_ego_of ON public.canonical_artists (alter_ego_of);
CREATE INDEX IF NOT EXISTS idx_series_artists_artist_key ON public.series_artists (artist_key);
CREATE INDEX IF NOT EXISTS idx_tour_edition_links_edition_id ON public.tour_edition_links (edition_id);
CREATE INDEX IF NOT EXISTS idx_tour_edition_links_import_batch_id ON public.tour_edition_links (import_batch_id);
CREATE INDEX IF NOT EXISTS idx_tour_import_batches_series_slug ON public.tour_import_batches (series_slug);
