See [REQUIREMENTS.md](REQUIREMENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [AGENTS.md](AGENTS.md) for the app, how it works and the rules.
@AGENTS.md
@.claude/harness-rules.md
Typecheck: `npm run lint --silent` (runs `tsc` only; no linter is configured). Unit tests: `npm test --silent` (Node test runner over `tests/*.test.ts` and `packages/ticket-scanner/tests/*.test.ts`). Run both before committing.
Harness state lives in `.spec/`, starting with `.spec/SESSION_HANDOFF.md`. AGENTS.md wins over harness rules.
Migrations run on merge: Supabase's GitHub integration applies each new `supabase/migrations/` file to production when it reaches `main` (the "Supabase Preview" check shows the result). Use the next 4-digit number (`0084_name.sql`), make it safe to run once on live data, and never apply it by hand first: a version in the production log with no file here fails the check and blocks later migrations.
