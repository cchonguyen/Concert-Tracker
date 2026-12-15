# Task Progress & Single-Slice Work Lock
> Rule: Mark only ONE task line at a time with the active work tag.
Finished slices move to `.spec/archive/HISTORY.md`, `.spec/archive/HISTORY-2026-11.md` and `.spec/archive/HISTORY-2026-12.md`. Specs are listed in `docs/README.md`.

## Open slices
- [x] **Slice 76.12: Artist rename and merge carry guests** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/lineup/store/types.ts, src/server/lineup/store/supabaseStore.ts, src/server/lineup/store/fileStore.ts, src/server/entities/canonicalManage.ts | Verify: npm run lint --silent && npm test --silent
- [x] **Slice 76.11: Guests in Global Editions** [UI / VISUAL] Spec docs/specs/surprise-guests.md Target files: src/server/lineup/canonicalIngest.ts, src/services/reviewRows.ts, src/components/LineupReview.tsx, src/components/CanonicalArchive.tsx | Verify: npm run lint --silent && npm test --silent
- [x] **Slice 76.7: Members' guests roll up to the edition** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/canon/memberTick.ts, src/server/canon/autoLink.ts, tests/surpriseGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 76.8: setlist.fm guests** [CORE / DATA] Spec docs/specs/surprise-guests.md Target files: src/server/lineup/adapters/setlistfm.ts, src/server/lineup/merge.ts, tests/setlistfmGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 76.13: Linked events show edition guests** [UI / VISUAL] Spec docs/specs/surprise-guests.md Target files: src/components/EventDetail.tsx, src/services/editionGuests.ts, tests/surpriseGuests.test.ts | Verify: npm run lint --silent && npm test --silent
- [x] **Slice 77.5: Tour name research list and data run** [CORE / DATA] Plan .spec/plans/tour-names.md Target files: (data only, through the owner tool from 77.2 and 77.3) | Verify: npm run lint --silent && npm test --silent
- [x] **Slice 77.6: Tour names: skip artist-only series in the rename** [CORE / DATA] On-the-fly: Rename pass would turn artist-only nights into Artist – City Target files: src/server/entities/tourNames.ts, tests/tourNames.test.ts, docs/specs/tour-names.md | Verify: npm test --silent
- [x] **Slice 77.7: Manage post-its sit straight** [UI / VISUAL] On-the-fly: Design playbook: nothing tilts during data work Target files: src/components/manage/NeedsYou.tsx, src/components/manage/ManageList.tsx, docs/specs/landing-look.md | Verify: npm run lint --silent && npm test --silent
