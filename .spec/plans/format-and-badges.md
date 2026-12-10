# Plan: format-and-badges

Source spec: docs/specs/format-and-badges.md. Scope approved by Charlie on 2026-12-10 (project thread "Make Format and Labels automatic": agreed direction, answers on home base, solo, chips, list breadth, members; picked "Shared on the edition"; said yes to the Muse pass and the visibility rules).
Merging this plan records Charlie's approval of slices 70.1 to 70.10.

AGENTS.md change: the line "Format is the person's own words" is replaced by a pointer to the spec. Charlie approved it on the card "Approve the AGENTS.md rule change in PR 1524?" (2026-12-10 18:19Z, "Approve AGENTS.md change").

Rules for the build:
- One slice at a time, each verified and merged before the next starts.
- Each slice gets its own GitHub issue.
- 70.2 adds migration 0081: its PR is held until Charlie says he applied 0081.
- 70.6 waits for the Muse export at /mnt/project-files/format-labels/muse-format-quotes.json (or ships the old-value mapping alone if it never arrives).

- slice: 70.1
- slice: 70.2
- slice: 70.3
- slice: 70.4
- slice: 70.5
- slice: 70.6
- slice: 70.7
- slice: 70.8
- slice: 70.9
- slice: 70.10

Slices:
- 70.1 [CORE / DATA] Format list and guess rules in code: `src/shared/formats.ts` (keys, words, implied Setting, house rules) and `src/server/events/formatGuess.ts` (festival scale, name words, venue label map; reason and inputs), tests.
- 70.2 [CORE / DATA] Migration 0081: `event_editions.format text`, `format_reason jsonb`, `house_rules text[]`; `writeEdition` FIELDS, store read/write, undo; review_queue kind `format_suggestion`. Held until applied.
- 70.3 [UI / VISUAL] Event detail: Format picker (one choice, searchable), house rules chips, Setting line, reason on hover; owner wins, member fills empty or proposes.
- 70.4 [CORE / DATA] Table and Map Format/Setting filters read the edition; share pages show Format and Setting only; personal `format` hidden.
- 70.5 [CORE / DATA] Bulk: "Set Format" on a filtered Table list; Manage Tools "Fill Formats" runs the code rules over empty editions (paced for Workers Free, budget test).
- 70.6 [CORE / DATA] Import Muse quotes as Needs you suggestions (Accept, Accept all, Dismiss); one-time dry-run mapping of the 15 old personal values (type words to Format, Free/No phones to house rules, setting words dropped).
- 70.7 [CORE / DATA] Badges engine `src/services/badges.ts`: every rule in the spec table, pure, went events only, tests.
- 70.8 [UI / VISUAL] Badge row on event detail; Badges filter in Table and Map.
- 70.9 [UI / VISUAL] Stats: discovery rate per year, Format mix by year, loyalty, weather.
- 70.10 [CORE / DATA] Retire `logged_events.format` writes (list import and Sheets map to edition Format or house rules); docs and design-system updates.
