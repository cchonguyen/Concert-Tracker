# Surprise guests on an act's set

Status: spec, waiting for Charlie's OK (2026-12-15). Thread "Add surprise guests to sets".

## Why

A surprise guest is someone who came out unannounced during another act's set: a vocalist for one song, a cameo. Today the only way to record one is to add them as a seen act, which counts them as "seen" and lists them beside the acts who actually played. Charlie wants the guest recorded as a **modifier on the host act**, shared with everyone, without inflating the act list or times seen.

Billed "special guests" ("X with special guest Y") are a different thing and stay as they are: a billing marker that files Y under Supporting (`src/server/lineup/billing.ts`).

## Charlie's decisions (2026-12-14, 10:51 and 10:55 PM PT)

1. A guest is an unannounced appearance during an act's set.
2. Guests go on the **shared lineup**, not only on personal events.
3. A guest appearance **does not count as seeing the artist** (times seen, Most seen, stats).
4. setlist.fm showing the cameo is welcome; members adding guests by hand and rolling them up to the shared edition is also fine.
5. A guest is a **modifier on the act**, so the act list stays the same length, and one act can have **several guests**.
6. Guest names are **real artists**: same autocomplete, same artist keys, and they show in the Artists list. Example (10:56 PM): Porter Robinson during Madeon's set autocompletes to the existing Porter Robinson and the appearance shows on his artist profile.

## What it looks like

- **Event detail.** Under an act you saw, a "+ Guest" action opens the artist autocomplete (`SuggestInput`, the same list as adding an act). Guests show under the host act as "with Diplo, Snoop Dogg", each a link to the artist. Remove with the usual x. Several guests per act.
- **Suggestions.** When the matched setlist.fm setlist lists a guest on one of the host's songs, the event offers "Diplo came out during Major Lazer's set?" as one tap. Nothing is added until tapped.
- **Artists view.** An artist who only appeared as a guest is listed, with "Guest appearance 1×" in place of a times-seen count. An artist seen and also a guest shows both ("Seen 3× · Guest 1×"). Guest appearances never add to times seen, Most seen, Stats, badges or Spotlight.
- **Ticket stub and CSV.** The stub shows "with X" after the host act when there is room. CSV gets a "Guests" column: `Host: Guest; Guest` per act, joined with " | ".
- **Global Editions / lineup review.** Each act row shows its guests with their verification state; the owner can add, remove and verify them. All through `writeEdition`, logged and undoable.

## Data

### Personal (no migration)
`SeenAct.guests?: { key: string; name: string; from: 'you' | 'lineup'; artistId?: string }[]` in the `logged_events.seen` JSON. Client writes go through `toSeenInput` (`src/server/events/seen.ts`). A guest key is never also a seen act key by this path: adding a guest never ticks them as seen.

### Shared (migration 0085)
- `performances.guests jsonb not null default '[]'`, each item `{ artistKey, name, verification: 'candidate' | 'verified', sources: CandidateSource[] }`.
- Kept on the performance row so an edition read stays one query (Workers Free subrequest budget).
- Every guest key exists in `canonical_artists` (created like any new act), so guests share keys and autocomplete.
- The 0037 artist functions (`canonical_json_perf`, `canonical_artist_write`) learn the column, and a rename or merge rewrites guest keys too, so no guest points at a merged-away artist.
- `EditionPerformance.guests` in `src/server/lineup/types.ts`; the store reads and writes it; edition change snapshots include it, so undo restores guests.
- Safe once on live data: add column with default, replace functions. Code that reads the column ships in a later PR, per `CLAUDE.md`.

### Sources and verification (same rules as acts)
| Who adds it | Shared state |
| --- | --- |
| A member, by hand on a linked event | `candidate`, source "your entry", guest name as the quoted span; no user or event id |
| Two different members, same host and guest | `verified` (counted in memory, like `memberTick.ts`) |
| The owner | `verified` (owner writer, verify-by-default) |
| setlist.fm setlist for this event | `verified` (API record); source keeps only the setlist URL and the guest's name, never song titles (setlist.fm terms, `docs/architecture/08-sources.md`) |

Linked events show the edition's guests under the act unless the person removed them on their own event. One member's entry never verifies. A verified guest is never demoted.

### setlist.fm
The adapter already fetches setlists for the event's date and venue. The API's `sets.set[].song[].with` names a guest per song. Read it from the response already in hand: no extra requests. Only guests on setlists that `belongsToEvent` accepted are used. A guest whose name is also the host act is ignored.

## Do NOT build
- No guest guessed from fame, collaborations, features on records or other shows. No AI reading for guests.
- No placeholder guests ("Special guest", "Secret guest", "TBA") saved as artists.
- No change to billed special guests or billing roles.
- A guest is never merged into the host act, never treated as a B2B partner, never counted as seen.
- No setlist.fm song data in shared tables.

## Slices
Numbered 76.1 to 76.9. Each is its own PR, built and verified before the next.

1. **76.1 Personal guests data** [CORE / DATA] `SeenAct.guests`, `toSeenInput`, cleaning (trimmed, one per artist, never the host, no placeholders, at most 12). Tests.
2. **76.2 Guests link to artist records** [CORE / DATA] each guest gets `artistId` from the same artist records as acts (an existing artist is found by name or alias, a new name makes a record), and artist rename or merge rewrites guests too. Tests.
3. **76.3 Guests on event detail** [UI / VISUAL] "+ Guest" under an act, guest list with remove, artist links.
4. **76.4 Guests in the Artists list and artist page** [UI / VISUAL] guest-only artists listed after everyone seen, "Guest N×" on rows and cards, a "Surprise guest appearances" list on the artist page; never in times seen or stats. Tests.
5. **76.5 Migration 0085** [CORE / DATA] `performances.guests` and the 0037 function updates. Held until Charlie says yes; applies on merge.
6. **76.6 Shared guests in the store** [CORE / DATA] `EditionPerformance.guests` read and write; artist change images carry them so undo restores guests. Split on 2026-12-15 into 76.6, 76.10, 76.11 and 76.12.
7. **76.7 Roll-up from members** [CORE / DATA] `contributeBack` adds member guests to listed acts as candidates (one logged, undoable change per guest); two members verify; owner verified. Showing edition guests on linked events is 76.13.
8. **76.8 setlist.fm guests** [CORE / DATA] read `song.with`, store verified guests on the edition, offer "X came out?" on events. Tests.
9. **76.9 Guests on the ticket stub and in CSV** [CORE / DATA] stub "with X" after the host act; CSV Guests column. Tests.
10. **76.10 Guests survive lineup re-checks** [CORE / DATA] `src/server/lineup/guests.ts`; lineup confirm, owner confirm and edition merge keep guests.
11. **76.11 Guests in Global Editions** [UI / VISUAL] add, remove and verify guests on an act, through `writeEdition`.
12. **76.12 Rename and merge carry guest spots** [CORE / DATA] `guestPerformances` store lookup (jsonb containment); plans rewrite other acts' guest keys; a guest equal to its host is dropped; undo restores them.
13. **76.13 Linked events offer edition guests** [UI / VISUAL] the act's editor lists the edition's verified guests you have not added ("On the shared lineup: + Porter Robinson"); one tap adds them to your own act. Nothing is added without a tap, so a guest you removed stays removed.

Docs in the same changes: REQUIREMENTS.md (new R3.12), ARCHITECTURE.md, docs/README.md.
