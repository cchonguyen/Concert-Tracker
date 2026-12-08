import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTiles, tileCount, tileLook } from '../src/services/rankingTiles';

test('tileCount picks the largest of 7, 13, 19 the member has artists for', () => {
  assert.equal(tileCount(0), 0);
  assert.equal(tileCount(3), 3);
  assert.equal(tileCount(6), 6);
  assert.equal(tileCount(7), 7);
  assert.equal(tileCount(12), 7);
  assert.equal(tileCount(13), 13);
  assert.equal(tileCount(18), 13);
  assert.equal(tileCount(19), 19);
  assert.equal(tileCount(250), 19);
});

const covered = (layout: ReturnType<typeof placeTiles>, columns: number) => {
  const cells = new Set<string>();
  for (const t of layout.tiles)
    for (let r = t.row; r < t.row + t.span; r++)
      for (let c = t.col; c < t.col + t.span; c++) {
        const k = `${r}:${c}`;
        assert.ok(!cells.has(k), `cell ${k} used twice`);
        assert.ok(c >= 1 && c <= columns, `column ${c} out of range`);
        cells.add(k);
      }
  return cells.size;
};

test('wide grid: #1 3x3, #2 2x2, the rest fill whole rows', () => {
  for (const [n, rows] of [[7, 3], [13, 4], [19, 5], [40, 5]] as const) {
    const l = placeTiles(n, 6);
    assert.equal(l.rows, rows);
    assert.equal(covered(l, 6), rows * 6, `${n} artists fill every cell`);
    assert.deepEqual(l.tiles[0], { index: 0, col: 1, row: 1, span: 3 });
    assert.deepEqual(l.tiles[1], { index: 1, col: 4, row: 1, span: 2 });
    assert.ok(l.tiles.slice(2).every((t) => t.span === 1));
  }
  assert.deepEqual(
    placeTiles(7, 6).tiles.slice(2).map((t) => [t.col, t.row]),
    [[6, 1], [6, 2], [4, 3], [5, 3], [6, 3]],
  );
});

test('fewer than 7 artists: #1 2x2, the rest 1x1, last row may be partial', () => {
  const l = placeTiles(5, 6);
  assert.equal(l.count, 5);
  assert.deepEqual(l.tiles[0], { index: 0, col: 1, row: 1, span: 2 });
  assert.ok(l.tiles.slice(1).every((t) => t.span === 1));
  assert.equal(covered(l, 6), 8);
  assert.equal(l.rows, 2);
  assert.deepEqual(placeTiles(1, 6).tiles, [{ index: 0, col: 1, row: 1, span: 2 }]);
  assert.deepEqual(placeTiles(0, 6), { count: 0, rows: 0, tiles: [] });
});

test('narrow grid keeps the count: #1 2x2, the rest two per row', () => {
  const l = placeTiles(13, 2);
  assert.equal(l.count, 13);
  assert.deepEqual(l.tiles[0], { index: 0, col: 1, row: 1, span: 2 });
  assert.ok(l.tiles.slice(1).every((t) => t.span === 1));
  assert.equal(covered(l, 2), 4 + 12);
  assert.equal(l.rows, 8);
});

test('tileLook: tilts stay in range and repeat, tape every third tile, labels alternate', () => {
  for (let i = 0; i < 19; i++) {
    const t = tileLook(i);
    assert.ok(t.tilt >= -1.4 && t.tilt <= 1.3);
    assert.equal(t.tape, i % 3 === 0);
    assert.equal(t.label, i % 2 === 0 ? 'paper' : 'second');
    assert.deepEqual(tileLook(i), t);
  }
});
