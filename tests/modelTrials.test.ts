import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAICompatReader } from '../src/server/reader/openaiCompatAdapter.ts';
import { readReaderConfig, trialAllowed } from '../src/server/reader/config.ts';
import { createReader } from '../src/server/lineup/service.ts';
import { isReaderExtractor } from '../src/server/lineup/learning.ts';
import { estimateCostUsd, priceFor } from '../src/server/reader/pricing.ts';
import { ReaderBusyError } from '../src/server/reader/types.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';

// docs/specs/model-trials.md: any OpenAI-style model by settings, with an optional end time.

const store = {} as unknown as LineupStore;
const input = { eventName: 'Test Fest', year: 2026 } as never;
const compatEnv = {
  READER_PROVIDER: 'openai-compat',
  READER_COMPAT_URL: 'https://api.example.test/v1/chat/completions',
  READER_COMPAT_MODEL: 'example-model-2',
  READER_COMPAT_API_KEY: 'sk-test',
  READER_TRIAL_UNTIL: '2027-01-08T04:00:00Z',
  GEMINI_API_KEY: 'g-key',
  GEMINI_EXTRACTION_MODEL: 'gemini-3.5-flash-lite',
};
const DURING = () => new Date('2027-01-02T12:00:00Z');
const AFTER = () => new Date('2027-01-08T04:00:00Z');

function fakeFetch(calls: Array<{ url: string; body: Record<string, unknown>; auth: string }>) {
  return async (url: string, init: { body: string; headers: Record<string, string> }) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
    const content = JSON.stringify({ performers: [{ name: 'Act One', quote: 'Act One' }] });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      text: async () => '',
    };
  };
}

test('config reads the trial settings; a bad end time means no end', () => {
  const c = readReaderConfig(compatEnv);
  assert.equal(c.provider, 'openai-compat');
  assert.equal(c.compat.url, compatEnv.READER_COMPAT_URL);
  assert.equal(c.compat.model, 'example-model-2');
  assert.equal(c.compat.temperature, 0);
  assert.equal(c.compat.reasoningEffort, null);
  assert.equal(c.trialUntil?.toISOString(), '2027-01-08T04:00:00.000Z');
  assert.equal(readReaderConfig({ ...compatEnv, READER_TRIAL_UNTIL: 'next week' }).trialUntil, null);
  assert.equal(trialAllowed({ trialUntil: null }, AFTER()), true);
  assert.equal(readReaderConfig({ ...compatEnv, READER_COMPAT_TEMPERATURE: 'off' }).compat.temperature, null);
});

test('the compat reader posts to the configured URL with the configured model, and sends reasoning only when set', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
  const plain = createOpenAICompatReader({ provider: 'openai-compat', label: 'Example', endpoint: compatEnv.READER_COMPAT_URL, apiKey: 'sk-test', model: 'example-model-2', temperature: 0, fetch: fakeFetch(calls) });
  const r = await plain.extractPerformers({ text: 'Act One', input, examples: [], maxOutputTokens: 100 });
  assert.equal(r.usage.provider, 'openai-compat');
  assert.equal(calls[0].url, compatEnv.READER_COMPAT_URL);
  assert.equal(calls[0].auth, 'Bearer sk-test');
  assert.equal(calls[0].body.model, 'example-model-2');
  assert.equal('reasoning_effort' in calls[0].body, false);
  assert.equal(calls[0].body.temperature, 0);
  const reasoning = createOpenAICompatReader({ provider: 'openai-compat', label: 'Example', endpoint: 'https://x.test/v1/chat/completions', apiKey: 'k', model: 'm', reasoningEffort: 'low', temperature: null, fetch: fakeFetch(calls) });
  await reasoning.extractPerformers({ text: 'Act One', input, examples: [], maxOutputTokens: 100 });
  assert.equal(calls[1].body.reasoning_effort, 'low');
  assert.equal('temperature' in calls[1].body, false);
});

test('the compat reader never calls the model outside its trial window', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
  const r = createOpenAICompatReader({ provider: 'openai-compat', label: 'Example', endpoint: 'https://x.test/v1', apiKey: 'k', model: 'm', allowed: () => false, fetch: fakeFetch(calls) });
  await assert.rejects(r.extractPerformers({ text: 'Act One', input, examples: [], maxOutputTokens: 100 }), ReaderBusyError);
  assert.equal(calls.length, 0);
});

test('createReader: the trial model until READER_TRIAL_UNTIL, then Gemini', () => {
  let t = DURING();
  const r = createReader(store, compatEnv, null, () => t);
  assert.equal(r?.provider, 'openai-compat');
  assert.equal(r?.model, 'example-model-2');
  t = AFTER();
  assert.equal(r?.provider, 'gemini');
  assert.equal(createReader(store, compatEnv, null, AFTER)?.provider, 'gemini');
});

test('createReader: no end time keeps the model as the default', () => {
  const { READER_TRIAL_UNTIL: _drop, ...noEnd } = compatEnv;
  assert.equal(createReader(store, noEnd, null, AFTER)?.provider, 'openai-compat');
});

test('createReader: missing key, model, URL, or a non-https URL means Gemini', () => {
  for (const drop of ['READER_COMPAT_API_KEY', 'READER_COMPAT_MODEL', 'READER_COMPAT_URL'] as const) {
    const { [drop]: _gone, ...env } = compatEnv;
    assert.equal(createReader(store, env, null, DURING)?.provider, 'gemini', drop);
  }
  assert.equal(createReader(store, { ...compatEnv, READER_COMPAT_URL: 'http://api.example.test/v1' }, null, DURING)?.provider, 'gemini');
});

test('READER_TRIAL_UNTIL can end the Muse trial early', () => {
  const env = { READER_PROVIDER: 'muse', MUSE_API_KEY: 'LLM_key', GEMINI_API_KEY: 'g-key', READER_TRIAL_UNTIL: '2026-12-12T00:00:00Z' };
  assert.equal(createReader(store, env, null, () => new Date('2026-12-11T12:00:00Z'))?.provider, 'muse');
  assert.equal(createReader(store, env, null, () => new Date('2026-12-12T12:00:00Z'))?.provider, 'gemini');
});

test('compat claims count as reader claims; prices come from settings, else a cautious fallback', () => {
  assert.equal(isReaderExtractor('openai-compat:example-model-2'), true);
  assert.equal(priceFor('openai-compat', 'unpriced-model').isFallback, true);
  createReader(store, { ...compatEnv, READER_COMPAT_MODEL: 'priced-model', READER_COMPAT_PRICE_IN: '0.2', READER_COMPAT_PRICE_OUT: '0.8' }, null, DURING);
  assert.equal(priceFor('openai-compat', 'priced-model').isFallback, false);
  assert.equal(estimateCostUsd('openai-compat', 'priced-model', { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 1);
});
