// Production-sized request budget for the festivals and tour saves (docs/specs/import-request-budget.md).
// Workers Free allows 50 subrequests and about 10 ms CPU per request; the app's guard stops at SUBREQUEST_LIMIT (45).
// The in-memory stores have no such limit, so this wraps one: every store call costs one subrequest, and a list
// costs one per Supabase page of 1,000 rows, as supabaseStore pages them.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { createMemoryBrandStore, type BrandStore } from '../src/server/brands/store.ts';
import { createMemoryFestivalImportStore } from '../src/server/festivals/store.ts';
import { commitFestivalsChunk } from '../src/server/festivals/commit.ts';
import { artistMatchesOf, saveCatalogFor } from '../src/server/tours/dryRun.ts';
import { currentBudget, makeBudget, runWithBudget, BudgetExhausted } from '../src/server/lineup/budget.ts';

const PROD = { artists: 2500, aliases: 570, series: 180 };
const PAGE = 1000;

function brandStoreOver(): BrandStore {
  const inner = createMemoryBrandStore();
  const links = new Map<string, string | null>();
  return {
    ...inner,
    async listSeriesLinks() { return [...links].map(([slug, brandId]) => ({ slug, brandId })); },
    async moveSeries(slugs, brandId) { for (const s of slugs) links.set(s, brandId); },
  };
}

// Charges the current budget like supabaseStore would: one call, plus one per extra page of a list.
function charged<T extends object>(target: T, calls: string[]): T {
  return new Proxy(target, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      if (typeof v !== 'function') return v;
      return async (...a: unknown[]) => {
        currentBudget()?.take(1);
        calls.push(String(p));
        const out = await (v as (...x: unknown[]) => unknown).apply(t, a);
        const rows = Array.isArray(out) ? out.length : out && typeof out === 'object' && !(out instanceof Map) ? Object.keys(out).length : 0;
        const extra = Math.max(0, Math.ceil(rows / PAGE) - 1);
        if (extra) currentBudget()?.take(extra);
        return out;
      };
    },
  });
}

async function seededStore() {
  const fs = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'import-budget-')));
  const artists = Array.from({ length: PROD.artists }, (_, i) => ({ key: `artist ${i}`, name: `Artist ${i}` }));
  await fs.ensureArtists(artists as any);
  const aliases: Record<string, string> = {};
  for (let i = 0; i < PROD.aliases; i++) aliases[`alias ${i}`] = `Artist ${i}`;
  await fs.putAliases(aliases);
  for (let i = 0; i < PROD.series; i++) {
    const n = String(i).padStart(3, '0');
    await fs.upsertSeries({ slug: `fest-${n}`, name: `Festival ${n}`, kind: 'festival' });
  }
  return fs;
}

const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer';
const FILE = [HEADER, 'Nova Fest,,Artist 7,2027-05-01,2027-05-02,Nova Park,Los Angeles,CA,US,Nova,Nova Events'].join('\n');

test('one festivals save row stays inside the request budget on an archive the size of production', async () => {
  const fs = await seededStore();
  const calls: string[] = [];
  const budget = makeBudget();
  budget.limit = 45;
  let n = 0;
  const cpuStart = process.cpuUsage();
  let err: unknown = null;
  let summary: Awaited<ReturnType<typeof commitFestivalsChunk>> | null = null;
  try {
    summary = await runWithBudget(budget, () =>
      commitFestivalsChunk({
        store: charged(fs as unknown as LineupStore, calls),
        brands: charged(brandStoreOver(), calls),
        log: createMemoryFestivalImportStore({ newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` }),
        actor: 'owner:test',
        batchId: null,
        filename: 'la.csv',
        csv: FILE,
        lines: [2],
        decisions: {},
        now: '2026-12-09T08:00:00.000Z',
        newId: () => 'brand-1',
      }),
    );
  } catch (e) { err = e; }
  const cpu = process.cpuUsage(cpuStart);
  console.log(`festivals one row: ${budget.used} subrequests, ${Math.round((cpu.user + cpu.system) / 1000)} ms CPU, calls: ${calls.join(' ')}`);
  assert.ok(!(err instanceof BudgetExhausted), String(err));
  if (err) throw err;
  // 24 on 2026-12-09 after the one-row save (#1464). Slices 66.3 and 66.4 lower this.
  assert.ok(budget.used <= 30, `${budget.used} subrequests for one row`);
  assert.ok(!calls.includes('listEvents'), 'no read of every event');
  // 66.3: only the artists the row names, never the whole catalog; the typed headliner still maps to its artist.
  assert.ok(!calls.includes('listArtists'), 'no read of every artist');
  assert.equal(summary?.counts.artistsCreated, 0);
});

test('saveCatalogFor reads only the named artists and follows aliases', async () => {
  const fs = await seededStore();
  const calls: string[] = [];
  const catalog = await saveCatalogFor(charged(fs as unknown as LineupStore, calls), ['Artist 3', 'Alias 9', 'Someone New']);
  assert.deepEqual(catalog.artists.map((a) => a.key).sort(), ['artist 3', 'artist 9']);
  assert.equal(catalog.artistsTargeted, true);
  assert.ok(!calls.includes('listArtists'));
  assert.deepEqual(artistMatchesOf('alias 9', catalog), ['artist 9']);
  assert.deepEqual(artistMatchesOf('Someone New', catalog), []);
});
