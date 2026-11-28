# Plan: tour-ingestion-v1

Source spec: docs/specs/tour-ingestion-v1.md. Decisions D1 to D6 are Charlie's (2026-11-28, thread "Audit the tour import spec").
Merging this plan records Charlie's approval of slices 54.1 to 54.10. Slice 54.11 (coverage badge, undo an import) is post-v1 and needs its own yes.

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue when it starts.
- Slice 54.1 is the migration. Its pull request waits until Charlie says 0065 is applied, and slices 54.4 onward need 0065 live.

- slice: 54.1
- slice: 54.2
- slice: 54.3
- slice: 54.4
- slice: 54.5
- slice: 54.6
- slice: 54.7
- slice: 54.8
- slice: 54.9
- slice: 54.10

After 54.10, two live data steps run through the logged path. Charlie has already said yes to both:
- Set Zedd in the Park 2024 to Sep 6 to 7.
- Import the three tours. For Max Styler, the Shrine night moves into "Max Styler 2026 World Tour".
