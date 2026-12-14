# Harness rules

The shared harness contract reaches every Claude thread at session start from the `harness` plugin, under the heading "Harness contract". Follow it. This file is kept short on purpose, so a project with several repos attached does not load the rules once per repo.

If the session context has no "Harness contract" section, the plugin did not load. Read the contract with `gh api repos/cchonguyen/claude-harness-hub/contents/plugins/harness/contract.md -H "Accept: application/vnd.github.raw"`, follow it, and tell Charlie once that the plugin is missing.

Project-specific rules live in this repo's `CLAUDE.md`, `AGENTS.md` and `.claude/project-rules.md`. Where they differ from the contract, the repo wins.
