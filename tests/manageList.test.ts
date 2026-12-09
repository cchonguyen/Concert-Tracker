import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SIZE,
  clampPage,
  filterItems,
  foldName,
  groupByLetter,
  letterOf,
  letterPages,
  pageCount,
  pageNumbers,
  pageSlice,
  rangeLabel,
  sortItems,
  type ListItem,
} from '../src/services/manageList.ts';

const item = (id: string, name: string, extra: Partial<ListItem> = {}): ListItem => ({ id, name, ...extra });

test('PAGE_SIZE is 50', () => {
  assert.equal(PAGE_SIZE, 50);
});

test('foldName strips diacritics, lowercases, trims and collapses spaces', () => {
  assert.equal(foldName('  Rüfüs   Du  Sol '), 'rufus du sol');
  assert.equal(foldName('Ébène'), 'ebene');
});

test('filterItems matches folded names', () => {
  const items = [item('1', 'Rüfüs Du Sol'), item('2', 'Bicep')];
  assert.deepEqual(filterItems(items, 'rufus').map((i) => i.id), ['1']);
});

test('filterItems matches extra strings such as AKAs', () => {
  const items = [item('1', 'Bicep'), item('2', 'Boris Brejcha')];
  const aka = (i: ListItem) => (i.id === '1' ? ['Bicep Georgio', null] : [undefined]);
  assert.deepEqual(filterItems(items, 'georgio', aka).map((i) => i.id), ['1']);
  assert.deepEqual(filterItems(items, 'georgio').map((i) => i.id), []);
});

test('filterItems returns the same array for a blank query', () => {
  const items = [item('1', 'Bicep')];
  assert.equal(filterItems(items, '   '), items);
  assert.equal(filterItems(items, ''), items);
});

test('sortItems az and za sort by name', () => {
  const items = [item('b', 'Bicep'), item('a', 'Aphex'), item('c', 'Carl Cox')];
  assert.deepEqual(sortItems(items, 'az').map((i) => i.id), ['a', 'b', 'c']);
  assert.deepEqual(sortItems(items, 'za').map((i) => i.id), ['c', 'b', 'a']);
});

test('sortItems returns a new array and leaves the input alone', () => {
  const items = [item('b', 'Bicep'), item('a', 'Aphex')];
  const sorted = sortItems(items, 'az');
  assert.notEqual(sorted, items);
  assert.deepEqual(items.map((i) => i.id), ['b', 'a']);
});

test('sortItems az uses numeric collation', () => {
  const items = [item('10', 'Track 10'), item('2', 'Track 2')];
  assert.deepEqual(sortItems(items, 'az').map((i) => i.id), ['2', '10']);
});

test('sortItems count sorts descending, missing counts as 0, ties by name', () => {
  const items = [
    item('none', 'Zed'),
    item('x', 'Xavier', { count: 3 }),
    item('b', 'Bicep', { count: 3 }),
    item('top', 'Top', { count: 9 }),
  ];
  assert.deepEqual(sortItems(items, 'count').map((i) => i.id), ['top', 'b', 'x', 'none']);
});

test('sortItems recent sorts newest first, missing last, ties by name', () => {
  const items = [
    item('nodate', 'Aaa', { updatedAt: null }),
    item('old', 'Old', { updatedAt: '2025-01-01T00:00:00Z' }),
    item('tieb', 'Bravo', { updatedAt: '2026-06-01T00:00:00Z' }),
    item('tiea', 'Alpha', { updatedAt: '2026-06-01T00:00:00Z' }),
    item('new', 'New', { updatedAt: '2026-12-01T00:00:00Z' }),
    item('blank', 'Blank'),
  ];
  assert.deepEqual(sortItems(items, 'recent').map((i) => i.id), ['new', 'tiea', 'tieb', 'old', 'nodate', 'blank']);
});

test('letterOf maps names to A to Z or #', () => {
  assert.equal(letterOf('Ébène'), 'E');
  assert.equal(letterOf('2manydjs'), '#');
  assert.equal(letterOf('  bicep'), 'B');
  assert.equal(letterOf('Zed'), 'Z');
  assert.equal(letterOf(''), '#');
  assert.equal(letterOf('!!!'), '#');
});

test('groupByLetter groups consecutive items with the same letter and keeps order', () => {
  const items = [item('1', 'Aaa'), item('2', 'Abc'), item('3', 'Bee'), item('4', '#tag'), item('5', 'Ace')];
  const groups = groupByLetter(items);
  assert.deepEqual(
    groups.map((g) => [g.letter, g.items.map((i) => i.id)]),
    [
      ['A', ['1', '2']],
      ['B', ['3']],
      ['#', ['4']],
      ['A', ['5']],
    ],
  );
});

test('groupByLetter works on descending order', () => {
  const items = [item('z', 'Zed'), item('y', 'Yak'), item('b', 'Bee'), item('a', 'Ace')];
  assert.deepEqual(groupByLetter(items).map((g) => g.letter), ['Z', 'Y', 'B', 'A']);
});

test('pageCount has at least one page', () => {
  assert.equal(pageCount(0), 1);
  assert.equal(pageCount(1), 1);
  assert.equal(pageCount(50), 1);
  assert.equal(pageCount(51), 2);
  assert.equal(pageCount(2512), 51);
  assert.equal(pageCount(0, 10), 1);
});

test('clampPage keeps the page in range', () => {
  assert.equal(clampPage(5, 0), 1);
  assert.equal(clampPage(0, 120), 1);
  assert.equal(clampPage(-3, 120), 1);
  assert.equal(clampPage(3, 120), 3);
  assert.equal(clampPage(9, 120), 3);
  assert.equal(clampPage(Number.NaN, 120), 1);
  assert.equal(clampPage(Number.POSITIVE_INFINITY, 120), 1);
});

test('pageSlice returns the page and clamps out-of-range pages', () => {
  const items = Array.from({ length: 120 }, (_, i) => i + 1);
  assert.deepEqual(pageSlice(items, 1).length, 50);
  assert.equal(pageSlice(items, 2)[0], 51);
  assert.deepEqual(pageSlice(items, 3), items.slice(100, 120));
  assert.deepEqual(pageSlice(items, 99), items.slice(100, 120));
  assert.deepEqual(pageSlice([], 1), []);
  assert.deepEqual(pageSlice(items, 2, 10)[0], 11);
});

test('letterPages gives the page where each letter first appears', () => {
  const names: ListItem[] = [];
  for (let i = 0; i < 120; i++) {
    // 60 'A' names, then 60 'B' names: 'B' first appears at index 60, which is page 2.
    names.push(item(String(i), `${i < 60 ? 'A' : 'B'}${i}`));
  }
  assert.deepEqual(letterPages(names), [
    { letter: 'A', page: 1 },
    { letter: 'B', page: 2 },
  ]);
});

test('letterPages on 120 items with several letters', () => {
  const names: ListItem[] = [];
  for (let i = 0; i < 49; i++) names.push(item(`a${i}`, `Aa${i}`));
  names.push(item('b', 'Bee'));
  for (let i = 0; i < 70; i++) names.push(item(`c${i}`, `Cee${i}`));
  names.push(item('hash', '3 Doors'));
  assert.equal(names.length, 121);
  assert.deepEqual(letterPages(names.slice(0, 120)), [
    { letter: 'A', page: 1 },
    { letter: 'B', page: 1 },
    { letter: 'C', page: 2 },
  ]);
  assert.deepEqual(letterPages(names), [
    { letter: 'A', page: 1 },
    { letter: 'B', page: 1 },
    { letter: 'C', page: 2 },
    { letter: '#', page: 3 },
  ]);
});

test('pageNumbers matches the documented examples', () => {
  assert.deepEqual(pageNumbers(1, 51), [1, 2, 'gap', 51]);
  assert.deepEqual(pageNumbers(10, 51), [1, 'gap', 9, 10, 11, 'gap', 51]);
  assert.deepEqual(pageNumbers(51, 51), [1, 'gap', 50, 51]);
  assert.deepEqual(pageNumbers(3, 5), [1, 2, 3, 4, 5]);
});

test('pageNumbers shows every number up to 7 pages and a single page for 1', () => {
  assert.deepEqual(pageNumbers(4, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pageNumbers(1, 1), [1]);
  assert.deepEqual(pageNumbers(1, 0), [1]);
});

test('rangeLabel describes the shown rows', () => {
  const noun = { one: 'artist', many: 'artists' };
  assert.equal(rangeLabel(1, 50, 50, 2512, noun), '1–50 of 2,512 artists');
  assert.equal(rangeLabel(2, 50, 50, 120, noun), '51–100 of 120 artists');
  assert.equal(rangeLabel(3, 50, 20, 120, noun), '101–120 of 120 artists');
});

test('rangeLabel uses the zero and one forms', () => {
  const noun = { one: 'venue', many: 'venues' };
  assert.equal(rangeLabel(1, 50, 0, 0, noun), 'No venues');
  assert.equal(rangeLabel(1, 50, 1, 1, noun), '1–1 of 1 venue');
});
