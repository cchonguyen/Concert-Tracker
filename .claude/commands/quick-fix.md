---
description: One-file fix as an on-the-fly slice, opened and closed in one turn
argument-hint: <file> <what to change>
---
1. Refuse unless `$ARGUMENTS` names exactly one file. Refuse if that file is an owner tripwire (`migrations/`, a schema file, an auth file, `.env*`): those go through `/spec` so Charlie sees them. Refuse if it is an engine path (`.harness/`, `.claude/`, `.harness-version`).
2. Run `git ls-remote --tags origin harness-main-red`. If it prints a line, refuse: main is red.
3. Read `.spec/PROGRESS.md`. If a slice is already `[IN_PROGRESS]`, refuse and name it.
4. Run `node .harness/scripts/start-slice.mjs --adhoc --tag ui --targets <file> --title "<what to change>" --verify "<quick check command>" --reason "<operator request>"`. It writes the slice line, marks it `[IN_PROGRESS]` and commits the anchor. Add `--issue <N>` only when an issue already exists; otherwise the harness gate opens one when the PR opens.
5. Make the change to that file only.
6. Run the quick checks from `CLAUDE.md` once, after the final edit.
7. Run `node .harness/scripts/finish-slice.mjs "<msg>"`. It closes the slice `[x]` and commits it in the same turn. Never mark `[x]` by hand.
8. Output a 1-line receipt.
