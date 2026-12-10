import type { ReaderProvider, ThinkingLevel } from './types';

export interface ReaderConfig {
  provider: ReaderProvider | null; // null when READER_PROVIDER is set to an unknown value (no reader)
  providerExplicit: boolean; // READER_PROVIDER was set (used by the unpinned-model guard)
  enabled: boolean; // kill switch: unset or READER_ENABLED=on lets calls through; any other value blocks
  thinkingLevel: ThinkingLevel;
  geminiModel: string;
  workersAiModel: string;
  museModel: string;
  // READER_PROVIDER=openai-compat: any OpenAI-style Chat Completions model (docs/specs/model-trials.md).
  compat: CompatConfig;
  // READER_TRIAL_UNTIL: after this time a trial provider (muse or openai-compat) hands back to Gemini. Null: no end.
  trialUntil: Date | null;
  maxInputChars: number;
  windowChars: number;
  breakerFailures: number;
  breakerCooldownMin: number;
  maxCallsPerJob: number;
  maxSpendDayUsd: number;
  maxSpendMonthUsd: number;
  maxOutputTokens: number;
  maxOutputTokensDetails: number;
}

export interface CompatConfig {
  url?: string; // READER_COMPAT_URL, the full Chat Completions URL
  model?: string; // READER_COMPAT_MODEL
  label: string; // READER_COMPAT_LABEL, shown in messages (default "The trial model")
  reasoningEffort: string | null; // READER_COMPAT_REASONING, sent as reasoning_effort when set
  temperature: number | null; // READER_COMPAT_TEMPERATURE, default 0; "off" sends none
  priceInPerMillion?: number; // READER_COMPAT_PRICE_IN, USD per million input tokens
  priceOutPerMillion?: number; // READER_COMPAT_PRICE_OUT
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_WORKERS_AI_MODEL = '@cf/zai-org/glm-4.7-flash';
export const DEFAULT_MUSE_MODEL = 'muse-ember-1.1';
// Muse Ember 1.1 is free until 11:59 PM Pacific on Dec 15, 2026. The app stops using it four hours
// earlier (8 PM Pacific), whatever READER_PROVIDER says, so nothing bills on Muse after the free week.
export const MUSE_FREE_UNTIL = new Date('2026-12-16T04:00:00Z');

export function museAllowed(now: Date): boolean {
  return now.getTime() < MUSE_FREE_UNTIL.getTime();
}

// A trial provider runs while now is before READER_TRIAL_UNTIL (always, when it is unset).
export function trialAllowed(config: Pick<ReaderConfig, 'trialUntil'>, now: Date): boolean {
  return config.trialUntil === null || now.getTime() < config.trialUntil.getTime();
}

function date(v: unknown): Date | null {
  const s = str(v);
  if (s === undefined) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function price(v: unknown): number | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

type Env = Record<string, unknown>;

function str(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

function num(v: unknown, fallback: number): number {
  const s = str(v);
  if (s === undefined) return fallback;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function int(v: unknown, fallback: number): number {
  const n = num(v, fallback);
  return Number.isInteger(n) ? n : fallback;
}

const LEVELS: ThinkingLevel[] = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'OFF'];

// Reads env on every call so dashboard changes apply without a redeploy.
export function readReaderConfig(env: Env): ReaderConfig {
  const rawProvider = str(env.READER_PROVIDER);
  const lowered = rawProvider?.toLowerCase();
  const provider: ReaderProvider | null =
    rawProvider === undefined ? 'gemini' : lowered === 'gemini' || lowered === 'workers-ai' || lowered === 'muse' || lowered === 'openai-compat' ? lowered : null;
  const temp = str(env.READER_COMPAT_TEMPERATURE);
  const level = str(env.READER_THINKING_LEVEL)?.toUpperCase() as ThinkingLevel | undefined;
  return {
    provider,
    providerExplicit: rawProvider !== undefined,
    // Unset keeps the reader on, so behavior is unchanged until Charlie sets the switch; any other value blocks.
    enabled: (str(env.READER_ENABLED) ?? 'on').toLowerCase() === 'on',
    thinkingLevel: level && LEVELS.includes(level) ? level : 'LOW',
    geminiModel: str(env.GEMINI_EXTRACTION_MODEL) ?? DEFAULT_GEMINI_MODEL,
    workersAiModel: str(env.WORKERS_AI_MODEL) ?? DEFAULT_WORKERS_AI_MODEL,
    museModel: str(env.MUSE_MODEL) ?? DEFAULT_MUSE_MODEL,
    compat: {
      url: str(env.READER_COMPAT_URL),
      model: str(env.READER_COMPAT_MODEL),
      label: str(env.READER_COMPAT_LABEL) ?? 'The trial model',
      reasoningEffort: str(env.READER_COMPAT_REASONING)?.toLowerCase() ?? null,
      temperature: temp?.toLowerCase() === 'off' ? null : temp !== undefined && Number.isFinite(Number(temp)) ? Number(temp) : 0,
      priceInPerMillion: price(env.READER_COMPAT_PRICE_IN),
      priceOutPerMillion: price(env.READER_COMPAT_PRICE_OUT),
    },
    trialUntil: date(env.READER_TRIAL_UNTIL),
    maxInputChars: int(env.READER_MAX_INPUT_CHARS, 30000),
    windowChars: int(env.READER_WINDOW_CHARS, 30000),
    breakerFailures: int(env.READER_BREAKER_FAILURES, 5),
    breakerCooldownMin: num(env.READER_BREAKER_COOLDOWN_MIN, 30),
    maxCallsPerJob: int(env.READER_MAX_CALLS_PER_JOB, 6),
    maxSpendDayUsd: num(env.READER_MAX_SPEND_DAY_USD, 0.5),
    maxSpendMonthUsd: num(env.READER_MAX_SPEND_MONTH_USD, 5),
    maxOutputTokens: int(env.READER_MAX_OUTPUT_TOKENS, 8192),
    maxOutputTokensDetails: int(env.READER_MAX_OUTPUT_TOKENS_DETAILS, 1024),
  };
}
