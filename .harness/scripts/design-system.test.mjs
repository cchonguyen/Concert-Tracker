import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dir = new URL('../design-system/', import.meta.url);
const bundle = readFileSync(new URL('bundle.css', dir), 'utf8');
const tokens = readFileSync(new URL('tokens.css', dir), 'utf8');
const readme = readFileSync(new URL('README.md', dir), 'utf8');

const rule = (sel) => {
  const re = new RegExp('(^|\\n|\\})' + sel.replace(/[.[\]]/g, '\\$&') + '\\{([^}]*)\\}');
  return bundle.match(re)?.[2] ?? '';
};

// Every flat rule in a stylesheet: its selectors and its declarations. Nested at-rule blocks are skipped.
const rulesOf = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1].trim().split(',').map((s) => s.trim()),
  body: m[2],
}));

test('button, input, select and textarea share one control height and text size', () => {
  const btn = rule('.ui-btn');
  const field = rule('.ui-input,.ui-textarea,.ui-select');
  assert.match(btn, /min-height:var\(--control-h\)/);
  assert.match(field, /min-height:var\(--control-h\)/);
  assert.match(field, /font:400 var\(--control-fs\)/);
});

test('no control selector sets its own desktop height outside the shared tokens', () => {
  const desktop = bundle.slice(bundle.indexOf('@media (min-width:640px)'));
  const block = desktop.slice(0, desktop.indexOf('\n}\n'));
  for (const sel of ['.ui-btn', '.ui-input', '.ui-select', '.ui-textarea']) {
    const bare = new RegExp('(^|[\\s,])' + sel.replace('.', '\\.') + '(,|\\{)[^}]*min-height:');
    assert.doesNotMatch(block.replace(/\.ui-table [^{]*\{[^}]*\}/g, ''), bare, sel + ' must not set its own desktop height');
  }
});

test('tokens define the control sizes per breakpoint', () => {
  assert.match(tokens, /--control-h: var\(--touch-phone\)/);
  assert.match(tokens, /--control-fs: 16px/);
  assert.match(tokens, /@media \(min-width: 640px\)[\s\S]*--control-h: var\(--touch-desktop\)[\s\S]*--control-fs: 14px/);
  assert.match(tokens, /--control-h-compact: 32px/);
});

test('table cells get a compact density and paired fields stay inline', () => {
  assert.match(bundle, /\.ui-table \.ui-select[^{]*\{min-height:var\(--control-h-compact\)/);
  assert.match(bundle, /\.ui-control-pair\{display:flex;flex-wrap:nowrap/);
});

test('tokens.css uses [data-theme="light"] without :root prefix and does not redeclare --accent in light theme', () => {
  assert.doesNotMatch(tokens, /:root\[data-theme="light"\]/, 'must not use :root[data-theme="light"]');
  assert.match(tokens, /\[data-theme="light"\]\s*\{/, 'must use [data-theme="light"]');
  const lightBlockMatch = tokens.match(/\[data-theme="light"\]\s*\{([^}]*)\}/);
  assert.ok(lightBlockMatch, '[data-theme="light"] block must exist');
  const lightBlock = lightBlockMatch[1];
  assert.doesNotMatch(lightBlock, /--accent:\s*var\(--neon-violet\);/, 'must not redeclare --accent in [data-theme="light"]');
  assert.doesNotMatch(lightBlock, /--focus:\s*var\(--accent\);/, 'must not redeclare --focus in [data-theme="light"]');
});

test('bundle.css defines light-mode --glow-accent without 24px blur for non-violet accents', () => {
  assert.match(bundle, /@media\s*\(prefers-color-scheme:\s*light\)[\s\S]*?:root:not\(\[data-theme="dark"\]\)\[data-accent\]:not\(\[data-accent="violet"\]\)\s*\{[^}]*--glow-accent:\s*0 0 0 1px color-mix\(in oklch,\s*var\(--accent\)\s*35%,\s*transparent\);?[^}]*\}/);
  assert.match(bundle, /\[data-theme="light"\]\[data-accent\]:not\(\[data-accent="violet"\]\)\s*\{[^}]*--glow-accent:\s*0 0 0 1px color-mix\(in oklch,\s*var\(--accent\)\s*35%,\s*transparent\);?[^}]*\}/);

  const lightMediaMatch = bundle.match(/:root:not\(\[data-theme="dark"\]\)\[data-accent\]:not\(\[data-accent="violet"\]\)\s*\{([^}]*)\}/);
  assert.ok(lightMediaMatch);
  assert.doesNotMatch(lightMediaMatch[1], /24px/, 'light media --glow-accent must not have 24px blur');

  const lightAttrMatch = bundle.match(/\[data-theme="light"\]\[data-accent\]:not\(\[data-accent="violet"\]\)\s*\{([^}]*)\}/);
  assert.ok(lightAttrMatch);
  assert.doesNotMatch(lightAttrMatch[1], /24px/, 'data-theme=light --glow-accent must not have 24px blur');
});

test('Filters pattern classes exist in bundle.css without hardcoded colours or state tokens', () => {
  const filterStart = bundle.indexOf('/* Filters:');
  assert.notEqual(filterStart, -1, 'Filters section must exist in bundle.css');
  const filterSection = bundle.slice(filterStart, bundle.indexOf('/* Notice */'));

  for (const cls of [
    '.ui-filter-bar',
    '.ui-filter-trigger',
    '.ui-filter-panel',
    '.ui-filter-group',
    '.ui-filter-select',
    '.ui-filter-toggle',
  ]) {
    assert.ok(filterSection.includes(cls), `${cls} must exist in Filters section`);
  }

  assert.doesNotMatch(filterSection, /#[0-9a-fA-F]{3,8}|rgb\(|oklch\(/, 'Filters section must not hardcode colours');
  assert.doesNotMatch(filterSection, /--good|--warn|--bad/, 'Filters section must not use state tokens');
});

test('Filters pattern uses mobile touch targets and compact desktop sizing', () => {
  const pillRule = rule('.ui-filter-select,.ui-filter-toggle');
  assert.match(pillRule, /min-height:var\(--touch-phone\)/);
  assert.match(pillRule, /var\(--control-fs\)/);

  const desktop = bundle.slice(bundle.indexOf('@media (min-width:640px)'));
  const desktopBlock = desktop.slice(0, desktop.indexOf('\n}\n'));
  assert.match(desktopBlock, /\.ui-filter-select,\.ui-filter-toggle\{min-height:var\(--control-h-compact\);font-size:var\(--control-fs-compact\)/);
});

test('Filters pattern wires focus-visible, reduced-motion, and tint active states without borders', () => {
  assert.match(bundle, /:focus-visible[^}]*\.ui-filter-select:focus-visible/);
  assert.match(bundle, /:focus-visible[^}]*\.ui-filter-toggle:focus-visible/);

  const reducedMotion = bundle.slice(bundle.indexOf('@media (prefers-reduced-motion:reduce)'));
  assert.match(reducedMotion, /\.ui-filter-select,\.ui-filter-toggle\{transition:none\}/);

  const activeRule = rule('.ui-filter-select--active,.ui-filter-select[data-active="true"],.ui-filter-toggle[data-state="yes"],.ui-filter-toggle--yes');
  assert.match(activeRule, /background:var\(--accent-tint\)/);
  assert.doesNotMatch(activeRule, /border-color/, 'active filters are filled tints, not bordered');

  const noRule = rule('.ui-filter-toggle[data-state="no"],.ui-filter-toggle--no');
  assert.match(noRule, /background:var\(--mid\)/);
  assert.match(noRule, /color:var\(--text\)/);
  assert.doesNotMatch(noRule, /border-color/, 'the no state is a filled tint, not bordered');
});

test('README.md documents Filters section and quick-reference row', () => {
  assert.match(readme, /^### Filters$/m);
  assert.match(readme, /^\| Filters \|/m);
});

test('display weights come from tokens: bold cuts at display size, italics one step up', () => {
  assert.match(tokens, /--display-weight: 600;/);
  assert.match(tokens, /--display-em-weight: 700;/);
  assert.match(rule('.ui-display'), /font-weight:var\(--display-weight\)/);
  assert.match(rule('.ui-display em,.ui-display i'), /font-weight:var\(--display-em-weight\)/);
});

test('content width is capped by one token and bands pad to it', () => {
  assert.match(tokens, /--content-max: 1320px;/);
  assert.match(rule('.ui-content'), /max-width:var\(--content-max\)/);
  assert.match(rule('.ui-band'), /calc\(\(100% - var\(--content-max\)\) \/ 2\)/);
});

test('inverse and accent surfaces re-theme text and the focus ring', () => {
  for (const sel of ['[data-surface="inverse"]', '[data-surface="accent"]']) {
    const body = rule(sel);
    assert.match(body, /--text:/, sel);
    assert.match(body, /--focus:/, sel);
  }
});

test('media frame reserves its space and wrap helpers exist', () => {
  assert.match(rule('.ui-media'), /aspect-ratio:var\(--media-ratio/);
  assert.match(rule('.ui-nobr'), /white-space:nowrap/);
  assert.match(rule('p,li,dd,blockquote,figcaption'), /text-wrap:pretty/);
  for (const name of ['ui-media', 'ui-band', 'data-surface', 'ui-nobr']) assert.ok(readme.includes(name), name);
});

test('radii: tokens define the square scale and the legacy names map onto it', () => {
  assert.match(tokens, /--radius-0: 0px;/);
  assert.match(tokens, /--radius-2: 2px;/);
  assert.match(tokens, /--radius-4: 4px;/);
  assert.match(tokens, /--radius-round: 9999px;/);
  assert.match(tokens, /--radius-card: var\(--radius-0\);/);
  assert.match(tokens, /--radius-dialog: var\(--radius-0\);/);
  assert.match(tokens, /--radius-control: var\(--radius-2\);/);
  assert.match(tokens, /--radius-pill: var\(--radius-2\);/);
});

test('radii: every border-radius in bundle.css reads the scale, 0, 50% or calc', () => {
  const allowed = /^(var\(--radius-(0|2|4|round|control|card|dialog|pill)\)|0|50%|calc\(.*\))$/;
  const values = [...bundle.matchAll(/border-radius:\s*([^;}]+)/g)].map((m) => m[1].trim());
  assert.ok(values.length > 10, 'bundle.css should declare border radii');
  for (const v of values) assert.match(v, allowed, v);
});

test('no faux neon: pills, filter pills, notices and cards carry no hairline and no state or accent border', () => {
  const guarded = /^(\.ui-pill|\.ui-filter-select|\.ui-filter-toggle|\.ui-notice|\.ui-card)/;
  let checked = 0;
  for (const { selectors, body } of rulesOf(bundle)) {
    if (!selectors.some((s) => guarded.test(s))) continue;
    checked += 1;
    assert.doesNotMatch(body, /border:1px/, selectors.join(','));
    assert.doesNotMatch(body, /border-color:var\(--(accent|good|warn|bad)\)/, selectors.join(','));
  }
  assert.ok(checked > 10, 'the guarded rules should be found');
});

test('no rule sets a state or accent text colour and the same border colour', () => {
  for (const { selectors, body } of rulesOf(bundle)) {
    for (const x of ['accent', 'good', 'warn', 'bad']) {
      const text = new RegExp('(^|;)color:var\\(--' + x + '\\)').test(body);
      const edge = new RegExp('border-color:var\\(--' + x + '\\)').test(body);
      assert.ok(!(text && edge), selectors.join(',') + ' pairs ' + x + ' text with a ' + x + ' border');
    }
  }
});

test('every new accent family sets both --accent and its partner --second', () => {
  for (const fam of ['pink', 'red', 'teal', 'orange', 'indigo']) {
    const body = rule(`[data-accent="${fam}"]`);
    assert.match(body, /--accent:/, fam);
    assert.match(body, /--second:/, fam);
  }
});

test('each colour band re-themes its text and focus ring', () => {
  for (const band of ['ivory', 'red', 'plum', 'navy', 'gold', 'blush']) {
    const body = rule(`[data-band="${band}"]`);
    assert.match(body, /--text:/, band);
    assert.match(body, /--focus:/, band);
  }
});

test('reduced motion switches off the new motion helpers and the hover and press lifts', () => {
  const reducedMotion = bundle.slice(bundle.indexOf('@media (prefers-reduced-motion:reduce)'));
  for (const sel of ['.ui-arrive', '.ui-shake', '.ui-save-flash', '.ui-skeleton', '.ui-btn:hover']) {
    assert.ok(reducedMotion.includes(sel), sel + ' must appear in the reduced-motion block');
  }
});

// Contrast: the named text pairs must hold 4.5:1 in both themes. Bands live only in the dark block.
const valueOf = (block, name) => {
  const m = block.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})\\b'));
  assert.ok(m, `--${name} must be a hex value in this block`);
  return m[1];
};
const darkBlock = tokens.match(/:root \{([^}]*)\}/)[1];
const lightBlock = tokens.match(/\[data-theme="light"\]\s*\{([^}]*)\}/)[1];
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const pairs = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text-muted', 'surface'],
  ['on-second', 'fam-pink'],
  ['on-accent', 'fam-violet'],
  ['on-accent', 'fam-pink'],
  ['on-accent', 'fam-red'],
  ['on-accent', 'fam-teal'],
  ['on-accent', 'fam-orange'],
  ['on-accent', 'fam-indigo'],
  ['on-second', 'fam-violet'],
  ['on-second', 'fam-lightblue'],
  ['on-second', 'fam-sky'],
  ['on-second', 'fam-amber'],
  ['on-warn', 'warn'],
  ['band-ink', 'band-ivory'],
  ['band-ink', 'band-gold'],
  ['band-ink', 'band-blush'],
  ['ivory', 'band-red'],
  ['ivory', 'band-plum'],
  ['ivory', 'band-navy'],
  ['text', 'good-tint'],
  ['text', 'warn-tint'],
  ['text', 'bad-tint'],
];

test('neither light block declares --second, so the accent family partner wins', () => {
  const mediaLight = tokens.match(/:root:not\(\[data-theme="dark"\]\) \{([^}]*)\}/)[1];
  assert.doesNotMatch(mediaLight, /--second:/, 'media-query light block must not set --second');
  assert.doesNotMatch(lightBlock, /--second:/, '[data-theme="light"] block must not set --second');
});

test('contrast: the named text pairs hold 4.5:1 in the dark and light themes', () => {
  for (const [theme, block] of [['dark', darkBlock], ['light', lightBlock]]) {
    const pick = (name) => valueOf(name.startsWith('band-') || name === 'ivory' ? darkBlock : block, name);
    for (const [fg, bg] of pairs) {
      const r = ratio(pick(fg), pick(bg));
      assert.ok(r >= 4.5, `${theme}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
    }
  }
});
