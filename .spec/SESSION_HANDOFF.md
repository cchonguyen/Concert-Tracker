# Session Handoff

- **Last Active Platform:** Claude Code
- **Ticket currency (2026-12-08, `claude/project-thread-u9wpif`):** spec `docs/specs/ticket-currency.md`, slices 64.1 to 64.5. PR #1424 (64.1, migration 0077) is held until Charlie applies 0077. Slices 64.2 to 64.4 are finished on `claude/ticket-currency-64-2` (stacked on 64.1); open its PR against main once #1424 merges. 64.5 after 0077: set ticket_currency CAD on VELD 2027 events 8f890bb3-7a93-4b29-b4f8-7c7a556c57e7 and 40111b82-d102-4d8a-8f1d-f453727462d5 (Charlie approved). Email readers fixed in PR #1409.
- **Brand links (2026-12-08, done):** Manage > Global archive > Brands lists each brand's series and all their editions as links, folded until tapped (slices 63.1, 63.2; PRs #1400, #1403; spec `docs/specs/brand-links.md`). No migration.
- **Spotlight panel (2026-12-07, done):** slices 61.1 to 61.4 built and live (PRs #1376, #1379, #1384, #1385; spec `docs/specs/spotlight-panel.md`). Unused `comingUp()` in `genreInsights.ts` removed.
- **Active Branch / State:** `claude/project-thread-aad8m8`: tour ingestion v1 (plan `.spec/plans/tour-ingestion-v1.md`). Merged to main: #1250 (54.1 to 54.4), #1259 (54.5), #1261 (54.6), #1265 (54.7), #1267 (54.8), #1269 (54.9), #1271 (54.10), #1273 (54.15), #1274 (54.17, Charlie's own budget fix). Migration 0065 applied (Charlie, 2026-11-28). #1277 (54.1276). #1279 (54.16). #1281 (54.1280). Slices 54.1282 (tour import saves verified, #1282) and 54.1283 (close-venue match, #1283) share one PR.
- **Domain move (2026-11-29, done):** the app is live at https://stubsets.com (#1312, #1314). concert.charliechonguyen.com and www.stubsets.com forward with a 301 from the Worker. Cloudflare Access and the Google OAuth redirect cover stubsets.com. Email sends from notifications@stubsets.com (#1317); stubsets.com is verified in Resend.
- **Active Slice:** none
- **Artist data hygiene (2026-12-07, `claude/project-thread-jvq7ha`):** slices 60.1 to 60.8 built (spec `docs/specs/artist-data-hygiene.md`); migrations 0072 and 0074 applied by Charlie. The "Same artist?" panel sits at the top of Manage > Artists. Follow-up not started: 13 junk "lone slot" lineup rows such as self-b2b ("bullet tooth b2b bullet tooth").
- **Design playbook square corners (2026-12-07, `claude/project-thread-slh8fh`):** slices 60.1373 to 60.1375, PR #1378.
- **Verification Status:** Verified via finish-slice.mjs (Slice 64.4)
- **Immediate Next Step:** Merge the 54.1282 PR when green. Charlie's wider rule (only sourceless member additions stay provisional) was sent to the coordinator for its own thread. Charlie can retry the Gryffin import (3 provisional Gryffin nights from the failed runs have no tour link yet; the retry matches and links them). Then the two approved live data changes: Zedd in the Park 2024 to 2024-09-06 to 09-07, and the Max Styler Shrine 2026-10-03 night into a new "Max Styler 2026 World Tour" series, both through the logged, undoable path. Named gap slices 54.12, 54.13 and 54.14 stay unbuilt.
- **Open gaps:**
  - Venue check list is empty in the tour routes (no venue list method on the store), so venue name matching is by alias only.
  - "Same as" answers for venues are not saved yet; artist "same as" answers can save an alias.
  - Commit writes new editions with `writeEdition` directly, not `upsertOccurrence`, because `upsertOccurrence` picks the series from the edition name.
  - Weekend merging across requests: the import screen keeps a repeated festival row in the same request as its first row, and the server finishes such a row even when the budget is short.
  - Event fetch Stage 4b (deep search) is still not started (`docs/specs/event-fetch-upgrade-prd.md`).
