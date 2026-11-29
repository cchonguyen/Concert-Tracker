# Verified by default (spec)

Status: approved by Charlie 2026-11-28 in the project thread "Make verification match Charlie's rule" ("yes change agents.md and rerun checks"). Built in Slice 55.1 (issue #1286).

## The rule (Charlie, 2026-11-28)

> The only time something should be provisional is when a user adds something without a source. Otherwise things that are intelligently inferred such as city and state and country from a known venue, or a lineup/tour import, or something that I've ingested and imported or approved en masse, should be verified.

Goal: Charlie spends as little time verifying as possible. His review of an upload or import is the verification.

## What counts as verified

| Where it comes from | Status |
|---|---|
| A member's own entry with no source (`member:entry`, one member's tick) | Provisional / Candidate (unchanged) |
| The owner, under any owner actor (`owner`, `owner:<id>`: tour import, Global Editions, bulk approve) | Verified writer |
| Ticket email import, confirmed lookup, canonical ingest | Verified writer (unchanged) |
| Venue fill: the venue's one known place | Verified location (unchanged) |
| Venue fill: the place most of a venue's editions use, when it clearly leads (`venue-most-used-place`) | Verified location (new). Written into the edition's own empty fields by `system:venue-infer`, logged and undoable. It no longer makes a separate "Inferred" value. |
| Two different members agreeing | Verified (unchanged) |
| Reader inferences from a fetched page, inferred billing roles | Still "Inferred" (unchanged). They are not covered by this rule. |

Unchanged limits: a date is never inferred, a typed or verified value is never overwritten, nothing verified is demoted, and every write goes through `writeEdition`.

## Tour imports

Tour imports were moved to verified in the tour ingestion thread (PR #1284). This spec only adds that an `owner:<id>` writer counts toward edition auto-verify, so tour nights imported before that change can be re-checked.

## Re-check of existing provisional editions

A cron pass (`recheckProvisionalEditions` in `src/server/canon/autoVerifyRun.ts`) walks provisional editions with a stored cursor, a few per run inside the subrequest budget, and runs `autoVerifyEdition` on each (actor `system:auto-verify`, undoable). An edition becomes verified only when name, act, location, venue and date all come from verified writers. Editions entered by members with no source stay provisional.

No migration: edition status is already a stored value.
