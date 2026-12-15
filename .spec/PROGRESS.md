# Task Progress & Single-Slice Work Lock
> Rule: Mark only ONE task line at a time with the active work tag.
Finished slices move to `.spec/archive/HISTORY.md`, `.spec/archive/HISTORY-2026-11.md` and `.spec/archive/HISTORY-2026-12.md`. Specs are listed in `docs/README.md`.

## Open slices
- [ ] **Slice 76.10: Guests survive lineup rebuilds and artist renames** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/lineup/learning.ts, src/server/lineup/canonicalIngest.ts, src/server/entities/canonicalManage.ts, tests/surpriseGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 76.11: Guests in Global Editions** [UI / VISUAL] Spec docs/specs/surprise-guests.md Target files: src/server/canon/editions.ts, src/components/LineupReview.tsx, tests/surpriseGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 76.7: Members' guests roll up to the edition** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/canon/autoLink.ts, src/server/canon/memberTick.ts, tests/surpriseGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 76.8: setlist.fm guests** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/lineup/adapters/setlistfm.ts, src/server/lineup/merge.ts, tests/setlistfmGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 77.5: Tour name research list and data run** [CORE / DATA] Plan .spec/plans/tour-names.md Target files: (data only, through the owner tool from 77.2 and 77.3) | Verify: npm run lint --silent && npm test --silent
