// Egress reduction tests: slim lookup_jobs projections (no candidate JSONB on bulk/cron reads)
// and header-only edition read/write methods that never touch the performances table.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { EditionHeader, LookupJob, ReviewQueueItem } from '../src/server/lineup/types.ts';
import { acceptFormatSuggestion } from '../src/server/events/formatImport.ts';
import { confirmLookup } from '../src/server/lineup/learning.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const NOW = new Date('2026-12-15T12:00:00Z');

function recordingDb() {
  const fake = fakeSupabase();
  const calls: Array<{ table: string; op: string; arg?: unknown }> = [];
  const baseFrom = (fake.db as any).from.bind(fake.db);
  (fake.db as any).from = (table: string) => {
    const q = baseFrom(table);
    return new Proxy(q, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        if (typeof val === 'function' && ['select', 'update', 'upsert', 'insert', 'delete'].includes(String(prop))) {
          return (...args: unknown[]) => {
            calls.push({ table, op: String(prop), arg: args[0] });
            return val.apply(target, args);
          };
        }
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  };
  return { fake, calls };
}

test('getJobSummaries avoids selecting candidate for non-needs_review jobs and counts acts for needs_review', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-confirmed',
      kind: 'lineup',
      edition_key: 'a/2026',
      status: 'confirmed',
      stage: 'done',
      event_id: 'ev-1',
      candidate: { performers: [{ name: 'Act A' }, { name: 'Act B' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-review',
      kind: 'lineup',
      edition_key: 'b/2026',
      status: 'needs_review',
      stage: 'done',
      event_id: 'ev-2',
      candidate: { performers: [{ name: 'Act 1' }, { name: 'Act 2' }, { name: 'Act 3' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-waiting',
      kind: 'lineup',
      edition_key: 'c/2026',
      status: 'waiting_quota',
      stage: 'extract',
      event_id: 'ev-3',
      waiting_reason: 'gemini_daily_limit',
      next_attempt_at: '2026-12-16T00:00:00Z',
      candidate: null,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);

  // Only confirmed + waiting: candidate should NEVER be selected.
  const noReview = await store.getJobSummaries(['j-confirmed', 'j-waiting']);
  assert.equal(noReview.length, 2);
  assert.deepEqual(
    calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => c.arg),
    ['id, event_id, status, waiting_reason, next_attempt_at'],
  );
  assert.equal(noReview.find((j) => j.id === 'j-confirmed')!.actCount, 0);
  assert.equal(noReview.find((j) => j.id === 'j-waiting')!.waitingReason, 'gemini_daily_limit');

  // Including a needs_review job: candidate is fetched only for that row to compute actCount.
  calls.length = 0;
  const withReview = await store.getJobSummaries(['j-confirmed', 'j-review']);
  assert.equal(withReview.find((j) => j.id === 'j-review')!.actCount, 3);
  assert.equal(withReview.find((j) => j.id === 'j-confirmed')!.actCount, 0);
  assert.deepEqual(
    calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => c.arg),
    ['id, event_id, status, waiting_reason, next_attempt_at', 'id, candidate'],
  );
});

test('dueJobs and non-lineup findJobs never select candidate', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-due',
      kind: 'lineup',
      edition_key: 'a/2026',
      status: 'queued',
      stage: 'collect',
      attempts: 0,
      discovery_done: false,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-art',
      kind: 'resolve_artists',
      edition_key: 'a/2026',
      status: 'failed',
      stage: 'done',
      attempts: 1,
      discovery_done: true,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const due = await store.dueJobs(NOW, 5);
  assert.ok(due.some((j) => j.id === 'j-due'));

  const art = await store.findJobs({ kind: 'resolve_artists', statuses: ['failed'], limit: 10 });
  assert.equal(art.length, 1);

  const selects = calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => String(c.arg));
  assert.equal(selects.length, 2);
  for (const sel of selects) {
    assert.ok(sel !== '*' && !sel.includes('candidate'), `unexpected candidate select: ${sel}`);
  }
});

test('closeStaleReviewJobs clears candidate when marking stale review jobs confirmed', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-stale',
      kind: 'lineup',
      edition_id: 'ed-1',
      edition_key: 'fest/2026',
      event_id: null,
      status: 'needs_review',
      stage: 'done',
      candidate: { performers: [{ name: 'Huge Lineup' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const closed = await store.closeStaleReviewJobs('ed-1', 'fest/2026', NOW.toISOString());
  assert.equal(closed, 1);
  const upd = calls.find((c) => c.table === 'lookup_jobs' && c.op === 'update');
  assert.ok(upd, 'expected update on lookup_jobs');
  assert.equal((upd.arg as Record<string, unknown>).candidate, null);
});

test('getEditionHeader and updateEditionHeader never touch performances', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('event_editions', [
    {
      id: 'ed-1',
      key: 'fest/2026',
      year: 2026,
      name: 'Fest 2026',
      status: 'verified',
      has_lineup: true,
      format: null,
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('performances', [
    {
      edition_id: 'ed-1',
      artist_key: 'act-a',
      name: 'Act A',
      days: [],
      stages: [],
      status: 'billed',
      confidence: 1,
      sources: [],
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const header = await store.getEditionHeader('ed-1');
  assert.ok(header);
  assert.equal(header.name, 'Fest 2026');

  const updated: EditionHeader = { ...header, format: 'festival', updatedAt: '2026-12-15T13:00:00Z' };
  await store.updateEditionHeader(updated);

  assert.equal(
    calls.filter((c) => c.table === 'performances').length,
    0,
    'header-only read/write must not touch performances',
  );
  assert.equal(fake.tables.get('performances')!.length, 1, 'existing performances remain intact');
  assert.equal(fake.tables.get('event_editions')![0].format, 'festival');
});

test('acceptFormatSuggestion uses header-only writeEdition without reading or rewriting performances', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('event_editions', [
    {
      id: 'ed-fmt-1',
      key: 'club/2026-05-01',
      year: 2026,
      name: 'Club Night',
      start_date: '2026-05-01',
      status: 'verified',
      has_lineup: true,
      format: null,
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('performances', [
    {
      edition_id: 'ed-fmt-1',
      artist_key: 'dj-x',
      name: 'DJ X',
      days: [],
      stages: [],
      status: 'billed',
      confidence: 1,
      sources: [],
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const item: ReviewQueueItem = {
    id: 'rq-1',
    kind: 'format_suggestion',
    status: 'open',
    editionId: 'ed-fmt-1',
    payload: { format: 'club_night', by: 'quote', quote: 'Club night doors 10pm', url: 'https://example.com' },
    createdAt: NOW.toISOString(),
  };

  const result = await acceptFormatSuggestion(store, item);
  assert.equal(result.edition.format, 'club_night');
  assert.equal(calls.filter((c) => c.table === 'performances').length, 0, 'must not touch performances');
  assert.equal(fake.tables.get('performances')!.length, 1);
  const changes = fake.tables.get('edition_changes') ?? [];
  assert.equal(changes.length, 1);
  assert.equal(changes[0].after.format, 'club_night');
  assert.equal('performanceCount' in changes[0].after, false, 'header-only diff must not record bogus performanceCount');
});

test('confirmLookup clears job.candidate once the confirmed edition is persisted', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'egress-confirm-')));
  const job: LookupJob = {
    id: 'job-confirm-1',
    kind: 'lineup',
    editionKey: 'test-show/2026-06-01',
    status: 'needs_review',
    stage: 'done',
    input: { eventName: 'Test Show', year: 2026, startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US' },
    attempts: 1,
    pendingExtraction: [],
    discoveryDone: true,
    facts: {},
    candidate: {
      editionKey: 'test-show/2026-06-01',
      cached: false,
      facts: { name: 'Test Show', startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US', sources: {} },
      performers: [
        {
          key: 'act-one',
          name: 'Act One',
          days: [],
          stages: [],
          status: 'billed',
          confidence: 0.9,
          flagged: false,
          sources: [{ sourceType: 'promoter', sourceUrl: 'https://example.com', quotedSpan: 'Act One', evidence: 'billed', extractor: 'test' }],
        },
      ],
      droppedCount: 0,
    },
    log: [],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
  await store.createJob(job);

  await confirmLookup(store, job, {
    facts: { name: 'Test Show', startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US' },
    performers: [{ key: 'act-one', name: 'Act One', accepted: true, seen: true }],
  });

  const saved = await store.getJob('job-confirm-1');
  assert.equal(saved?.status, 'confirmed');
  assert.ok(saved?.editionId, 'editionId should be set');
  assert.equal(saved?.candidate, undefined, 'candidate JSONB should be cleared after confirmation');
});

test('bytesRead guardrail: 100 confirmed jobs with 40 KB candidates stay under 20 KB via getJobSummaries', async () => {
  const { fake } = recordingDb();
  const bigCandidate = {
    performers: Array.from({ length: 120 }, (_, i) => ({
      name: `Artist Name ${i}`,
      sources: [{ url: 'https://example.com/lineup', quote: 'x'.repeat(250) }],
    })),
  };
  const ids = Array.from({ length: 100 }, (_, i) => `job-${i}`);
  fake.seed(
    'lookup_jobs',
    ids.map((id) => ({
      id,
      kind: 'lineup',
      edition_key: `ed/${id}`,
      status: 'confirmed',
      stage: 'done',
      event_id: `ev-${id}`,
      candidate: bigCandidate,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  const summaries = await store.getJobSummaries(ids);
  assert.equal(summaries.length, 100);
  // Full SELECT * would transfer ~4 MB; projected summary stays well under 20 KB.
  assert.ok(fake.bytesRead.n < 20_000, `expected <20 KB egress, read ${fake.bytesRead.n} bytes`);
});

test('guardrail: supabaseStore does not add new SELECT * queries on lookup_jobs or source_documents', async () => {
  const src = await readFile(path.resolve('src/server/lineup/store/supabaseStore.ts'), 'utf8');
  const jobSelectStars = [...src.matchAll(/lookup_jobs'\)\.select\('\*'\)/g)];
  // Allowed existing single-row / explicit callers: getJob, listJobs, getJobs (3 total; listCanonicalJobs now projects).
  assert.ok(
    jobSelectStars.length <= 3,
    `expected at most 3 lookup_jobs.select('*') occurrences in supabaseStore.ts, found ${jobSelectStars.length}`,
  );
  const docSelectStars = [...src.matchAll(/source_documents'\)\.select\('\*'\)/g)];
  // Allowed only in single-row getDocument(id) (1 total).
  assert.ok(
    docSelectStars.length <= 1,
    `expected at most 1 source_documents.select('*') occurrence in supabaseStore.ts, found ${docSelectStars.length}`,
  );
});

test('guardrail: no new full-table list().find/filter anti-patterns added in src/server/', async () => {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) await walk(p);
      else if (/\.ts$/.test(d.name)) files.push(p);
    }
  };
  await walk(path.resolve('src/server'));

  let reviewListFinds = 0;
  let genreListFilters = 0;
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    reviewListFinds += [...text.matchAll(/listReviewItems\([^)]*\)\)\.find\(/g)].length;
    genreListFilters += [...text.matchAll(/listArtistGenres\(\)\)\.filter\(/g)].length;
  }

  // Ratchet ceilings: tighten toward 0 as existing callers move to PK / .in() SQL queries.
  assert.ok(
    reviewListFinds <= 8,
    `new listReviewItems().find() added (${reviewListFinds} > 8); query by ID in SQL instead`,
  );
  assert.ok(
    genreListFilters <= 3,
    `new listArtistGenres().filter() added (${genreListFilters} > 3); use listArtistGenresByKeys(keys) instead`,
  );
});

test('getReviewItem reads a single row by primary key instead of scanning review_queue', async () => {
  const { fake } = recordingDb();
  fake.seed(
    'review_queue',
    Array.from({ length: 300 }, (_, i) => ({
      id: `rq-${i}`,
      kind: 'format_suggestion',
      edition_id: `ed-${i}`,
      payload: { format: 'club_night', quote: 'x'.repeat(300) },
      status: 'open',
      created_at: NOW.toISOString(),
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  const item = await store.getReviewItem('rq-42');
  assert.equal(item?.id, 'rq-42');
  assert.equal(fake.rowsRead.n, 1, 'should read exactly 1 row');
  assert.ok(fake.bytesRead.n < 1_000, `expected <1 KB, read ${fake.bytesRead.n} bytes`);
});

test('listCanonicalJobs omits candidate, resolveArtistKey and listImportsByEvent read targeted rows only', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'cj-1',
      kind: 'lineup',
      edition_key: 'f/2026',
      status: 'needs_review',
      stage: 'done',
      event_id: null,
      candidate: { performers: Array.from({ length: 100 }, (_, i) => ({ name: `Act ${i}` })) },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('artist_aliases', [{ alias_normalized: 'fred again', canonical_name: 'Fred again..' }]);
  fake.seed(
    'canonical_artists',
    Array.from({ length: 500 }, (_, i) => ({ key: i === 0 ? 'fred again' : `artist ${i}`, name: i === 0 ? 'Fred again..' : `Artist ${i}` })),
  );
  fake.seed(
    'email_imports',
    Array.from({ length: 200 }, (_, i) => ({
      id: `imp-${i}`,
      status: 'added',
      data: { id: `imp-${i}`, eventId: `ev-${i}`, status: 'added', seller: 'Ticketmaster', updatedAt: NOW.toISOString() },
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  await store.listCanonicalJobs(30);
  const jobSelect = calls.find((c) => c.table === 'lookup_jobs' && c.op === 'select');
  assert.ok(jobSelect && String(jobSelect.arg) !== '*' && !String(jobSelect.arg).includes('candidate'));

  fake.rowsRead.n = 0;
  const resolved = await store.resolveArtistKey('fred again');
  assert.equal(resolved, 'fred again');
  assert.ok(fake.rowsRead.n <= 2, `expected <= 2 rows read, got ${fake.rowsRead.n}`);

  fake.rowsRead.n = 0;
  const imports = await store.listImportsByEvent('ev-42');
  assert.equal(imports.length, 1);
  assert.equal(imports[0].eventId, 'ev-42');
  assert.equal(fake.rowsRead.n, 1, 'should read only the matching import row');
});

