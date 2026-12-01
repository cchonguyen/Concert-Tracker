-- Backfill: promote all candidate acts on already-verified editions to verified,
-- recording an undoable edition_changes audit row per affected edition.
WITH updated AS (
  UPDATE public.performances p
  SET verification = 'verified'
  FROM public.event_editions e
  WHERE p.edition_id = e.id
    AND e.status IN ('verified', 'confirmed')
    AND p.verification = 'candidate'
  RETURNING p.edition_id, p.artist_key
),
per_edition AS (
  SELECT
    edition_id,
    jsonb_agg(artist_key ORDER BY artist_key) AS artist_keys
  FROM updated
  GROUP BY edition_id
),
touched_editions AS (
  UPDATE public.event_editions e
  SET updated_at = now()
  FROM per_edition pe
  WHERE e.id = pe.edition_id
  RETURNING e.id
)
INSERT INTO public.edition_changes (edition_id, actor, reason, before, after)
SELECT
  pe.edition_id,
  'owner',
  'backfill: verify candidate acts on verified editions',
  jsonb_build_object('verifiedActs', pe.artist_keys),
  jsonb_build_object('verifiedActs', pe.artist_keys)
FROM per_edition pe;
