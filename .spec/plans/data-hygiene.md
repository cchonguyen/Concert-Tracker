# Data hygiene: clean up and keep clean (plan 73)

Source: the live data audit of 2026-12-14 (Claude Doc "StubSets data audit"). Charlie, 2026-12-14: "do as much
cleanup as you can then and then implement features to help keep good data hygiene moving forward".

## Guards (stop new mess)
- 73.1 One venue per place. Before a shared venue is created, look up venues with the same name and reuse one
  whose place agrees after "City, ST" is split and the country is read as one form. New venues store the split
  city and one country form. Ids of existing venues never change.
- 73.2 Venue merge. Owner-only, previewed, each edition move written through writeEdition (logged, undoable). Moves
  the source's names to the kept venue, fills its empty place fields, removes the emptied source row.
- 73.3 Duplicate venues in Data health, with one-tap Merge (keeps the row with the fullest place).
- 73.4 Cancelled editions. Migration 0084 adds a `cancelled` flag beside status (status and its checks stay as they
  are); owner marks one through writeEdition (logged, undoable); cancelled editions keep a "Cancelled" label and are
  never suggested or auto-linked. Needs owner (migration).
- 73.5 One country form on save: writeEdition stores "United States" / "Canada" / "United Kingdom" for their codes
  and splits "City, ST".
- 73.6 Hourly linker matches venue spellings loosely (drops "The", "Amphitheatre", "Nightclub", "Event Centre"...),
  so logs typed with another spelling link.
- 73.7 Data health: editions stored twice. Owner-only list of editions on the same day at the same venue (close
  spellings count), with "Keep this one" merging the rest through the edition merge. Past Planned logs are already
  asked about by the attendance "confirm" state, so no new check for them.
- 73.8 Merge the 17 duplicate edition pairs, 3 artist pairs, the Eras Tour and Forester series; rename Tomorrowland
  Winter 2022; fill the 8 missing places; merge the 25 venue groups (after 73.2); mark Tomorrowland Winter 2020 and
  2021 cancelled (after 73.4). Run in the owner's signed-in session.

I'll decide: which duplicate row is kept (the one with more acts, then a series, then verified sources); country
display names over codes; the noise words for loose venue matching.
