# Import request budget (free plan)

Status: approved by Charlie 2026-12-09 ("go" on the audit fix list). Slices 66.1 to 66.4 built (66.4 on 2026-12-14); 66.5 (background save) waits for a real file to fail again. Audit: https://claude.ai/artifact/LJLqBTw7Qfiw85LAC94afg

## Why

The Worker stays on Workers Free (Charlie, 2026-12-09: no recurring spend). Each request gets 50 subrequests and about
10 ms of CPU. The festivals and tour imports re-read and re-index the whole archive on every save request (editions,
2,500 artists and their aliases, every entity, series, brands), then write one row. Logs on 2026-12-09 show 60 to
270 ms CPU per one-row save; Cloudflare tolerated it for about 45 rows, then cut a request off. Tests ran against
in-memory stores with no call or CPU ceiling, so none of the five live errors showed in CI.

## What changes

1. **A production-sized budget test.** One test file seeds an archive the size of production (2,500 artists, 570
   aliases, 400 editions, 180 series, 400 entities), counts one subrequest per Supabase page of 1,000 rows, and runs
   a one-row festivals save and a three-row tour save under the real budget (`SUBREQUEST_LIMIT` 45). It fails when a
   request throws `BudgetExhausted` or passes a call ceiling, and it records CPU time per request.
   Since 2026-12-14 the same runs also go through the **real** `SupabaseLineupStore` and the Supabase brand and
   import-log stores, on `tests/helpers/fakeSupabase.ts` (one subrequest per query or rpc, as `countingFetch`
   charges in production) seeded at live row counts (`tests/helpers/prodSeed.ts`: 3,257 artists, 6,114 performances).
   `tests/importBudgetReal.test.ts` covers the festivals and tour dry runs and saves; `tests/bulkBudgetReal.test.ts`
   covers the genres CSV, Fill Formats and Fill locations. Live CPU on 2026-12-14 (Worker logs, last 7 days): tour
   dry run 117 ms, festivals saves up to 295 ms; Cloudflare cut off 4 saves and 2 dry runs, all on 2026-12-09.
2. **Targeted reads on save.** A save request reads only what its rows name: the artists and aliases matching the
   row's act names (one query), organizations only (not every entity), and the editions on the row's dates. The full
   catalog read stays in the preview (one request per file), not in each save.
3. **Background save (later).** Pressing Save queues the batch; the queue consumer saves a few rows per message and
   the screen polls progress. Built only if saves still fail after 1 and 2, because a queue message has the same
   CPU limit as a request.
4. **Reply first.** Threads post the cause and an estimate within 2 minutes of a reported error, and a message (not
   only a checklist tick) when a fix is ready and when it is live. Recorded in the hub's CLAUDE.md for every project.

## Not changing

Matching rules, the preview, what is created, conflicts, undo and the import log stay as they are. No migration.

## As built (66.4)

Series are read slim rather than by name: festival names match after `normalizeName` (accents, punctuation,
aliases), which a database filter cannot reproduce, and a missed match would create a duplicate series. So the
festival series are read in one call with only the matched fields (no edition counts, no tours), and organizers
and their aliases are read by kind.

## Update (2026-12-15): Dual free-tier budget (subrequests + egress)

Optimizing solely for Cloudflare's 45-subrequest cap can unintentionally multiply Supabase's 5 GB/month uncached
egress cap (e.g., reading a whole table in 1 subrequest on every round of a multi-round batch loop, or running full
`writeEdition` calls that read, delete, and re-insert `performances` on metadata-only edits). `tests/helpers/fakeSupabase.ts`
now tracks column-projected `bytesRead.n` alongside subrequests, `tests/bulkBudgetReal.test.ts` and
`tests/importBudgetReal.test.ts` enforce both subrequest and byte ceilings, `tests/egressReduction.test.ts` enforces
static ratchets against `SELECT *` on fat-JSONB tables and `list*().find()`/`filter()` anti-patterns, and
`.agents/rules/free-tier-budgets.md` + `.claude/project-rules.md` encode the dual-budget rules for all future work.
