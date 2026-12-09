# Manage consolidation

Asked for by Charlie on 2026-12-09. Plan and mockup: https://claude.ai/artifact/L8VWMUyQHow7M2rLtjN1Rp. Charlie agreed to every recommendation the same day and asked for the build.

## Why

Manage grew one screen at a time and no longer reads as one place:

- Two halves (My records, Global archive) with different navigation: a drop-down menu in one, a tab row in the other. Artists and Series appear in both.
- The owner inbox renders above every Global archive tab; the Reader and Finders panels render under every Manage page (`App.tsx`). All three are usually empty.
- Actions sit wherever each screen put them (Import festivals and Create series inside the series filter row; Add forms above Organizations and Labels; Collaborations and "Same artist?" above the artist list).
- Lists load everything (about 2,500 catalog artists) or stop at a fixed number (series 500, editions 200 with no next page). Nothing can be sorted.
- Names inside a record are buttons, not links: no URL, no new tab, no link from a personal record to the shared one.
- Collaborations and group projects live in each member's own alias registry, so they are not shared.

## Decisions (Charlie, 2026-12-09)

1. One list per kind. Own records and the shared catalog appear on the same tab, with a **Mine** chip, instead of the My records / Global archive split.
2. Inbox, Data health, waiting lookups and "Same artist?" fold into a **Needs you** tab. Reader, Finders, History and Changes fold into an **Activity** tab. Nothing is removed.
3. Collaborations and group projects become shared records. Members may add one; a member's addition is **Provisional** until the owner or a verified source agrees (`docs/specs/verify-by-default.md`). The owner's additions are Verified.
4. Long lists show numbered pages of 50 plus a row of letters to jump to.

## Shape

One `Tabs` row (sliding highlight) on every Manage page:

| Tab | Chips | Main action | More menu |
| --- | --- | --- | --- |
| Artists | All, Mine, Group projects, Needs a photo, Look-alikes | (none new) | existing artist tools |
| Festivals & series | Series, Brands, Editions, Organizers, Mine | Import festivals | Create series |
| Venues & places | Venues, Places | Add (where it exists today) | |
| Genres | (existing Genres panel controls) | | existing genre tools |
| People & labels | People, Labels | Add label | |
| Needs you | (sections) | | |
| Activity | Mine, Shared, Reader, Finders | | |

Every list tab uses the same kit:

- **Toolbar** (`ManageToolbar`): one search box at the left, a sort menu, the tab's main action, then a More menu. Same place on every tab.
- **List** (`ManageList`): a count line ("120 of 2,512 artists"), rows grouped by first letter in sections that fold, numbered pages of 50, a letter row that jumps to the page holding that letter.
- **Panel**: a row opens its record beside the list on wide screens and in a `Sheet` on phones. Each name inside a record is a real link (`RecordLink`), so it opens in a new tab too.

The **Needs you** tab shows a count badge only when something is waiting. Empty, it reads "All clear" on a post-it, and nothing else on Manage changes.

Old Manage URLs (`scope`, `kind`, `section`, `status`, `q`, `id`) keep working: `manageNav.ts` maps them to the new tab and chip.

## Server lists and the free plan

- Editions are paged on the server (offset, limit up to 50, sort, total). Search runs over the whole list on the server, so a match on page 30 is never missed.
- Catalog artists and series arrive in one request each (series no longer cut at 500, up to 5,000) and are paged in the browser by the list kit.
- Requests made without the new parameters behave as today, so nothing else breaks.
- Each page costs the same store reads as today's full list or fewer: catalog artists stay at 6 reads; series and editions at 1 to 2 reads. Every route stays under the 45-call budget, checked by a test that counts store calls.
- Personal lists (the owner's own records) are already loaded in one request for the record editor; they are paged and sorted in the browser with the same kit.
- **Needs you** counts come from the four existing owner lists (inbox, lookups, same-artist checks, Data health), fetched in parallel once when Manage opens; each request alone stays within the limits.

## Shared collaborations

- New migration 0079: `artist_groups` (one row per group project: display name, `name_key`, member artist names and keys, status Verified or Provisional, who added it) and append-only `artist_group_changes` (every create, edit, remove, verify, with before and after) so every change is logged and undoable. RLS on, service role only, like 0078.
- `writeArtistGroup` is the only writer. Owner writes are Verified. A member's new group is Provisional and shows the Provisional tag.
- A member's events read shared groups at read time on top of their own aliases; the member's own alias wins on a clash. No event rows are rewritten.
- The owner's existing personal collaborations are copied into the shared table once, by an owner-only "Share my group projects" step on the Group projects chip, logged like any other write.
- The migration PR is held until Charlie says 0079 is applied.

## Do not build

- No new record kinds, no new actions beyond moving existing ones, no changes to how renames, merges, undo, imports or verification work.
- No paid services; no background jobs.
- No hiding of any existing screen: everything that exists today stays reachable.

## Slices

See `.spec/plans/manage-consolidation.md`.
