# Plan: special set types (approved 2026-12-15)

Spec: [docs/specs/special-set-types.md](../../docs/specs/special-set-types.md).

## Decisions (Charlie, 2026-12-15)
1. Blank means a normal set; only special sets are flagged. ("only flag when there's a special type of set")
2. The type list is the 16 types from the data review. ("ok")
3. "Only use the lineup's words. Inferring is too arbitrary." No set-time inference.
4. "Flag should appear for every member on a canonical edition as with other canonical edits."
5. "DJ set and Live set should stay."

## Decided by Claude (flag it if you care)
- A member's pick on an already-set act stays on their own seen act instead of creating a review item (a new review kind would need a migration).
- Unknown parenthetical notes are left out of `set` but stay in the quote.

## Slices
75.1 type list in code; 75.2 lineup reader stores only set types; 75.3 shared set write; 75.4 event detail row and editor; 75.5 Special set badge and artist page count; 75.6 Data health list of notes that aren't set types; 75.7 run that cleanup.
