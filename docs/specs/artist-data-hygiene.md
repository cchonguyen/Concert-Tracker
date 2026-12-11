# Keep artist data clean (spec)

Asked for by Charlie on 2026-12-07, after the artist-ID research and cleanup in the "Add artist art" thread. Scope approved by Charlie the same day ("Yes, agreed with all").

## Why

The 2026-12-07 cleanup fixed 25 duplicate artists, 7 back-to-back sets stored as one name, 6 group names cut in half, and one duplicate festival edition. Each kind of bad data came in through a known path:

| Bad data | Example | Cause in code |
| --- | --- | --- |
| Group name cut in half | "Niiko x Swae" became Niiko + Swae | `readActName` (`src/server/lineup/actName.ts`) splits on " x " like "b2b", although the file itself says " x " is also how act names are written |
| Copy with a special letter | Łaszewo and Laszewo | `normalizeName` strips combining accents but not letters that are not decomposed: ł, ø, æ, œ, ß, đ, þ, ı |
| Capitalised copy | second "Martin Garrix" holding 65 tour rows | an older row was stored with a non-standard key; the tour importer's `artistKeyOf` takes the first name match, so it kept using it. Nothing in the database refuses such a key |
| Misspelled copy | Don Tolliver, CHRIS STASSY, Akrilla | outside the tour importer, a new name joins an artist only on an exact or alias match; near misses quietly become new artists |
| Same artist found later | 16 artists whose MusicBrainz ID belonged to another artist | `pipeline.ts` catches `ArtistIdTakenError` and drops the ID without telling anyone |
| Duplicate edition | "Coachella" next to "Coachella 2027 Weekend 1" | the importer looks for an existing edition only inside the target series |

## What changes

1. **" x " stays part of the name.** `readActName` splits on " x " only when both halves also appear as their own acts in the same lineup. Otherwise the whole string is one act. "b2b", "b3b", "back to back" and "vs" still split.
2. **Letter folding.** `normalizeName` maps ł→l, ø→o, æ→ae, œ→oe, ß→ss, đ→d, þ→th, ı→i (and capitals) before its other steps. Existing keys with these letters (8 today: łaszewo, shlømo, øtta, dømina, røz, løren, nøll, æon mode) are re-keyed, with the old key kept as an alias.
3. **Database key guard.** A trigger on `canonical_artists` refuses a key that is not lowercase, trimmed, single-spaced, free of punctuation and free of the letters in item 2. `performances.artist_key` gets a foreign key to `canonical_artists(key)` with `on update cascade`, so a lineup row can never point at a missing artist. The same migration removes the 3 duplicate lineup rows left by the cleanup (approved by Charlie 2026-12-07).
4. **Ambiguous names stop the import.** When a typed name matches two or more artists (by normalized name or key), `artistKeyOf` reports it as ambiguous and the dry run puts it on the "Check these names" list. It never picks the first.
5. **"Same artist?" list in Manage** (Artists). It shows:
   - pairs whose MusicBrainz ID collided (recorded by the pipeline in place of silently dropping the ID);
   - near-miss names (trigram similarity of 0.85 or more) among artists;
   - " x " names whose two halves both exist as artists.
   Each row offers **Merge** (keeps the losing spelling as an alias, through `canonical_artist_cleanup`), **Split** (for " x " names) or **Different** (remembered, so the pair never comes back).
6. **Same-date edition check.** Before the tour or festival importer creates an edition, the dry run looks for an existing edition in any series with the same start date and the same venue or city. If one exists, the row goes on a "Same event?" check list; the owner picks "Same" (rows join that edition) or "New".

## Rules kept

- All shared writes stay logged and undoable (`writeEdition`, `canonical_artist_cleanup`).
- Nothing is merged without the owner's tap, except the key re-keying in item 2, which only changes the stored key form.
- **Different IDs never merge (Charlie, 2026-12-10).** Two artists that each hold a different, non-empty MusicBrainz ID (`canonical_artists.mbid`, or the picture record's when the catalog has none) or a different Spotify ID (`canonical_artist_portraits.spotify_id`) are different artists. The finder never lists them, and every merge path refuses them on the server: Manage artist merge (`draftMerge`), the "Same artist?" Merge, the artist cleanup upload (`merge_duplicate`, `remap_set`, and a `rename` onto a key another artist holds, held back as failed rows while the rest run) and a tour import "same as" answer that would save one stored artist's name as another's alias. Same ID, or one side empty, still merges. Code: `differentIdsReason`, `assertMayMerge`, `runGuardedArtistCleanup` in `src/server/entities/sameArtist.ts`.
- No hardcoded artist lists in code. The 8 re-keyed artists and 3 rows live only in the one-off migration.

## Out of scope

- Non-artist detection (song titles, promoter names). These stay a manual cleanup item.
- Changing how b2b sets with " x " that have no solo sets are shown. They are saved as one act until the owner splits them from the "Same artist?" list (Charlie agreed 2026-12-07).
