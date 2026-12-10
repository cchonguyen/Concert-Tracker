import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { createLookup, PipelineDeps, runJob } from '../src/server/lineup/pipeline.ts';
import { confirmLookup } from '../src/server/lineup/learning.ts';
import { makeDocument } from '../src/server/lineup/adapters/common.ts';
import type { ExtractedName } from '../src/server/lineup/gemini.ts';
import type { SourceAdapter } from '../src/server/lineup/types.ts';
import { createGuardedReader } from '../src/server/reader/guardedReader.ts';
import { readReaderConfig } from '../src/server/reader/config.ts';
import type { ExtractedFormat, ReaderProvider, ReaderResult } from '../src/server/reader/types.ts';
import { planReaderRefresh, refreshJob, REFRESH_BATCH, type ReaderRefreshSources } from '../src/server/lineup/readerRefresh.ts';
import { keepFormatQuotes } from '../src/server/reader/formatQuotes.ts';
import { fakeFetcher } from './fakes.ts';

const NOW = new Date('2025-06-01T12:00:00Z');

const pages: SourceAdapter = {
  id: 'promoter',
  enabled: () => true,
  async collect() {
    const docs = [0, 1].map((i) => makeDocument(`https://fest.example/p${i}`, 'promoter', `LINEUP page ${i}\nAct${i}A\nAct${i}B\nCamping festival, 21+ only`, 'text'));
    return { documents: docs, performers: [], facts: {}, extractionQueue: docs.map((d) => d.id), notes: [] };
  },
};

type Pick = (page: string) => string[];

function deps(store: FileLineupStore, provider: ReaderProvider, pick: Pick, formats: ExtractedFormat[] = []): { deps: PipelineDeps; calls: { performers: number; formats: number } } {
  const calls = { performers: 0, formats: 0 };
  const usage = { provider, model: 'fake', inputTokens: 1, outputTokens: 1, durationMs: 1 };
  const reader = createGuardedReader({
    client: {
      provider,
      model: 'fake',
      async extractPerformers({ text }): Promise<ReaderResult<ExtractedName[]>> {
        calls.performers += 1;
        const page = /Act(\d)/.exec(text)?.[1] ?? '0';
        return { ok: true, value: pick(page).map((n) => ({ name: n, quote: n })), usage };
      },
      async extractEventDetails() {
        return { ok: true, value: {}, usage };
      },
      ...(provider === 'muse'
        ? {
            async extractFormats(): Promise<ReaderResult<ExtractedFormat[]>> {
              calls.formats += 1;
              return { ok: true, value: formats, usage };
            },
          }
        : {}),
    },
    store,
    config: readReaderConfig({ READER_MAX_CALLS_PER_JOB: '20' }),
    now: () => NOW,
  });
  return {
    calls,
    deps: { store, fetcher: fakeFetcher({}).fetcher, adapters: [pages], lateAdapters: [], gemini: null, quota: null as never, reader, search: null, now: () => NOW },
  };
}

// A verified edition whose lineup an earlier reader read: only the first act of each page.
async function verifiedEdition() {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'reader-refresh-')));
  const first = deps(store, 'gemini', (p) => [`Act${p}A`]).deps;
  const job = (await runJob(first, (await createLookup(first, { eventName: 'Fest', year: 2025, startDate: '2025-06-01' })).id))!;
  assert.equal(job.status, 'needs_review');
  await confirmLookup(store, job, { performers: job.candidate!.performers.map((p) => ({ key: p.key, name: p.name, accepted: true, seen: false })) });
  const docIds = [...new Set((await store.listPerformerClaims(job.id)).map((c) => c.documentId))];
  return { store, job, docIds };
}

test('plan: re-reads each AI-read edition once with all its pages, then empty editions, skipping queued ones', () => {
  const src: ReaderRefreshSources = {
    readerClaims: [
      { jobId: 'j1', documentId: 'd1' },
      { jobId: 'j1', documentId: 'd1' },
      { jobId: 'j2', documentId: 'd2' },
      { jobId: 'j3', documentId: 'd3' },
    ],
    jobs: [
      { id: 'j1', editionKey: 'fest/2025', input: { eventName: 'Fest old', year: 2025 }, createdAt: '2025-01-01' },
      { id: 'j2', editionKey: 'fest/2025', input: { eventName: 'Fest', year: 2025, pasted: { url: 'https://x', text: 'x' }, notes: 'n' }, createdAt: '2025-02-01' },
      { id: 'j3', editionKey: 'other/2024', input: { eventName: 'Other', year: 2024 }, createdAt: '2025-01-01' },
    ],
    emptyEditions: [
      { id: 'e1', key: 'empty/2026', name: 'Empty', year: 2026, venue: 'Hall' },
      { id: 'e2', key: 'fest/2025', name: 'Fest', year: 2025 },
    ],
    refreshJobs: [{ id: 'r1', editionKey: 'other/2024', status: 'no_data', mode: 'reread' }],
    deepSearches: [{ kind: 'edition', id: 'e9', name: 'Deep' }],
  };
  const plan = planReaderRefresh(src);
  assert.deepEqual(plan.counts, { reread: 2, empty: 1, pages: 3 });
  assert.deepEqual(plan.targets.map((t) => `${t.mode}:${t.editionKey}`), ['reread:fest/2025', 'empty:empty/2026']);
  const fest = plan.targets[0];
  assert.deepEqual(fest.documentIds, ['d1', 'd2']);
  // The newest lookup's input, without the paste or notes.
  assert.deepEqual(fest.input, { eventName: 'Fest', year: 2025 });
  assert.deepEqual(plan.targets[1].input, { eventName: 'Empty', year: 2026, venue: 'Hall' });
  assert.equal(plan.progress.reread.no_data, 1);
  assert.equal(plan.deepSearches.length, 1);
  assert.ok(REFRESH_BATCH * 2 + 12 <= 45, 'a batch stays under SUBREQUEST_LIMIT');
});

test('refreshJob: a re-read starts at extract with the stored pages and never searches', () => {
  const j = refreshJob({ mode: 'reread', editionKey: 'fest/2025', input: { eventName: 'Fest', year: 2025 }, documentIds: ['d1'] }, NOW);
  assert.equal(j.stage, 'extract');
  assert.deepEqual(j.pendingExtraction, ['d1']);
  assert.equal(j.discoveryDone, true);
  assert.equal(j.input.readerRefresh, 'reread');
  const e = refreshJob({ mode: 'empty', editionKey: 'x/2026', input: { eventName: 'X', year: 2026 }, documentIds: [] }, NOW);
  assert.equal(e.stage, 'collect');
  assert.equal(e.input.readerRefresh, 'empty');
});

test('re-read with Muse: new acts go to review with every existing act kept; format quotes are stored', async () => {
  const { store, docIds } = await verifiedEdition();
  const { deps: d, calls } = deps(store, 'muse', (p) => [`Act${p}A`, `Act${p}B`], [
    { value: 'Camping festival', quote: 'Camping festival' },
    { value: '21+', quote: '21+ only' },
    { value: 'Boat party', quote: 'on a boat' }, // not on the page: dropped
    { value: 'Wedding', quote: 'LINEUP' }, // not on the list: dropped
  ]);
  const job = refreshJob({ mode: 'reread', editionKey: 'fest/2025', input: { eventName: 'Fest', year: 2025, startDate: '2025-06-01' }, documentIds: docIds }, NOW);
  await store.createJob(job);
  const done = (await runJob(d, job.id))!;
  assert.equal(calls.performers, 2);
  assert.equal(calls.formats, 2);
  assert.equal(done.status, 'needs_review');
  assert.deepEqual(done.candidate!.performers.map((p) => p.name).sort(), ['Act0A', 'Act0B', 'Act1A', 'Act1B']);
  assert.deepEqual([...new Set(done.input.formatQuotes!.map((f) => f.value))].sort(), ['21+', 'Camping festival']);
  assert.ok(done.input.formatQuotes!.every((f) => f.sourceUrl.startsWith('https://fest.example/')));
});

test('re-read with Muse that finds nothing new ends quietly, with no review', async () => {
  const { store, docIds } = await verifiedEdition();
  const { deps: d } = deps(store, 'muse', (p) => [`Act${p}A`]);
  const job = refreshJob({ mode: 'reread', editionKey: 'fest/2025', input: { eventName: 'Fest', year: 2025, startDate: '2025-06-01' }, documentIds: docIds }, NOW);
  await store.createJob(job);
  const done = (await runJob(d, job.id))!;
  assert.equal(done.status, 'no_data');
  assert.ok(done.log.some((l) => /no new acts/.test(l.message)));
});

test('a refresh job never reads with another model (after the free week its pages are dropped)', async () => {
  const { store, docIds } = await verifiedEdition();
  const { deps: d, calls } = deps(store, 'gemini', (p) => [`Act${p}A`, `Act${p}B`]);
  const job = refreshJob({ mode: 'reread', editionKey: 'fest/2025', input: { eventName: 'Fest', year: 2025, startDate: '2025-06-01' }, documentIds: docIds }, NOW);
  await store.createJob(job);
  const done = (await runJob(d, job.id))!;
  assert.equal(calls.performers, 0);
  assert.notEqual(done.status, 'needs_review');
  assert.ok(done.log.some((l) => /free week is over/.test(l.message)));
});

test('format quotes: only listed values whose quote is on the page, once each', () => {
  const kept = keepFormatQuotes(
    [
      { value: 'Festival', quote: 'a music FESTIVAL' },
      { value: 'Festival', quote: 'a music festival' },
      { value: 'No phones', quote: 'phones are banned' },
      { value: 'Rave', quote: 'a music festival' },
    ],
    'Welcome to a music festival in the desert.',
    'https://x.example',
  );
  assert.deepEqual(kept, [{ value: 'Festival', quote: 'a music FESTIVAL', sourceUrl: 'https://x.example' }]);
});

test('store: readerRefreshSources finds the AI-read edition and its refresh jobs', async () => {
  const { store, docIds } = await verifiedEdition();
  const before = planReaderRefresh(await store.readerRefreshSources());
  assert.equal(before.counts.reread, 1);
  assert.deepEqual(before.targets[0].documentIds.sort(), [...docIds].sort());
  await store.createJob(refreshJob(before.targets[0], NOW));
  const after = planReaderRefresh(await store.readerRefreshSources());
  assert.equal(after.targets.length, 0);
  assert.equal(after.progress.reread.queued, 1);
});
