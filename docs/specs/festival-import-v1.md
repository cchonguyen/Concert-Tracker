# Festival import v1: the tour CSV upload, for a festival series

Charlie, 2026-11-29: "Allow me to also upload a festival series as well using the same mechanism as tour series."
This reuses the tour import (`docs/specs/tour-ingestion-v1.md`, Feature 1): the same file, dry run, chunked commit and upload screen. Only the meaning of a row changes.

## What a row means

| | Tour upload | Festival upload |
| --- | --- | --- |
| Series | A tour series (`kind: tour`) | A festival series (`kind: festival`) |
| One row | One night of the tour | One edition of the festival (a year, or one weekend of a year) |
| `tour_name` | The tour's name | The festival's name. The header may say `festival_name` instead |
| `headliner` | The night's headliner | The edition's headliners (explicit billing, the column is the marker word) |
| `lineup` | Other acts that night | Other acts on the edition, no billing |
| `stop_type` | Required | Optional, and ignored |
| `leg_name` | Leg, never copied into a name | `Weekend 1`, `Weekend 2` sets the edition's weekend. Anything else is ignored |
| `date`, `end_date` | The night, or a festival range | The edition's first and last day. Dates are never inferred |
| `event_name` | Festival or branded event | The edition's name. Blank gives "<festival> <year>" |

## Dry run outcomes (festival mode)

- `enrich_existing_edition`: an edition of this series covers the row's date (`editionCoversDate`), or `matchEdition` finds the same occurrence. Blank fields fill and acts are added. Owner values are never overwritten.
- `create_edition_and_link`: nothing matches, so a new edition of the series is made.
- `collapse_festival_duplicate`: a second row for the same edition (another weekend or another day). Its acts merge and its weekend is added to `weekends`.
- `invalid_row`: missing date, bad date, name mismatch, or no headliner.
- An edition that belongs to another series gets the same "Move" or "Link only" choice as a tour (D4).

The name checks, new artists and venues, and warnings (missing city, unknown country, two venue records) are the same as the tour upload.

## Commit

- The series is saved with `kind: festival`.
- Editions go through `upsertOccurrence` and `writeEdition`, actor `owner:<id>`, reason "Festival import <batch id>". New editions are saved `verified`, and a matched provisional edition is promoted, as with tours (ADR-010).
- Acts carry the curation source. Headliners get headliner billing, lineup acts get none.
- No tour links, placeholders or tour artists are written. The same subrequest budget and chunked rounds apply.
- No migration is needed. If one turns out to be, its pull request waits until Charlie says it is applied.

## Upload screen

- Global Archive shows "Import a festival" on a festival series, beside "Import a tour" on a tour series. Both open `TourImport.tsx`.
- The screen has a Tour or Festival choice, picked from the series. Primary artists are hidden for a festival.
- "Copy AI prompt + CSV template" copies a festival prompt: one row per edition or weekend, headliners and lineup from the official lineup only, never guessed.
