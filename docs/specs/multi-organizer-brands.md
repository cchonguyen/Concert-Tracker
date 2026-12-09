# Several organizers per brand

Asked by Charlie 2026-12-09: "Organizers can be multi-select. 'Tomorrowland & Insomniac' entry should be two." Scope agreed the same day (thread "Allow several organizers per brand").

## What changes

- **Data:** `brands.organization_ids uuid[]` (migration 0080) holds every organizer of a brand, in order. `brands.organization_id` stays and is kept equal to the first id (or null), so its foreign key and older reads keep working. The migration copies each existing `organization_id` into the list. An array, not a join table: a brand and its organizers are read and written in one call, which keeps saves inside the Workers Free subrequest budget (AGENTS.md, FREE-PLAN LIMITS).
- **Brands store and history:** `BrandRow.organizationIds: string[]` replaces `organizationId`. A change of organizers is one `brand_history` row (operation `organization`) whose before and after hold the whole list, so undo puts the list back. History rows written before 0080 hold `organizationId`; they read as a list of zero or one.
- **Manage (Festivals & series > Brands):** the organizer field is a multi-pick. Each organizer shows as a chip with a remove button; a picker adds one more. Each add or remove is one undoable change.
- **Festivals import:** an organizer cell is split on `&`, `/`, ` x ` and ` + ` (Charlie: not on " and ", which appears inside real names). Each part is matched to an existing organizer by name or alias, or created, as before. The split runs before name normalization, because `normalizeName` turns `&` into "and".
  - A brand with no organizers gets the file's organizers (fill).
  - A brand whose organizers differ from the file's (as a set) is a conflict: the archive list is kept unless the owner ticks the file's list, which then replaces it.
  - A new brand gets the file's organizers when every group naming it agrees on the set.
  - The preview lists each organizer separately.
  - Undo of an import puts back the brand's earlier list, only while the brand still holds what the import set.
- **Existing record:** the shared organizer "Tomorrowland & Insomniac" (used only by CORE Los Angeles) is renamed "Tomorrowland" (shared record and the owner's copy, same id), and CORE Los Angeles gets Tomorrowland and Insomniac. Done in migration 0080, guarded by name and id, with a `brand_history` row so the brand change can be undone in Manage.

## Not changed

- Organizer records are still never deleted by an import undo.
- No organizer is guessed: only names the file or the owner gives.
- Members do not edit brands (owner-only, as before).

## Slices

- 68.1 Migration 0080 and this spec.
- 68.2 Brands keep several organizers end to end: store, plan, routes, Manage multi-pick, import split, save and undo, tests. Held until Charlie applies 0080.
