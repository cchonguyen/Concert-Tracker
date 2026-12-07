#!/usr/bin/env node
// Harness UI floor check. Hub-owned: change it in claude-harness-hub, never in a project.
//
// Checks a running site against the README's floor rules on every route, at desktop (1440x900)
// and phone (390x844) width:
//   rule 2  text contrast         axe-core WCAG 2.1 A and AA
//   rule 4  focus is visible      the first focusable element shows a 2 px outline or a ring
//   rule 6  phone and desktop     the page never scrolls sideways
//   plus    zero console errors and uncaught page errors
//
// Static check, no browser (--neon):
//   playbook rule 1  no coloured hairline with same-colour text (faux neon)
//
// Usage, from the project root, with the site served:
//   node .harness/design-system/floor-check.mjs --base http://localhost:4321 --routes / /about/
// Routes may also come from design-system/floor-routes.json (a JSON array) at the project root.
// Needs playwright (or @playwright/test) and @axe-core/playwright installed in the project.
// CHROMIUM_PATH points at a browser binary when Playwright's own is not installed.
// Faux-neon source check, from the project root, no browser needed:
//   node .harness/design-system/floor-check.mjs --neon src
// design-system/neon-allow.json (a JSON array of "path" or "path:line") exempts a spotlight.
// Exit codes: 0 all clear, 1 a floor rule failed, 2 the check could not run.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export function parseArgs(argv, cwd = process.cwd()) {
  const opts = { base: 'http://localhost:4321', routes: [], exclude: [], neon: null };
  let key = null;
  for (const a of argv) {
    if (a.startsWith('--')) { key = a.slice(2); if (key === 'neon') opts.neon ??= []; continue; }
    if (key === 'base') { opts.base = a.replace(/\/$/, ''); key = null; }
    else if (key === 'routes') opts.routes.push(a);
    else if (key === 'exclude') opts.exclude.push(a);
    else if (key === 'neon') opts.neon.push(a);
  }
  if (!opts.routes.length) {
    const file = path.join(cwd, 'design-system', 'floor-routes.json');
    if (fs.existsSync(file)) opts.routes = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  if (!opts.routes.length) opts.routes = ['/'];
  return opts;
}

/** The page scrolls sideways when its content is wider than the viewport by more than a rounding pixel. */
export function overflows({ scrollWidth, clientWidth }) {
  return scrollWidth - clientWidth > 1;
}

/** A focus indicator is visible when it has a 2 px outline, or a box-shadow ring standing in for one. */
export function focusVisible({ outlineStyle, outlineWidth, boxShadow }) {
  const outline = outlineStyle && outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2;
  const ring = boxShadow && boxShadow !== 'none';
  return Boolean(outline || ring);
}

/** Turn per-route results into report lines and an exit code. */
export function summarize(results) {
  const lines = [];
  let failed = 0;
  for (const r of results) {
    const problems = [];
    if (r.overflow) problems.push(`scrolls sideways (${r.overflow.scrollWidth}px content in ${r.overflow.clientWidth}px)`);
    for (const v of r.axe ?? []) problems.push(`axe ${v.id} (${v.impact ?? 'n/a'}): ${v.nodes} element(s)`);
    for (const e of r.errors ?? []) problems.push(`console: ${e}`);
    if (r.focus === false) problems.push('focus ring not visible on the first focusable element');
    if (problems.length) {
      failed += problems.length;
      lines.push(`✗ ${r.route} [${r.viewport}]`);
      for (const p of problems) lines.push(`    ${p}`);
    } else {
      lines.push(`✓ ${r.route} [${r.viewport}]`);
    }
  }
  lines.push(failed ? `FLOOR CHECK: FAIL (${failed} problem${failed === 1 ? '' : 's'})` : `FLOOR CHECK: PASS (${results.length} page views)`);
  return { lines, code: failed ? 1 : 0 };
}

// Faux neon: a coloured outline on a piece whose text is the same colour. Neutral families never count.
const NEON_FAMILIES = 'accent|good|warn|bad|second|violet|purple|indigo|blue|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia';
const NEON_CLASS_BORDER = new RegExp(`(?<![\\w-])border-(${NEON_FAMILIES})(?:-\\d{2,3})?(?:\\/\\d+)?(?![\\w-])`, 'g');
const NEON_CLASS_TEXT = new RegExp(`(?<![\\w-])text-(${NEON_FAMILIES})(?:-\\d{2,3})?(?![\\w-])`, 'g');
const NEON_TOKEN = 'accent|good|warn|bad|second|neon-[a-z]+';
const NEON_STRING = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g;
const NEON_CSS_BLOCK = /\{([^{}]*)\}/g;
const NEON_CSS_BORDER = new RegExp(`(?<![\\w-])border(?:-color)?\\s*:[^;]*var\\(--(${NEON_TOKEN})\\)`, 'g');
const NEON_CSS_COLOR = new RegExp(`(?<![\\w-])color\\s*:\\s*var\\(--(${NEON_TOKEN})\\)`, 'g');
const NEON_EXTS = new Set(['.tsx', '.ts', '.jsx', '.js', '.astro', '.html', '.css', '.vue', '.svelte']);
const NEON_SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.harness', 'tests']);

const captures = (re, s) => new Set([...s.matchAll(re)].map((m) => m[1]));
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Find faux-neon pieces in one file's text. Returns [{file, line, colour, snippet}]. */
export function findFauxNeon(text, file) {
  const findings = [];
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(NEON_STRING)) {
      const body = m[1] ?? m[2] ?? m[3] ?? '';
      const borders = captures(NEON_CLASS_BORDER, body);
      if (!borders.size) continue;
      const texts = captures(NEON_CLASS_TEXT, body);
      const colour = [...borders].find((c) => texts.has(c));
      if (colour) findings.push({ file, line: i + 1, colour, snippet: ln.trim().slice(0, 160) });
    }
  });
  for (const m of text.matchAll(NEON_CSS_BLOCK)) {
    const borders = captures(NEON_CSS_BORDER, m[1]);
    if (!borders.size) continue;
    const colours = captures(NEON_CSS_COLOR, m[1]);
    const colour = [...borders].find((c) => colours.has(c));
    if (colour) findings.push({ file, line: lineOf(text, m.index), colour, snippet: m[0].replace(/\s+/g, ' ').trim().slice(0, 160) });
  }
  return findings.sort((a, b) => a.line - b.line);
}

const toPosix = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

function neonAllowlist(cwd) {
  const allow = { files: new Set(), lines: new Set() };
  const file = path.join(cwd, 'design-system', 'neon-allow.json');
  if (!fs.existsSync(file)) return allow;
  for (const entry of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    const m = /^(.+):(\d+)$/.exec(entry);
    if (m) allow.lines.add(`${toPosix(m[1])}:${m[2]}`);
    else allow.files.add(toPosix(entry));
  }
  return allow;
}

function collectFiles(p, out) {
  if (!fs.existsSync(p)) return out;
  if (!fs.statSync(p).isDirectory()) { out.push(p); return out; }
  for (const d of fs.readdirSync(p, { withFileTypes: true })) {
    if (d.isDirectory()) { if (!NEON_SKIP_DIRS.has(d.name)) collectFiles(path.join(p, d.name), out); }
    else out.push(path.join(p, d.name));
  }
  return out;
}

/** Walk the given files and folders and return every faux-neon finding, minus the allowlist. */
export function scanNeon(paths, cwd = process.cwd()) {
  const allow = neonAllowlist(cwd);
  const files = paths
    .flatMap((p) => collectFiles(path.resolve(cwd, p), []))
    .filter((f) => NEON_EXTS.has(path.extname(f)) && !/\.test\./.test(path.basename(f)));
  const findings = [];
  for (const abs of files) {
    const rel = toPosix(path.relative(cwd, abs));
    if (allow.files.has(rel)) continue;
    for (const f of findFauxNeon(fs.readFileSync(abs, 'utf8'), rel)) {
      if (!allow.lines.has(`${rel}:${f.line}`)) findings.push(f);
    }
  }
  return findings;
}

/** Turn faux-neon findings into report lines and an exit code. */
export function neonReport(findings) {
  const lines = findings.map((f) => `✗ ${f.file}:${f.line} ${f.colour} ${f.snippet}`);
  lines.push(findings.length ? `NEON CHECK: FAIL (${findings.length})` : 'NEON CHECK: PASS');
  return { lines, code: findings.length ? 1 : 0 };
}

export function runNeon(paths, cwd = process.cwd()) {
  const { lines, code } = neonReport(scanNeon(paths, cwd));
  for (const l of lines) console.log(l);
  return code;
}

function load(cwd) {
  const req = createRequire(path.join(cwd, 'package.json'));
  let chromium;
  for (const name of ['playwright', '@playwright/test']) {
    try { ({ chromium } = req(name)); break; } catch { /* try the next one */ }
  }
  let AxeBuilder;
  try { AxeBuilder = req('@axe-core/playwright').default ?? req('@axe-core/playwright').AxeBuilder; } catch { /* reported below */ }
  return { chromium, AxeBuilder };
}

export async function run(opts, cwd = process.cwd()) {
  const { chromium, AxeBuilder } = load(cwd);
  if (!chromium || !AxeBuilder) {
    console.error('FLOOR CHECK: could not run. Install playwright (or @playwright/test) and @axe-core/playwright as dev dependencies.');
    return 2;
  }
  const launch = process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {};
  const browser = await chromium.launch(launch);
  const results = [];
  try {
    for (const vp of VIEWPORTS) {
      for (const route of opts.routes) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await context.newPage();
        const errors = [];
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(opts.base + route, { waitUntil: 'networkidle' });
        const metrics = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
        let builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
        for (const sel of opts.exclude) builder = builder.exclude(sel);
        const axe = (await builder.analyze()).violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
        await page.keyboard.press('Tab');
        const style = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const s = getComputedStyle(el);
          return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: s.boxShadow };
        });
        results.push({
          route, viewport: vp.name, errors, axe,
          overflow: overflows(metrics) ? metrics : null,
          focus: style ? focusVisible(style) : null,
        });
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  const { lines, code } = summarize(results);
  for (const l of lines) console.log(l);
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const opts = parseArgs(process.argv.slice(2));
  const job = opts.neon
    ? Promise.resolve().then(() => runNeon(opts.neon.length ? opts.neon : ['src']))
    : run(opts);
  job.then((code) => { process.exitCode = code; }, (err) => {
    console.error(`FLOOR CHECK: could not run. ${err.message}`);
    process.exitCode = 2;
  });
}
