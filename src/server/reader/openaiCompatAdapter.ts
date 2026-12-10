import { DETAILS_SCHEMA, DETAILS_SYSTEM, SCHEMA, SYSTEM, buildDetailsContents, buildExtractionContents } from '../lineup/gemini';
import type { ExtractedDetails, ExtractedName } from '../lineup/gemini';
import { QuotaExhaustedError } from '../lineup/quota';
import { checkDetails, checkPerformers } from './geminiAdapter';
import { FORMAT_SCHEMA, FORMAT_SYSTEM, checkFormats } from './formatQuotes';
import { ReaderBusyError, type ExtractedFormat, type ReaderClient, type ReaderProvider, type ReaderResult, type ReaderUsage } from './types';

// Any model served behind an OpenAI-style Chat Completions endpoint with json_schema answers
// (Muse Ember, and any later trial set up by settings: docs/specs/model-trials.md).
// Same prompts and checks as the Gemini reader; the guards around it are the same too.

const RATE_LIMIT_WAIT_MS = 60 * 1000;
const BILLING_WAIT_MS = 6 * 60 * 60 * 1000;
// Providers differ on whether reasoning counts toward max_completion_tokens, so the answer gets headroom.
const REASONING_HEADROOM_TOKENS = 2048;

export type CompatFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface CompatReaderOptions {
  provider: ReaderProvider;
  label: string; // shown in error messages, e.g. "Muse"
  endpoint: string; // full Chat Completions URL
  apiKey: string;
  model: string;
  reasoningEffort?: string | null; // sent as reasoning_effort when set
  temperature?: number | null; // sent when not null
  allowed?: (now: Date) => boolean; // trial window; a call outside it throws ReaderBusyError
  stoppedMessage?: string;
  fetch?: CompatFetch;
  now?: () => Date;
  windowChars?: number;
}

// Gemini's schema objects use upper-case type names (Type.OBJECT); JSON Schema wants lower case.
export function toJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'type' && typeof v === 'string') out.type = v.toLowerCase();
    else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([p, s]) => [p, toJsonSchema(s)]));
    } else out[k] = toJsonSchema(v);
  }
  return out;
}

function retryAfter(res: { headers?: { get(name: string): string | null } }, now: Date): Date {
  const s = Number(res.headers?.get('retry-after'));
  return new Date(now.getTime() + (Number.isFinite(s) && s > 0 ? s * 1000 : RATE_LIMIT_WAIT_MS));
}

export function createOpenAICompatReader(opts: CompatReaderOptions): ReaderClient {
  const { provider, label, endpoint, apiKey, model } = opts;
  const doFetch: CompatFetch = opts.fetch ?? ((url, init) => fetch(url, init) as ReturnType<CompatFetch>);
  const now = opts.now ?? (() => new Date());

  async function read<T>(
    args: { contents: string; systemInstruction: string; schema: unknown; name: string; maxOutputTokens: number },
    check: (parsed: unknown) => T | null,
  ): Promise<ReaderResult<T>> {
    // Belt and braces: a reader built before the trial ended never calls the model after it.
    if (opts.allowed && !opts.allowed(now())) throw new ReaderBusyError(opts.stoppedMessage ?? `The ${label} trial is over; the app is back on Gemini.`);
    const started = Date.now();
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: 'system', content: args.systemInstruction },
        { role: 'user', content: args.contents },
      ],
      response_format: { type: 'json_schema', json_schema: { name: args.name, schema: toJsonSchema(args.schema) } },
      max_completion_tokens: args.maxOutputTokens + REASONING_HEADROOM_TOKENS,
    };
    if (opts.reasoningEffort) body.reasoning_effort = opts.reasoningEffort;
    if (opts.temperature !== null && opts.temperature !== undefined) body.temperature = opts.temperature;
    let res: Awaited<ReturnType<CompatFetch>>;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ReaderBusyError(`${label} could not be reached; try again shortly.`);
    }
    if (res.status === 429) throw new QuotaExhaustedError(retryAfter(res, now()), `${label} rate limit reached.`);
    if (res.status === 402) throw new QuotaExhaustedError(new Date(now().getTime() + BILLING_WAIT_MS), `${label} billing is not set up for this key.`);
    if (res.status >= 500) throw new ReaderBusyError(`${label} is busy; try again shortly.`);
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`${label} request failed (${res.status})${detail ? `: ${detail}` : ''}`);
    }
    const reply = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const usage: ReaderUsage = {
      provider,
      model,
      inputTokens: typeof reply.usage?.prompt_tokens === 'number' ? reply.usage.prompt_tokens : null,
      outputTokens: typeof reply.usage?.completion_tokens === 'number' ? reply.usage.completion_tokens : null,
      durationMs: Date.now() - started,
    };
    const choice = reply.choices?.[0];
    if (!choice || choice.finish_reason === 'length' || typeof choice.message?.content !== 'string') {
      return { ok: false, reason: 'invalid_json', usage };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(choice.message.content);
    } catch {
      return { ok: false, reason: 'invalid_json', usage };
    }
    const value = check(parsed);
    return value === null ? { ok: false, reason: 'invalid_json', usage } : { ok: true, value, usage };
  }

  return {
    provider,
    model,
    extractPerformers({ text, input, examples, maxOutputTokens }) {
      return read<ExtractedName[]>(
        { contents: buildExtractionContents(input, text, examples, opts.windowChars), systemInstruction: SYSTEM, schema: SCHEMA, name: 'performers', maxOutputTokens },
        checkPerformers,
      );
    },
    extractEventDetails({ text, eventName, year, maxOutputTokens }) {
      return read<ExtractedDetails>(
        { contents: buildDetailsContents(eventName, year, text, opts.windowChars), systemInstruction: DETAILS_SYSTEM, schema: DETAILS_SCHEMA, name: 'details', maxOutputTokens },
        checkDetails,
      );
    },
    extractFormats({ text, eventName, year, maxOutputTokens }) {
      return read<ExtractedFormat[]>(
        { contents: buildDetailsContents(eventName, year, text, opts.windowChars), systemInstruction: FORMAT_SYSTEM, schema: FORMAT_SCHEMA, name: 'formats', maxOutputTokens },
        checkFormats,
      );
    },
  };
}
