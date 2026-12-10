# Muse Ember free week (Dec 2026)

Charlie's ask (2026-12-10): use Meta's Muse Ember 1.1 for the app's AI reads while it is free, and re-read the lineups the AI has already read once with it.

## Facts (Meta Model API docs, read 2026-12-10)
- `muse-ember-1.1` is free on the Model API from Dec 8 until 11:59 PM Pacific on Dec 15, 2026 (`dev.meta.ai/docs/pricing-rate-limits`). After that: $0.07 / $0.35 per million input / output tokens, pay as you go.
- Free-week rate limit: 150 requests and 3,000,000 tokens a minute per team.
- OpenAI-compatible Chat Completions at `https://api.meta.ai/v1/chat/completions`, `Authorization: Bearer <key>`, structured output with `response_format: { type: "json_schema" }`. No web search tool.
- Key: Worker secret `MUSE_API_KEY` (set by Charlie 2026-12-10).

## Decisions
- **One setting.** `READER_PROVIDER=muse` picks the Muse reader. Gemini stays the default when the setting is unset or Muse cannot run.
- **Hard stop in code.** `MUSE_FREE_UNTIL` is 2026-12-16T04:00:00Z (8 PM Pacific, Dec 15), four hours before the free week ends. From then on the app builds the Gemini reader whatever the setting says, so nothing can bill on Muse after the week. No cron or person has to act.
- **Same guards.** The Muse reader goes through the guarded reader: spend caps, per-job cap, circuit breaker, one `ai_calls` row per call. It is priced at Meta's paid rates so caps stay conservative. It does not use the Gemini daily ledger (`GEMINI_DAILY_LIMIT`), which counts Gemini calls only.
- **No fallback on errors.** A Muse quota or rate-limit error parks the job like a Gemini one (AGENTS.md: never retry another model). "Fallback" means only the default and the hard stop above.
- **Discovery stays on Gemini.** Grounded URL discovery needs Google Search; it is off in production anyway (`GEMINI_SEARCH_DISCOVERY=off`).

## One-time lineup refresh
- **What.** Every edition whose lineup the AI reader has read (performer claims with a `gemini:` extractor): 47 editions, 110 stored pages, 2,631 names on 2026-12-10.
- **How.** The owner opens Manage > Tools > **Re-read with Muse (free week)** and taps Start. Each tap call queues up to 8 refresh jobs (two store writes each, well under `SUBREQUEST_LIMIT`); the button calls again until none are left. A refresh job starts at the extract stage with the edition's stored pages. It never fetches a page again and never searches.
- **Rules kept.** Names must be verbatim on the stored page. A refresh job whose lineup adds no new act ends quietly with no review item. When it adds acts, the review candidate carries the edition's existing acts too, so confirming it never drops an act (same as a paste). Auto-verify runs as for any lookup. Nothing overwrites typed or verified values.
- **Only Muse.** A refresh job reads pages only while the Muse reader is live. After the hard stop its unread pages are dropped with a log line, so the refresh never spends on Gemini. The button refuses after the hard stop.
- **Idempotent.** An edition that already has a refresh job is skipped, so a second tap does nothing new.
- **Empty editions (Charlie, 2026-12-10).** The 49 shared editions with no acts get a normal lineup lookup (sources first, then Muse reads the fetched pages). Same review rules.
- **Past Deep searches (Charlie, 2026-12-10).** The panel lists the 15 editions and 1 event an earlier "Deep search with AI" read, as links. Charlie opens each and taps Deep search; results stay one-tap suggestions.
- **Format quotes (Charlie, 2026-12-10, for the "Make Format and Labels automatic" thread).** On each page a refresh job reads, one more guarded Muse call asks for Format words from a fixed list (`src/server/reader/formatQuotes.ts`), each with a quote. Code keeps a value only when it is on the list and its quote is on the page. Results stay on the job (`input.formatQuotes`) and are exported to `/mnt/project-files/format-labels/muse-format-quotes.json`; nothing is written to editions. The call uses its own per-job cap key and is logged as `lineup_extract` (the `ai_calls` feature list has no Format entry).
- **Scorecard.** After the week, a report from `ai_calls` and the refresh jobs compares Muse and Gemini on the same pages: names returned, names rejected as not verbatim, unusable answers, speed, paid-rate cost, new acts, empty lineups filled.

## Slices
- 69.1 Muse reader behind one setting with the hard stop.
- 69.2 One-time refresh: re-read, empty editions, Format quotes, past Deep search list (route, pipeline rule, Tools panel).
- 69.3 Any OpenAI-compatible provider by settings, and a trial end time as a setting, so future model trials need no code (Charlie, 2026-12-10). Built: see [model-trials.md](model-trials.md); Muse is now a preset of that reader.
