import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMuseReader, toJsonSchema, MUSE_ENDPOINT } from '../src/server/reader/museAdapter.ts';
import { MUSE_FREE_UNTIL, museAllowed, readReaderConfig } from '../src/server/reader/config.ts';
import { createReader } from '../src/server/lineup/service.ts';
import { isReaderExtractor } from '../src/server/lineup/learning.ts';
import { estimateCostUsd } from '../src/server/reader/pricing.ts';
import { QuotaExhaustedError } from '../src/server/lineup/quota.ts';
import { ReaderBusyError } from '../src/server/reader/types.ts';
import { SCHEMA } from '../src/server/lineup/gemini.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';

const BEFORE = () => new Date('2026-12-12T18:00:00Z');
const AFTER = () => new Date('2026-12-16T04:00:00Z');
const input = { eventName: 'Test Fest', year: 2026 } as never;

function fakeFetch(status: number, body: unknown, calls: Array<{ url: string; body: Record<string, unknown> }> = []) {
  return async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => (n === 'retry-after' ? '30' : null) },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
}

const reply = (content: string, finish = 'stop') => ({
  choices: [{ message: { content }, finish_reason: finish }],
  usage: { prompt_tokens: 1200, completion_tokens: 300 },
});

test('hard stop is 8 PM Pacific on Dec 15, before the free week ends at 11:59 PM', () => {
  assert.equal(MUSE_FREE_UNTIL.toISOString(), '2026-12-16T04:00:00.000Z');
  assert.equal(museAllowed(new Date('2026-12-16T03:59:59Z')), true);
  assert.equal(museAllowed(new Date('2026-12-16T04:00:00Z')), false);
  assert.equal(museAllowed(new Date('2026-12-16T07:59:00Z')), false);
});

test('config reads READER_PROVIDER=muse and the default model', () => {
  const c = readReaderConfig({ READER_PROVIDER: 'Muse' });
  assert.equal(c.provider, 'muse');
  assert.equal(c.museModel, 'muse-ember-1.1');
});

test('toJsonSchema lower-cases Gemini type names and keeps the rest', () => {
  const s = toJsonSchema(SCHEMA) as { type: string; properties: { performers: { type: string; items: { type: string; required: string[]; properties: { billing: { enum: string[] } } } } } };
  assert.equal(s.type, 'object');
  assert.equal(s.properties.performers.type, 'array');
  assert.equal(s.properties.performers.items.type, 'object');
  assert.deepEqual(s.properties.performers.items.required, ['name', 'quote']);
  assert.deepEqual(s.properties.performers.items.properties.billing.enum, ['headliner', 'support']);
});

test('extractPerformers sends one chat completion with a json_schema and reports usage', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const r = createMuseReader('LLM_key', 'muse-ember-1.1', { fetch: fakeFetch(200, reply('{"performers":[{"name":"A","quote":"A live"}]}'), calls), now: BEFORE });
  const res = await r.extractPerformers({ text: 'A live', input, examples: [], maxOutputTokens: 2000 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.ok && res.value, [{ name: 'A', quote: 'A live' }]);
  assert.equal(res.usage.provider, 'muse');
  assert.equal(res.usage.inputTokens, 1200);
  assert.equal(res.usage.outputTokens, 300);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, MUSE_ENDPOINT);
  assert.equal(calls[0].body.model, 'muse-ember-1.1');
  assert.equal((calls[0].body.response_format as { type: string }).type, 'json_schema');
  assert.equal(calls[0].body.max_completion_tokens, 2000 + 2048);
});

test('a cut-off or unparseable answer is invalid_json, never a guess', async () => {
  const cut = createMuseReader('k', 'm', { fetch: fakeFetch(200, reply('{"performers":[', 'length')), now: BEFORE });
  assert.deepEqual((await cut.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 })).ok, false);
  const bad = createMuseReader('k', 'm', { fetch: fakeFetch(200, reply('not json')), now: BEFORE });
  const res = await bad.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 });
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.reason, 'invalid_json');
});

test('details answers use the same checks as Gemini', async () => {
  const r = createMuseReader('k', 'm', { fetch: fakeFetch(200, reply('{"venue":"The Hall","city":"Austin","inferred":[{"field":"region"}]}')), now: BEFORE });
  const res = await r.extractEventDetails({ text: 't', eventName: 'E', maxOutputTokens: 100 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.ok && res.value, { venue: 'The Hall', city: 'Austin', inferred: [] });
});

test('429 and 402 park the job (quota); 5xx is busy; no other model is tried', async () => {
  const r429 = createMuseReader('k', 'm', { fetch: fakeFetch(429, {}), now: BEFORE });
  await assert.rejects(r429.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 }), (e: unknown) => e instanceof QuotaExhaustedError && e.retryAt.getTime() === BEFORE().getTime() + 30_000);
  const r402 = createMuseReader('k', 'm', { fetch: fakeFetch(402, {}), now: BEFORE });
  await assert.rejects(r402.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 }), QuotaExhaustedError);
  const r503 = createMuseReader('k', 'm', { fetch: fakeFetch(503, {}), now: BEFORE });
  await assert.rejects(r503.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 }), ReaderBusyError);
});

test('the Muse adapter itself never calls Muse after the hard stop', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const r = createMuseReader('k', 'm', { fetch: fakeFetch(200, reply('{"performers":[]}'), calls), now: AFTER });
  await assert.rejects(r.extractPerformers({ text: 't', input, examples: [], maxOutputTokens: 10 }), ReaderBusyError);
  assert.equal(calls.length, 0);
});

const store = {} as unknown as LineupStore;
const env = { READER_PROVIDER: 'muse', MUSE_API_KEY: 'LLM_key', GEMINI_API_KEY: 'g-key', GEMINI_EXTRACTION_MODEL: 'gemini-flash-lite-latest' };

test('createReader: muse during the free week', () => {
  const r = createReader(store, env, null, BEFORE);
  assert.equal(r?.provider, 'muse');
  assert.equal(r?.model, 'muse-ember-1.1');
});

test('createReader: back on Gemini after the hard stop, with no unpinned-model trip', () => {
  const r = createReader(store, env, null, AFTER);
  assert.equal(r?.provider, 'gemini');
  assert.equal(r?.model, 'gemini-flash-lite-latest');
  assert.equal(readReaderConfig({ ...env, READER_PROVIDER: 'gemini' }).provider, 'gemini');
});

test('createReader: a reader built during the week switches to Gemini at the hard stop', () => {
  let t = BEFORE();
  const r = createReader(store, env, null, () => t);
  assert.equal(r?.provider, 'muse');
  t = AFTER();
  assert.equal(r?.provider, 'gemini');
});

test('createReader: no Muse key means Gemini', () => {
  const { MUSE_API_KEY: _drop, ...noKey } = env;
  assert.equal(createReader(store, noKey, null, BEFORE)?.provider, 'gemini');
});

test('muse claims count as reader claims and are priced at the paid rate', () => {
  assert.equal(isReaderExtractor('muse:muse-ember-1.1'), true);
  assert.equal(estimateCostUsd('muse', 'muse-ember-1.1', { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 0.42);
});
