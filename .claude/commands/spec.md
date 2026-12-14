---
description: Plan work with Charlie (grill the forks, then one approval) and write risk-tagged slices (<5 files each)
allowed-tools: Bash(node *)
---
Tier gate status: !`node "${CLAUDE_PROJECT_DIR:-.}/.harness/scripts/evaluate-upshift.mjs" spec $ARGUMENTS`

Run this in the main thread. The conversation with Charlie is the plan, so do not hand it to a subagent.

1. Read the tier gate status above. Level 1 means a small change: skip planning and use `/quick-fix` or an on-the-fly slice.
2. Grill: follow the `grill-me` skill (from the harness plugin). Investigate first, write the decision brief, ask one fork at a time, play the decisions back, and take one approval for the whole plan. With fewer than two real forks, say so in one line and go to step 3.
3. After approval, write the plan:
   - The decisions, with the date and Charlie's words, in `.spec/plans/<topic>.md` (give it an Atlas coordinate in `.spec/ATLAS.md`) and in `.spec/DECISIONS.md` where it exists.
   - Contract changes in `.spec/SYSTEM_SPEC.md`.
   - Slices in `.spec/PROGRESS.md`: fewer than 5 target files each, a `[CORE / DATA]` or `[UI / VISUAL]` tag, `Target files:` and `Verify:`. A large plan may use `harness:el-architect` to draft the slices from the approved decisions; review its output before committing.
4. Open the plan as one pull request, merge it when green, then build every slice to completion without asking again. Ask only before a step that cannot be undone and was not in the approved plan.
