# Plan: manage-consolidation

Source spec: docs/specs/manage-consolidation.md. Asked for by Charlie on 2026-12-09; he agreed to every recommendation and asked for the build the same day.
Merging this plan records Charlie's approval of slices 67.1 to 67.11.

Rules for the build:
- One slice at a time, each verified and merged before the next starts.
- Each slice gets its own GitHub issue.
- 67.10 adds migration 0079: its PR is held until Charlie says he applied 0079.
- Old Manage links keep working after every slice.

- slice: 67.1
- slice: 67.2
- slice: 67.3
- slice: 67.4
- slice: 67.5
- slice: 67.6
- slice: 67.7
- slice: 67.8
- slice: 67.9
- slice: 67.10
- slice: 67.11

Slices:
- 67.1 [CORE / DATA] List kit: pure sort, page, letter-group and letter-jump helpers (`src/services/manageList.ts`, tests) and the toolbar, list and panel components (`src/components/manage/`).
- 67.2 [CORE / DATA] Server pages and sort for catalog artists, series and editions; client wrappers; store-call budget test.
- 67.3 [UI / VISUAL] New Manage frame: one tab row with chips; old URLs mapped in `manageNav.ts`; ARCHITECTURE.md.
- 67.4 [CORE / DATA] Needs you tab: one summary request for counts, badge, inbox, Data health, waiting lookups and "Same artist?" in one place; inbox no longer above every archive tab.
- 67.5 [UI / VISUAL] Activity tab: History, Changes, Reader, Finders; panels removed from under every page.
- 67.6 [UI / VISUAL] Artists tab on the kit (All paged from the server, Mine, Group projects, Needs a photo, Look-alikes).
- 67.7 [UI / VISUAL] Festivals & series tab on the kit (Series, Brands, Editions, Organizers, Mine); Import festivals and Create series in the toolbar.
- 67.8 [UI / VISUAL] Venues & places, People & labels and Genres on the kit.
- 67.9 [UI / VISUAL] RecordLink: every name inside a record is a real link.
- 67.10 [CORE / DATA] Member group projects as Provisional proposals: migration 0079 (review queue kind group_project), propose and approve routes, Provisional rows in the list, Approve and Dismiss under Needs you. Held until 0079 is applied.
- 67.11 [UI / VISUAL] Polish: poster headings, post-it empty states, shared Button everywhere in Manage, design-system docs.
