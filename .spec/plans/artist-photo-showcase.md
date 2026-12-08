# Plan: artist-photo-showcase

Source spec: docs/specs/artist-photo-showcase.md. Asked for by Charlie on 2026-12-07. He picked the ideas and approved the look on 2026-12-08 ("write out a spec and then handoff to another thread to execute on").
Merging this plan records Charlie's approval of slices 62.1 to 62.8.

Rules for the build:
- One slice at a time, each verified before the next starts.
- Each slice gets its own GitHub issue.
- The 62.1 PR (migration 0076) is held until Charlie says he applied it.
- Parked and not to be built: ticket stub art and the festival lineup collage.

- slice: 62.1
- slice: 62.2
- slice: 62.3
- slice: 62.4
- slice: 62.5
- slice: 62.6
- slice: 62.7
- slice: 62.8

Slices:
- 62.1 [CORE / DATA] Large portrait variant: migration 0076, resolver and backfill, `urlLg`, "Keep small" switch.
- 62.2 [UI / VISUAL] Shared `PhotoBanner` (photo right half, dark accent wash, fade) and design-system entry.
- 62.3 [UI / VISUAL] Artist page with banner, post-it counts and show list.
- 62.4 [UI / VISUAL] Event detail header banner for shows named after one act.
- 62.5 [CORE / DATA] Ranking photo tiles view (look picked by Charlie in round 4) and tested layout helper.
- 62.6 [UI / VISUAL] "Most seen" share card and share page collage.
- 62.7 [CORE / DATA] Share link preview image (owner opt-in, R2, og tags).
- 62.8 [CORE / DATA] Year in review story with tested `yearStory`.
