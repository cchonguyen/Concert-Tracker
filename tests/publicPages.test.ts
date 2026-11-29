import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { frontDoor } from '../src/server/share/door.ts';
import { MOVED_HOSTS, PUBLIC_EXACT_PATHS, PUBLIC_PREFIXES, SITE_ORIGIN, movedHostRedirect, isPublicPath, oldAppLink, robotsTxt, sitemapXml } from '../src/server/site/publicPaths.ts';
import { accessConfigFromEnv, type AccessConfig } from '../src/server/share/access.ts';

const ORIGIN = 'https://concert.example';
const config: AccessConfig = { teamDomain: 'https://team.cloudflareaccess.com', aud: 'aud-tag' };
// Access is on, and no request carries a token, so only public paths get through.
const door = (url: string) => frontDoor(new Request(`${ORIGIN}${url}`), { store: async () => ({}) as never, access: config });

test('the public allowlist is exactly the paths the document lists', () => {
  const archDir = new URL('../docs/architecture/', import.meta.url);
  const parts = readdirSync(archDir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => readFileSync(new URL(f, archDir), 'utf8'));
  const doc = [readFileSync(new URL('../ARCHITECTURE.md', import.meta.url), 'utf8'), ...parts].join('\n');
  const section = doc.slice(doc.indexOf('Public allowlist.'), doc.indexOf("The site's one address"));
  const listed = [...section.matchAll(/`(\/[^`]*)`/g)].map((m) => m[1]);
  const expected = [...PUBLIC_EXACT_PATHS, ...PUBLIC_PREFIXES.map((p) => `${p}*`)];
  assert.deepEqual([...new Set(listed)].sort(), [...new Set(expected)].sort());
});

test('site.config.json, SITE_ORIGIN and APP_URL in wrangler.jsonc are one address', () => {
  const origin = JSON.parse(readFileSync(new URL('../site.config.json', import.meta.url), 'utf8')).origin;
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.equal(origin, SITE_ORIGIN);
  assert.equal(wrangler.match(/"APP_URL":\s*"([^"]+)"/)?.[1], origin);
});

test('robots.txt and sitemap.xml name only the public pages, from the one origin', () => {
  const robots = robotsTxt(SITE_ORIGIN);
  assert.match(robots, /^Disallow: \/app$/m);
  assert.match(robots, /^Disallow: \/api\/$/m);
  assert.ok(robots.includes(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`));
  const sitemap = sitemapXml(SITE_ORIGIN);
  assert.ok(sitemap.includes(`<loc>${SITE_ORIGIN}/privacy</loc>`));
  assert.ok(!sitemap.includes('/app') && !sitemap.includes('/s/'));
});

test('the marketing page has no placeholder left for the origin once built', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('__SITE_ORIGIN__/'), 'canonical placeholder present for the build to fill');
  assert.ok(!html.includes('<script type="module"'), 'the marketing page is static HTML, not the app');
});

test('public pages are open without a token; the app and the API are not', async () => {
  for (const path of ['/', '/index.html', '/privacy', '/terms', '/assets/index-abc123.js', '/favicon.svg']) {
    assert.equal(await door(path), null, path);
  }
  for (const path of ['/app', '/app.html', '/api/events', '/DEMO', '/privacy/x']) {
    assert.equal((await door(path))!.status, 403, path);
  }
});

test('path tricks cannot reach the app or the API through a public prefix', async () => {
  for (const path of ['/assets/../api/events', '/assets/%2e%2e/api/events', '/index.html/../api/events', '/%2e%2e/api/events', '/s/%2e%2e/app']) {
    assert.equal((await door(path))!.status, 403, path);
  }
});

test('a signed-in visitor on / goes to the app, unless they ask for the public page', async () => {
  const verify = async (token: string | null | undefined) => token === 'good';
  const visit = (url: string, cookie: string) =>
    frontDoor(new Request(`${ORIGIN}${url}`, { headers: { cookie } }), { store: async () => ({}) as never, access: config, verify });
  const res = (await visit('/', 'other=1; CF_Authorization=good'))!;
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/app');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(await visit('/?public=1', 'CF_Authorization=good'), null);
  assert.equal(await visit('/', 'CF_Authorization=stale'), null);
  assert.equal(await visit('/', ''), null);
  assert.equal(await visit('/demo', 'CF_Authorization=good'), null, 'the demo never redirects');
});

test('an old app address goes to /app with the same query', async () => {
  const res = (await door('/?view=table&sheets=ok'))!;
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/app?view=table&sheets=ok');
  assert.equal(oldAppLink(new URL(`${ORIGIN}/?gmail=Connected.`)), '/app?gmail=Connected.');
  assert.equal(oldAppLink(new URL(`${ORIGIN}/`)), null);
  assert.equal(oldAppLink(new URL(`${ORIGIN}/app?view=map`)), null);
});

test('isPublicPath is exact for pages and by prefix only for the listed folders', () => {
  assert.equal(isPublicPath('/privacy'), true);
  assert.equal(isPublicPath('/privacy/extra'), false);
  assert.equal(isPublicPath('/assetsx/a.js'), false);
});

test('access config reads the two settings and nothing else', () => {
  assert.equal(accessConfigFromEnv({}), null);
  assert.deepEqual(accessConfigFromEnv({ ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'a' }), {
    teamDomain: 'https://team.cloudflareaccess.com',
    aud: 'a',
  });
});

test('old addresses forward to the same page on stubsets.com', () => {
  assert.equal(SITE_ORIGIN, 'https://stubsets.com');
  const get = movedHostRedirect(new URL('https://concert.charliechonguyen.com/s/abc?x=1'), 'GET');
  assert.equal(get?.status, 301);
  assert.equal(get?.headers.get('Location'), 'https://stubsets.com/s/abc?x=1');
  const www = movedHostRedirect(new URL('https://www.stubsets.com/'), 'HEAD');
  assert.equal(www?.headers.get('Location'), 'https://stubsets.com/');
  assert.equal(movedHostRedirect(new URL('https://concert.charliechonguyen.com/api/events'), 'POST')?.status, 308);
  assert.equal(movedHostRedirect(new URL('https://stubsets.com/app'), 'GET'), null);
  assert.equal(movedHostRedirect(new URL('https://concert-tracker.example.workers.dev/app'), 'GET'), null);
});

test('every moved address is a custom domain in wrangler.jsonc, and every page runs the Worker first', () => {
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  for (const host of [new URL(SITE_ORIGIN).hostname, ...MOVED_HOSTS]) {
    assert.ok(wrangler.includes(`"pattern": "${host}", "custom_domain": true`), host);
  }
  const first = wrangler.match(/"run_worker_first":\s*(\[[^\]]*\])/)?.[1] ?? '[]';
  for (const page of ['/', '/app', '/demo', '/privacy', '/terms', '/s/*', '/api/*']) assert.ok(first.includes(`"${page}"`), page);
});

test('the Worker forwards moved addresses before anything else', () => {
  const worker = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const fetchBody = worker.slice(worker.indexOf('async fetch(request, env, ctx) {'));
  const forward = fetchBody.indexOf('movedHostRedirect(new URL(request.url), request.method)');
  assert.ok(forward > 0, 'fetch calls movedHostRedirect');
  assert.ok(forward < fetchBody.indexOf('frontDoor('), 'before the front door');
});
