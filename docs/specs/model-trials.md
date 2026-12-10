# Trialling a new AI model (slice 69.3)

Charlie, 2026-12-10: "The goal is to make the AI API calls modular, so we can do more of these tests in the future and if any model is successfully validated, we can easily re-config the application to use those models moving forward."

## What it does
- Every model call still goes through the guarded reader (`src/server/reader/`): spend caps, the per-job cap, the circuit breaker, one `ai_calls` row per call, the same prompts and the same verbatim checks. Nothing about the rules in AGENTS.md changes.
- `READER_PROVIDER=openai-compat` uses any model served behind an OpenAI-style Chat Completions URL that accepts `response_format: json_schema` (`src/server/reader/openaiCompatAdapter.ts`). Muse Ember is a preset of the same reader (`museAdapter.ts`).
- `READER_TRIAL_UNTIL` (an ISO time, for example `2027-01-08T04:00:00Z` for 8 PM Pacific on Jan 7) ends a trial: from that moment the app reads with Gemini again, checked on every call, with no deploy. Unset means no end, which is how a validated model becomes the default. It also ends a Muse trial early; Muse never runs past its own free-week stop.
- Missing settings, a missing key, or a URL that is not `https://` mean Gemini, as if nothing were set. There is never an automatic switch to another model on errors: a 429 or 402 parks the job.
- While a trial model is live, page discovery finds no pages (it uses Gemini's grounded search), and Format quotes can be read.
- Results are compared the same way as the Muse week: `ai_calls` rows carry `provider` = `openai-compat` and the model name, and claims carry the extractor id `openai-compat:<model>`.

## Settings (Cloudflare Worker variables; the key is a secret)
| Setting | Example | Notes |
|---|---|---|
| `READER_PROVIDER` | `openai-compat` | `gemini` (default), `muse`, or `openai-compat` |
| `READER_COMPAT_URL` | `https://api.example.com/v1/chat/completions` | full Chat Completions URL |
| `READER_COMPAT_MODEL` | `example-model-2` | pin a dated name; names ending `-latest` are blocked by the unpinned-model guard |
| `READER_COMPAT_API_KEY` | (secret) | never in chat or in the repo |
| `READER_COMPAT_LABEL` | `Example` | shown in messages |
| `READER_COMPAT_REASONING` | `low` | optional; sent as `reasoning_effort` |
| `READER_COMPAT_TEMPERATURE` | `0` | default `0`; `off` sends none (some reasoning models refuse it) |
| `READER_COMPAT_PRICE_IN` / `_OUT` | `0.2` / `0.8` | USD per million tokens; unset uses a cautious fallback (1.5 / 7.5) so spend caps never underestimate |
| `READER_TRIAL_UNTIL` | `2027-01-08T04:00:00Z` | optional end time |

## How Charlie starts a trial (no terminal)
1. Get an API key from the model's provider. Keep it out of chat.
2. Cloudflare dashboard → Workers & Pages → the StubSets worker → Settings → Variables and Secrets.
3. Add a Secret `READER_COMPAT_API_KEY` with the key.
4. Add Text variables `READER_PROVIDER`, `READER_COMPAT_URL`, `READER_COMPAT_MODEL`, and `READER_TRIAL_UNTIL` (a Claude thread gives the exact values and the price settings).
5. Deploy the change in the dashboard. The next AI read uses the new model; the Manage tools and `ai_calls` show it.

A thread can instead put the non-secret variables in `wrangler.jsonc` (as the Muse week did); then only the secret is a dashboard step.

## Ending or adopting
- Ending: the end time passes, or set `READER_PROVIDER` back to `gemini`.
- Adopting a validated model: remove `READER_TRIAL_UNTIL`. Add its paid price to `PRICES` in `src/server/reader/pricing.ts` in a PR.
