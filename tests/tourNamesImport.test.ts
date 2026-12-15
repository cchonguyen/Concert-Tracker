import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { applyTourList, parseTourList, previewTourList } from '../src/server/entities/tourNamesImport.ts';
import { makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(join(tmpdir(), 'tourlist-')));
const ed = (id: string, extra: Partial<Edition> = {}): Edition => ({
  id,
  key: `night-${id}/2025`,
  year: 2025,
  name: `Night ${id}`,
  startDate: '2025-09-05',
  status: 'verified',
  performances: [],
  updatedAt: '2025-01-01T00:00:00.000Z',
  ...extra,
});
const save = (s: FileLineupStore, e: Edition) => writeEdition(s, { edition: e, actor: 'test', reason: 'test' });
const HEAD = 'edition_id,artist,tour_name,source_url,quote';
const NINA_URL = 'https://example.com/ninajirachi-tour';
const NINA_QUOTE = '"Ninajirachi announces the I Love My Computer... And It Loves Me tour"';

async function seed() {
  const s = await fresh();
  await s.upsertSeries({ slug: 'i-love-my-computer', name: 'I Love My Computer and It Loves Me', brand: 'I Love My Computer and It Loves Me', kind: 'tour' });
  await s.upsertSeries({ slug: 'nora-en-pure', name: 'Nora En Pure', kind: 'tour' });
  await save(s, ed('a', { seriesSlug: 'i-love-my-computer', name: 'Ninajirachi at Monarch', venue: 'Monarch', city: 'San Francisco' }));
  await save(s, ed('n1', { seriesSlug: 'nora-en-pure', name: 'Nora En Pure', venue: 'Q', city: 'Seattle', startDate: '2024-02-02' }));
  await save(s, ed('n2', { seriesSlug: 'nora-en-pure', name: 'Nora En Pure', venue: 'Roseland', city: 'Portland', startDate: '2026-01-24' }));
  return s;
}

test('rows need a link and a quote that holds the tour name word for word', () => {
  const p = parseTourList([
    HEAD,
    `a,Ninajirachi,I Love My Computer... And It Loves Me,${NINA_URL},${NINA_QUOTE}`,
    'b,Ninajirachi,Made Up Tour,https://example.com,"nothing here"',
    'c,Ninajirachi,Some Tour,,"Some Tour"',
    `a,Ninajirachi,I Love My Computer... And It Loves Me,${NINA_URL},${NINA_QUOTE}`,
  ].join('\n'));
  assert.equal(p.rows.length, 1);
  assert.deepEqual(p.refused.map((r) => r.line), [3, 4, 5]);
  assert.match(parseTourList('edition_id,tour_name\n').error ?? '', /artist, source_url, quote/);
});

test('the preview respells an existing tour series, makes a new one, and lists a series left empty', async () => {
  const s = await seed();
  const p = await previewTourList(s, [
    HEAD,
    `a,Ninajirachi,I Love My Computer... And It Loves Me,${NINA_URL},${NINA_QUOTE}`,
    'n1,Nora En Pure,Sketching Nature Tour,https://example.com/nep,"the Sketching Nature Tour hits Seattle"',
    'n2,Nora En Pure,Purified Tour,https://example.com/nep2,"Purified Tour 2026"',
  ].join('\n'));
  assert.equal(p.groups.length, 3);
  const nina = p.groups.find((g) => g.artist === 'Ninajirachi')!;
  assert.equal(nina.seriesSlug, 'i-love-my-computer');
  assert.equal(nina.isNew, false);
  assert.deepEqual(nina.rename, { from: 'I Love My Computer and It Loves Me', to: 'Ninajirachi: I Love My Computer... And It Loves Me' });
  assert.equal(nina.nights[0].to, 'I Love My Computer... And It Loves Me – San Francisco');
  const sketch = p.groups.find((g) => g.tour === 'Sketching Nature Tour')!;
  assert.equal(sketch.isNew, true);
  assert.equal(sketch.nights[0].fromSeries, 'Nora En Pure');
  assert.deepEqual(p.emptied.map((e) => e.slug), ['nora-en-pure']);
});

test('apply moves and renames nights, logged and undoable, and a repeat changes nothing', async () => {
  const s = await seed();
  const csv = [HEAD, 'n1,Nora En Pure,Sketching Nature Tour,https://example.com/nep,"the Sketching Nature Tour hits Seattle"'].join('\n');
  const r = await applyTourList(s, csv);
  assert.equal(r.moved.length, 1);
  assert.deepEqual(r.leftLines, []);
  const moved = await s.getEdition('n1');
  assert.equal(moved?.name, 'Sketching Nature Tour – Seattle');
  const series = await s.getSeries(moved!.seriesSlug!);
  assert.equal(series?.name, 'Nora En Pure: Sketching Nature Tour');
  assert.equal(series?.brand, 'Nora En Pure');
  assert.equal(series?.qualifier, 'Sketching Nature Tour');
  assert.equal((await applyTourList(s, csv)).moved.length, 0);
  await undoEditionChange(s, 'n1', r.moved[0].changeId!, 'owner:test');
  const back = await s.getEdition('n1');
  assert.equal(back?.seriesSlug, 'nora-en-pure');
  assert.equal(back?.name, 'Nora En Pure');
});

test('a short budget hands the lines back to send again', async () => {
  const s = await seed();
  const budget = makeBudget();
  budget.used = budget.limit - budget.reserve - 4;
  const csv = [HEAD, 'n1,Nora En Pure,Sketching Nature Tour,https://example.com/nep,"Sketching Nature Tour"'].join('\n');
  const r = await runWithBudget(budget, () => applyTourList(s, csv));
  assert.deepEqual(r.leftLines, [2]);
  assert.equal(r.moved.length, 0);
});
