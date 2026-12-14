// Production-sized budget test for "Check email" (scanStep). Gmail calls are subrequests like any fetch: a first
// check of a big inbox lists up to 5 pages per seller (10 searches), past the 50-a-request Workers Free cap.
// Each step must stay inside 45, leaving later searches for the next call, and still cover every seller.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inWorkerBudget } from './helpers/fakeSupabase.ts';
import { currentBudget } from '../src/server/lineup/budget.ts';
import type { GmailApi, GmailMessage } from '../src/server/events/email/gmail.ts';
import { READERS } from '../src/server/events/email/imports.ts';
import { GMAIL_SETTING, SCAN_SETTING, scanStep, type ScanSetting } from '../src/server/events/email/scan.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';

const NOW = new Date('2026-12-14T12:00:00Z');

// Every store call costs one subrequest, as on Supabase.
function charged(store: LineupStore): LineupStore {
  return new Proxy(store, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        currentBudget()?.take(1);
        return (v as Function).apply(t, a);
      };
    },
  });
}

test('a first email check of a big inbox stays inside 45 subrequests a call and still searches every seller', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'scan-budget-')));
  await store.putSetting(GMAIL_SETTING, { refreshToken: 'r', connectedAt: NOW.toISOString() });
  const searched = new Set<string>();
  // Each search returns 450 ids over 5 pages of 100, all newsletters the readers skip.
  const gmail: GmailApi = {
    authUrl: () => '',
    connect: async () => ({ refreshToken: 'r' }),
    listIds: async (_t, query) => {
      searched.add(query.split(' after:')[0]);
      currentBudget()?.take(5);
      return Array.from({ length: 450 }, (_, i) => `${query.length}-${query.slice(6, 14)}-${i}`);
    },
    getMessage: async (_t, id): Promise<GmailMessage> => {
      currentBudget()?.take(1);
      return { id, link: '', from: 'News <hello@dice.fm>', subject: 'This week', sentAt: NOW.toISOString(), receivedAt: NOW.getTime(), text: 'Shows we think you will like' };
    },
  };
  let worst = 0;
  for (let call = 0; call < 3; call++) {
    const run = await inWorkerBudget(() => scanStep(charged(store), gmail, NOW));
    assert.equal(run.error, undefined, String(run.error));
    worst = Math.max(worst, run.used);
    assert.ok(run.value!.remaining > 0);
  }
  assert.ok(worst <= 45, `worst call used ${worst}`);
  // Drain the queue quickly: the unsearched sellers must be searched once the listed ids are read.
  const state = (await store.getSetting<ScanSetting>(SCAN_SETTING))!;
  for (const t of state.queue!) t.ids = t.ids.slice(0, 0);
  await store.putSetting(SCAN_SETTING, state);
  for (let call = 0; call < 6 && searched.size < READERS.length + 1; call++) {
    const run = await inWorkerBudget(() => scanStep(charged(store), gmail, NOW));
    assert.equal(run.error, undefined, String(run.error));
    assert.ok(run.used <= 45, `used ${run.used}`);
    const s = (await store.getSetting<ScanSetting>(SCAN_SETTING))!;
    for (const t of s.queue!) t.ids = [];
    await store.putSetting(SCAN_SETTING, s);
  }
  assert.equal(searched.size, READERS.length + 1, 'every seller and forwards searched');
});
