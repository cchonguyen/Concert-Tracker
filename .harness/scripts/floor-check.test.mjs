import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, overflows, focusVisible, summarize, findFauxNeon, scanNeon, VIEWPORTS, AXE_TAGS } from '../design-system/floor-check.mjs';

test('checks desktop and a 390 px phone against WCAG 2.1 AA', () => {
  assert.deepEqual(VIEWPORTS.map((v) => v.width), [1440, 390]);
  assert.ok(AXE_TAGS.includes('wcag21aa'));
});

test('parseArgs reads base, routes and exclusions, and trims a trailing slash', () => {
  const o = parseArgs(['--base', 'http://localhost:8080/', '--routes', '/', '/about/', '--exclude', '.cover-word']);
  assert.equal(o.base, 'http://localhost:8080');
  assert.deepEqual(o.routes, ['/', '/about/']);
  assert.deepEqual(o.exclude, ['.cover-word']);
});

test('parseArgs falls back to design-system/floor-routes.json, then to the home page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-'));
  assert.deepEqual(parseArgs([], dir).routes, ['/']);
  fs.mkdirSync(path.join(dir, 'design-system'));
  fs.writeFileSync(path.join(dir, 'design-system', 'floor-routes.json'), '["/", "/shows/"]');
  assert.deepEqual(parseArgs([], dir).routes, ['/', '/shows/']);
});

test('overflow ignores a rounding pixel', () => {
  assert.equal(overflows({ scrollWidth: 391, clientWidth: 390 }), false);
  assert.equal(overflows({ scrollWidth: 420, clientWidth: 390 }), true);
});

test('focus counts a 2 px outline or a ring, not a 1 px or missing outline', () => {
  assert.equal(focusVisible({ outlineStyle: 'solid', outlineWidth: '2px', boxShadow: 'none' }), true);
  assert.equal(focusVisible({ outlineStyle: 'none', outlineWidth: '0px', boxShadow: '0 0 0 2px red' }), true);
  assert.equal(focusVisible({ outlineStyle: 'solid', outlineWidth: '1px', boxShadow: 'none' }), false);
  assert.equal(focusVisible({ outlineStyle: 'none', outlineWidth: '2px', boxShadow: 'none' }), false);
});

test('summarize passes clean pages and fails on any problem', () => {
  const ok = summarize([{ route: '/', viewport: 'phone', errors: [], axe: [], overflow: null, focus: true }]);
  assert.equal(ok.code, 0);
  assert.match(ok.lines.at(-1), /PASS/);
  const bad = summarize([
    { route: '/', viewport: 'phone', errors: ['boom'], axe: [{ id: 'color-contrast', impact: 'serious', nodes: 3 }], overflow: { scrollWidth: 460, clientWidth: 390 }, focus: false },
  ]);
  assert.equal(bad.code, 1);
  assert.match(bad.lines.join('\n'), /scrolls sideways[\s\S]*color-contrast[\s\S]*console: boom[\s\S]*focus ring/);
  assert.match(bad.lines.at(-1), /FAIL \(4 problems\)/);
});

test('a page with no focusable element is not counted as a focus failure', () => {
  assert.equal(summarize([{ route: '/', viewport: 'desktop', errors: [], axe: [], overflow: null, focus: null }]).code, 0);
});

test('faux neon: a coloured border with same-colour text in one class string is caught', () => {
  assert.equal(findFauxNeon('<p class="border border-rose-200 text-rose-800">x</p>', 'a.tsx').length, 1);
  const hit = findFauxNeon("<p class='border-accent/45 text-accent'>x</p>", 'a.tsx');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].colour, 'accent');
  assert.equal(hit[0].line, 1);
  assert.equal(hit[0].file, 'a.tsx');
});

test('faux neon: a CSS block with the same token on border and text is caught', () => {
  const hit = findFauxNeon('.x{border:1px solid var(--accent);color:var(--accent)}', 'a.css');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].colour, 'accent');
});

test('faux neon: neutral families and mismatched or token-only pairs are ignored', () => {
  assert.deepEqual(findFauxNeon('<p class="border border-slate-200 text-slate-700">x</p>', 'a.tsx'), []);
  assert.deepEqual(findFauxNeon('<p class="border-accent text-text">x</p>', 'a.tsx'), []);
  assert.deepEqual(findFauxNeon('.x{border-color:var(--line);color:var(--accent)}', 'a.css'), []);
});

test('faux neon scan honours design-system/neon-allow.json by file and by line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neon-'));
  fs.mkdirSync(path.join(dir, 'design-system'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'design-system', 'neon-allow.json'), JSON.stringify(['src/A.tsx', 'src/B.tsx:1']));
  const hot = '<p class="border border-rose-200 text-rose-800">x</p>';
  fs.writeFileSync(path.join(dir, 'src', 'A.tsx'), hot);
  fs.writeFileSync(path.join(dir, 'src', 'B.tsx'), hot);
  fs.writeFileSync(path.join(dir, 'src', 'C.tsx'), hot);
  fs.writeFileSync(path.join(dir, 'src', 'C.test.tsx'), hot);
  assert.deepEqual(scanNeon(['src'], dir).map((f) => f.file), ['src/C.tsx']);
});

test('--neon takes paths and leaves --base and --routes working', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-'));
  const o = parseArgs(['--neon', 'src', 'lib', '--base', 'http://localhost:8080/', '--routes', '/', '/about/'], dir);
  assert.deepEqual(o.neon, ['src', 'lib']);
  assert.equal(o.base, 'http://localhost:8080');
  assert.deepEqual(o.routes, ['/', '/about/']);
  assert.equal(parseArgs([], dir).neon, null);
});
