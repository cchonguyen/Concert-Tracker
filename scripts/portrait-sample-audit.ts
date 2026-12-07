import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { createRateLimitedFetcher, fetchBinary, type FetchBinaryResponse } from '../src/server/lineup/http';
import type { Fetcher } from '../src/server/lineup/types';
import {
  resolveArtistPortraitBatch,
  summarizeResolutionFunnel,
  type PortraitFunnelSummary,
  type PortraitResolveInput,
  type PortraitResolveTrace,
  type ResolvePortraitsResult,
} from '../src/server/portraits/resolve';
import { clearSpotifyTokenCache, createInMemoryQuotaStore } from '../src/server/portraits/spotify';

export interface AuditCliArgs {
  limit: number;
  keys?: string[];
  fixtureMode: 'none' | 'builtin' | 'file';
  fixturePath?: string;
  outPath: string;
}

export function parseCliArgs(argv: string[]): AuditCliArgs {
  let limit = 20;
  let keys: string[] | undefined;
  let fixtureMode: 'none' | 'builtin' | 'file' = 'none';
  let fixturePath: string | undefined;
  let outPath = '.tmp/portrait-sample-audit.html';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--limit' && i + 1 < argv.length) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0) limit = Math.floor(parsed);
    } else if (arg.startsWith('--limit=')) {
      const parsed = Number(arg.slice('--limit='.length));
      if (Number.isFinite(parsed) && parsed > 0) limit = Math.floor(parsed);
    } else if (arg === '--keys' && i + 1 < argv.length) {
      keys = argv[++i]
        .split(',')
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
    } else if (arg.startsWith('--keys=')) {
      keys = arg
        .slice('--keys='.length)
        .split(',')
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
    } else if (arg === '--fixture') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        fixtureMode = 'file';
        fixturePath = next;
        i++;
      } else {
        fixtureMode = 'builtin';
      }
    } else if (arg.startsWith('--fixture=')) {
      const val = arg.slice('--fixture='.length).trim();
      if (!val || val === 'builtin') {
        fixtureMode = 'builtin';
      } else {
        fixtureMode = 'file';
        fixturePath = val;
      }
    } else if (arg === '--out' && i + 1 < argv.length) {
      outPath = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outPath = arg.slice('--out='.length);
    }
  }

  return { limit, keys, fixtureMode, fixturePath, outPath };
}

// Picks up to `limit` evenly spaced rows across a sorted catalog list for a diverse, deterministic sample.
export function sampleDiverseRows<T>(rows: T[], limit: number): T[] {
  if (limit <= 0) return [];
  if (rows.length <= limit) return rows.slice();
  if (limit === 1) return [rows[0]];
  const out: T[] = [];
  const step = (rows.length - 1) / (limit - 1);
  for (let i = 0; i < limit; i++) {
    out.push(rows[Math.round(i * step)]);
  }
  return out;
}

// Deterministic monogram helpers matching docs/specs/artist-portraits.md §8.3 (ArtistsView.tsx).
export function monogramHue(key: string): number {
  return [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
}

export function monogramInitials(name: string): string {
  const cleaned = name.trim().replace(/^the\s+/i, '');
  const tokens = cleaned.split(/[\s&+]+/).filter(Boolean);
  const letters = tokens
    .slice(0, 2)
    .map((t) => {
      const m = t.match(/[A-Za-z0-9]/);
      return m ? m[0].toUpperCase() : '';
    })
    .join('');
  return letters || '?';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number') return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function imagePreviewSrc(trace: PortraitResolveTrace): string | null {
  if (trace.imageBytes && trace.mime) {
    const b64 = Buffer.from(trace.imageBytes).toString('base64');
    return `data:${trace.mime};base64,${b64}`;
  }
  if (trace.imageUrl) return trace.imageUrl;
  return null;
}

export interface RenderAuditHtmlOptions {
  mode: string;
  generatedAt: string;
  resolution: ResolvePortraitsResult;
  funnel?: PortraitFunnelSummary;
}

export function renderAuditHtml(opts: RenderAuditHtmlOptions): string {
  const { results, paused, spotifyCallsMade } = opts.resolution;
  const funnel = opts.funnel ?? summarizeResolutionFunnel(results);
  const hitRate = funnel.totalSampled > 0
    ? ((funnel.spotifyPortraitFound / funnel.totalSampled) * 100).toFixed(1)
    : '0.0';

  const pausedBanner = paused
    ? `<div class="banner banner-warn">
        <strong>Pipeline paused (${escapeHtml(paused.reason)}):</strong>
        ${escapeHtml(paused.detail ?? 'Upstream paused cleanly; unaffected artists were not marked missing.')}
        ${paused.retryAt ? `<span class="mono">Retry after: ${escapeHtml(paused.retryAt)}</span>` : ''}
      </div>`
    : '';

  const rowsHtml = results
    .map((r) => {
      const hue = monogramHue(r.key);
      const init = monogramInitials(r.name);
      const imgSrc = r.status === 'ready' ? imagePreviewSrc(r) : null;
      const mbLink = r.mbid
        ? `<a href="https://musicbrainz.org/artist/${encodeURIComponent(r.mbid)}" target="_blank" rel="noreferrer" class="mono">${escapeHtml(r.mbid)}</a>`
        : '<span class="muted">none</span>';
      const spotifyCell = r.spotifyId && r.spotifyUrl
        ? `<a href="${escapeHtml(r.spotifyUrl)}" target="_blank" rel="noreferrer" class="mono">${escapeHtml(r.spotifyId)}</a>`
        : '<span class="muted">—</span>';
      const dims = r.width && r.height ? `${r.width}×${r.height}` : '—';
      const pathBadge = r.status === 'ready'
        ? (r.fastPathEligible
            ? '<span class="badge badge-ok">fast-path (as-is)</span>'
            : '<span class="badge badge-info">env.IMAGES resize</span>')
        : '<span class="muted">—</span>';
      const wdBadge = r.hasWikidataRel
        ? '<span class="badge badge-wd">hasWikidataRel: true</span>'
        : '<span class="badge badge-muted">hasWikidataRel: false</span>';
      const statusBadge = `<span class="badge badge-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>`;
      const errorText = r.error
        ? `<div class="mono err">${escapeHtml(r.error)}${r.errorDetail ? ` — ${escapeHtml(r.errorDetail)}` : ''}</div>`
        : '';
      const traceText = r.steps.length > 0 ? r.steps.map(escapeHtml).join(' &rarr; ') : 'skipped';
      const sourceLink = r.imageUrl
        ? `<div class="small"><a href="${escapeHtml(r.imageUrl)}" target="_blank" rel="noreferrer">${escapeHtml(r.imageUrl)}</a></div>`
        : '';

      const preview256 = imgSrc
        ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(r.name)}" class="preview-256" />`
        : `<div class="preview-256 preview-empty">${escapeHtml(r.error ?? r.status)}</div>`;

      const preview96 = imgSrc
        ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(r.name)}" class="preview-96" />`
        : `<div class="preview-96 preview-monogram" style="background:hsl(${hue} 45% 32%);">${escapeHtml(init)}</div>`;

      const monogram96 = `<div class="preview-96 preview-monogram" style="background:hsl(${hue} 45% 32%);">${escapeHtml(init)}</div>`;

      return `<article class="card">
        <div class="card-meta">
          <div class="card-head">
            <h3>${escapeHtml(r.name)}</h3>
            <span class="mono muted">${escapeHtml(r.key)}</span>
            ${statusBadge}
            ${r.error === 'no_spotify_rel' ? wdBadge : ''}
          </div>
          ${errorText}
          <dl class="facts">
            <div><dt>MBID</dt><dd>${mbLink}</dd></div>
            <div><dt>Trace</dt><dd class="mono">${traceText}</dd></div>
            <div><dt>Spotify</dt><dd>${spotifyCell}</dd></div>
            <div><dt>Wikidata rel</dt><dd>${wdBadge}</dd></div>
            <div><dt>Dimensions</dt><dd class="mono">${escapeHtml(dims)}</dd></div>
            <div><dt>MIME / Size</dt><dd class="mono">${escapeHtml(r.mime ?? '—')} · ${escapeHtml(formatBytes(r.bytes))}</dd></div>
            <div><dt>Storage path</dt><dd>${pathBadge}</dd></div>
          </dl>
          ${sourceLink}
        </div>
        <div class="card-previews">
          <figure>
            ${preview256}
            <figcaption>256×256 (50% 20%)</figcaption>
          </figure>
          <figure>
            ${preview96}
            <figcaption>96×96 circle</figcaption>
          </figure>
          <figure>
            ${monogram96}
            <figcaption>Monogram (${escapeHtml(init)})</figcaption>
          </figure>
        </div>
      </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>StubSets Portrait Sample Audit (Slice 59.1 — Option B)</title>
<style>
  :root {
    --bg: #121214;
    --surface: #1b1c20;
    --surface-2: #24262c;
    --line: #32353f;
    --text: #f2f2f5;
    --muted: #a2a7b5;
    --ok: #2e8b57;
    --warn: #b4690e;
    --err: #c94a4a;
    --info: #3a6ea5;
    --wd: #6c4fa3;
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: var(--bg); color: var(--text); font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  h1, h2, h3 { margin: 0 0 8px; }
  a { color: #8ab4f8; text-decoration: none; word-break: break-all; }
  a:hover { text-decoration: underline; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; margin-top: 6px; }
  .header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 18px; border-bottom: 1px solid var(--line); padding-bottom: 12px; }
  .banner { padding: 12px 14px; border-radius: 8px; margin-bottom: 18px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .banner-warn { background: #332514; border: 1px solid var(--warn); color: #ffd9a0; }
  .funnel-table { width: 100%; border-collapse: collapse; margin-bottom: 24px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .funnel-table th, .funnel-table td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--line); }
  .funnel-table th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; background: var(--surface-2); }
  .funnel-table td.num { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 15px; font-weight: 700; text-align: right; }
  .cards { display: flex; flex-direction: column; gap: 16px; }
  .card { display: grid; grid-template-columns: minmax(280px, 1fr) auto; gap: 20px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 16px; }
  @media (max-width: 860px) { .card { grid-template-columns: 1fr; } }
  .card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
  .facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px 14px; margin: 10px 0 0; }
  .facts dt { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .facts dd { margin: 2px 0 0; }
  .card-previews { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 14px; }
  figure { margin: 0; text-align: center; }
  figcaption { margin-top: 6px; font-size: 11px; color: var(--muted); }
  .preview-256 { width: 256px; height: 256px; border-radius: 10px; object-fit: cover; object-position: 50% 20%; background: var(--surface-2); border: 1px solid var(--line); display: block; }
  .preview-96 { width: 96px; height: 96px; border-radius: 9999px; object-fit: cover; object-position: 50% 20%; background: var(--surface-2); border: 1px solid var(--line); display: block; }
  .preview-empty { display: flex; align-items: center; justify-content: center; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; padding: 12px; }
  .preview-monogram { display: flex; align-items: center; justify-content: center; color: rgba(255, 255, 255, 0.95); font-weight: 700; font-size: 32px; letter-spacing: 0.03em; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 9999px; font-size: 11px; font-weight: 600; }
  .badge-ready, .badge-ok { background: #183d29; color: #8be2b0; border: 1px solid var(--ok); }
  .badge-missing { background: #2d2a1c; color: #ebd082; border: 1px solid #8a732a; }
  .badge-failed { background: #3f1d1d; color: #f6a0a0; border: 1px solid var(--err); }
  .badge-paused { background: #382613; color: #ffd089; border: 1px solid var(--warn); }
  .badge-info { background: #192d44; color: #9cc6f4; border: 1px solid var(--info); }
  .badge-wd { background: #2c2044; color: #cfb7ff; border: 1px solid var(--wd); }
  .badge-muted { background: var(--surface-2); color: var(--muted); border: 1px solid var(--line); }
  .err { color: #f6a0a0; margin-top: 4px; }
</style>
</head>
<body>
  <header class="header">
    <div>
      <h1>Canonical Artist Portraits — Sample Audit (Option B)</h1>
      <div class="muted">MusicBrainz <code>url-rels</code> &rarr; Spotify <code>/v1/artists/{id}</code> &rarr; Silent <code>missing</code> (zero DB/R2 writes)</div>
    </div>
    <div class="mono muted">Mode: ${escapeHtml(opts.mode)} · Generated: ${escapeHtml(opts.generatedAt)} · Spotify calls: ${spotifyCallsMade}</div>
  </header>

  ${pausedBanner}

  <section>
    <h2>Funnel Breakdown</h2>
    <table class="funnel-table" data-testid="funnel-table">
      <thead>
        <tr>
          <th>Stage / Bucket</th>
          <th>Detail</th>
          <th style="text-align:right;">Count</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Total sampled</td>
          <td class="muted">Artists evaluated (${funnel.noMbid} skipped with <code>no_mbid</code>)</td>
          <td class="num" data-metric="totalSampled">${funnel.totalSampled}</td>
        </tr>
        <tr>
          <td>MB direct Spotify link</td>
          <td class="muted">Active <code>open.spotify.com/artist/{id}</code> or <code>play.spotify.com/artist/{id}</code> url-rel</td>
          <td class="num" data-metric="mbDirectSpotifyLink">${funnel.mbDirectSpotifyLink}</td>
        </tr>
        <tr>
          <td>Spotify portrait found</td>
          <td class="muted">Hit rate: ${escapeHtml(hitRate)}% (${funnel.fastPathEligible} fast-path as-is, ${funnel.spotifyPortraitFound - funnel.fastPathEligible} env.IMAGES resize)</td>
          <td class="num" data-metric="spotifyPortraitFound">${funnel.spotifyPortraitFound}</td>
        </tr>
        <tr>
          <td>Missing (<code>no_spotify_rel</code>)</td>
          <td class="muted">Of which <strong data-metric="missingNoSpotifyRelWithWikidata">${funnel.missingNoSpotifyRelWithWikidata}</strong> had a passive <code>wikidata.org</code> relation in MB (zero extra requests)</td>
          <td class="num" data-metric="missingNoSpotifyRel">${funnel.missingNoSpotifyRel}</td>
        </tr>
        <tr>
          <td>Missing (<code>spotify_no_image</code>)</td>
          <td class="muted">Spotify artist link present, but no eligible square image</td>
          <td class="num" data-metric="missingSpotifyNoImage">${funnel.missingSpotifyNoImage}</td>
        </tr>
        <tr>
          <td>Errors / Paused</td>
          <td class="muted">${funnel.failed} failed · ${funnel.paused} paused (never falsely marked <code>missing</code>)</td>
          <td class="num" data-metric="errorsAndPaused">${funnel.errorsAndPaused}</td>
        </tr>
      </tbody>
    </table>
  </section>

  <section class="cards">
    <h2>Artists (${results.length})</h2>
    ${rowsHtml}
  </section>
</body>
</html>
`;
}

// Valid minimal binary payloads with genuine JPEG/PNG magic bytes for deterministic offline --fixture audits.
const FIXTURE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const FIXTURE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54,
  0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export async function runFixtureAudit(limit?: number): Promise<{
  resolution: ResolvePortraitsResult;
  funnel: PortraitFunnelSummary;
  html: string;
}> {
  const allFixtureArtists: PortraitResolveInput[] = [
    { key: 'porter robinson', name: 'Porter Robinson', mbid: '11111111-1111-4111-8111-111111111111' },
    { key: 'madeon', name: 'Madeon', mbid: '22222222-2222-4222-8222-222222222222' },
    { key: 'the blaze', name: 'The Blaze & Friends', mbid: '33333333-3333-4333-8333-333333333333' },
    { key: 'niche dj', name: 'Niche Local DJ', mbid: '44444444-4444-4444-8444-444444444444' },
    { key: 'no photo act', name: 'No Photo Act', mbid: '55555555-5555-4555-8555-555555555555' },
    { key: 'provisional opener', name: 'Provisional Opener', mbid: null },
  ];
  const artists = typeof limit === 'number' && limit > 0 ? allFixtureArtists.slice(0, limit) : allFixtureArtists;

  const mbPayloads: Record<string, unknown> = {
    '11111111-1111-4111-8111-111111111111': {
      relations: [
        { type: 'free streaming', 'target-type': 'url', url: { resource: 'https://open.spotify.com/artist/3dz0NnIZhtKKeXZxLOxCam' } },
        { type: 'wikidata', 'target-type': 'url', url: { resource: 'https://www.wikidata.org/wiki/Q1050602' } },
      ],
    },
    '22222222-2222-4222-8222-222222222222': {
      relations: [
        { type: 'streaming', 'target-type': 'url', url: { resource: 'https://play.spotify.com/artist/4pb4rqWSoGUgxm63xmJ8xc' } },
      ],
    },
    '33333333-3333-4333-8333-333333333333': {
      relations: [
        { type: 'wikidata', 'target-type': 'url', url: { resource: 'https://www.wikidata.org/wiki/Q28923510' } },
      ],
    },
    '44444444-4444-4444-8444-444444444444': {
      relations: [
        { type: 'official homepage', 'target-type': 'url', url: { resource: 'https://example.com/niche-dj' } },
      ],
    },
    '55555555-5555-4555-8555-555555555555': {
      relations: [
        { type: 'free streaming', 'target-type': 'url', url: { resource: 'https://open.spotify.com/artist/7777777777777777777777' } },
      ],
    },
  };

  const spotifyArtists: Record<string, unknown> = {
    '3dz0NnIZhtKKeXZxLOxCam': {
      id: '3dz0NnIZhtKKeXZxLOxCam',
      name: 'Porter Robinson',
      external_urls: { spotify: 'https://open.spotify.com/artist/3dz0NnIZhtKKeXZxLOxCam' },
      images: [
        { url: 'https://i.scdn.co/image/porter-640', width: 640, height: 640 },
        { url: 'https://i.scdn.co/image/porter-320', width: 320, height: 320 },
      ],
    },
    '4pb4rqWSoGUgxm63xmJ8xc': {
      id: '4pb4rqWSoGUgxm63xmJ8xc',
      name: 'Madeon',
      external_urls: { spotify: 'https://open.spotify.com/artist/4pb4rqWSoGUgxm63xmJ8xc' },
      images: [
        { url: 'https://i.scdn.co/image/madeon-png', width: 640, height: 640 },
      ],
    },
    '7777777777777777777777': {
      id: '7777777777777777777777',
      name: 'No Photo Act',
      external_urls: { spotify: 'https://open.spotify.com/artist/7777777777777777777777' },
      images: [],
    },
  };

  clearSpotifyTokenCache();

  const mockFetcher: Fetcher = {
    async get(url) {
      if (url.startsWith('https://musicbrainz.org/ws/2/artist/')) {
        const mbid = decodeURIComponent(url.slice('https://musicbrainz.org/ws/2/artist/'.length).split('?')[0]);
        const payload = mbPayloads[mbid] ?? { relations: [] };
        return { url, status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) };
      }
      if (url.startsWith('https://api.spotify.com/v1/artists/')) {
        const id = decodeURIComponent(url.slice('https://api.spotify.com/v1/artists/'.length).split('?')[0]);
        const found = spotifyArtists[id];
        if (!found) {
          return {
            url,
            status: 404,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: { status: 404, message: 'Non existing id' } }),
          };
        }
        return {
          url,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(found),
        };
      }
      throw new Error(`Unexpected fixture URL: ${url}`);
    },
  };

  const mockTokenFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ access_token: 'fixture-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const mockBinaryFetcher = async (url: string): Promise<FetchBinaryResponse> => {
    if (url.includes('madeon-png')) {
      return { url, status: 200, contentType: 'image/png', bytes: FIXTURE_PNG_BYTES };
    }
    return { url, status: 200, contentType: 'image/jpeg', bytes: FIXTURE_JPEG_BYTES };
  };

  const resolution = await resolveArtistPortraitBatch(artists, {
    fetcher: mockFetcher,
    quotaStore: createInMemoryQuotaStore(),
    downloadImages: true,
    binaryFetcher: mockBinaryFetcher,
    tokenFetch: mockTokenFetch,
    spotifyClientId: 'fixture-client-id',
    spotifyClientSecret: 'fixture-client-secret',
    waitTurn: async () => {},
    now: () => new Date('2026-12-07T00:00:00.000Z'),
  });

  const funnel = summarizeResolutionFunnel(resolution.results);
  const html = renderAuditHtml({
    mode: 'fixture (offline)',
    generatedAt: '2026-12-07T00:00:00.000Z',
    resolution,
    funnel,
  });

  return { resolution, funnel, html };
}

async function loadArtistsFromSupabase(args: AuditCliArgs): Promise<PortraitResolveInput[]> {
  const url = process.env.SUPABASE_URL?.trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) are required in live mode. Pass --fixture for an offline run.');
  }

  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (args.keys && args.keys.length > 0) {
    const { data, error } = await client
      .from('canonical_artists')
      .select('key, name, mbid')
      .in('key', args.keys);
    if (error) throw new Error(`Supabase read failed: ${error.message}`);
    const byKey = new Map<string, PortraitResolveInput>();
    for (const row of data ?? []) {
      byKey.set(row.key, { key: row.key, name: row.name, mbid: row.mbid });
    }
    return args.keys.map((k) => byKey.get(k) ?? { key: k, name: k, mbid: null });
  }

  const { data, error } = await client
    .from('canonical_artists')
    .select('key, name, mbid')
    .not('mbid', 'is', null)
    .order('key', { ascending: true })
    .limit(2000);
  if (error) throw new Error(`Supabase read failed: ${error.message}`);

  const rows: PortraitResolveInput[] = (data ?? []).map((r) => ({
    key: r.key,
    name: r.name,
    mbid: r.mbid,
  }));
  return sampleDiverseRows(rows, args.limit);
}

async function main(): Promise<void> {
  dotenv.config();
  const args = parseCliArgs(process.argv.slice(2));

  let html: string;
  let funnel: PortraitFunnelSummary;
  let pausedSummary: string | undefined;

  if (args.fixtureMode === 'builtin') {
    const out = await runFixtureAudit(args.limit);
    html = out.html;
    funnel = out.funnel;
    pausedSummary = out.resolution.paused?.reason;
  } else {
    const inputs: PortraitResolveInput[] =
      args.fixtureMode === 'file' && args.fixturePath
        ? (JSON.parse(await readFile(args.fixturePath, 'utf8')) as PortraitResolveInput[]).slice(0, args.limit)
        : await loadArtistsFromSupabase(args);

    const fetcher = createRateLimitedFetcher();
    const resolution = await resolveArtistPortraitBatch(inputs, {
      fetcher,
      quotaStore: createInMemoryQuotaStore(),
      downloadImages: true,
      binaryFetcher: fetchBinary,
    });
    funnel = summarizeResolutionFunnel(resolution.results);
    pausedSummary = resolution.paused?.reason;
    html = renderAuditHtml({
      mode: args.fixtureMode === 'file' ? `fixture-file (${args.fixturePath})` : 'live (read-only)',
      generatedAt: new Date().toISOString(),
      resolution,
      funnel,
    });
  }

  const outAbs = path.resolve(args.outPath);
  await mkdir(path.dirname(outAbs), { recursive: true });
  await writeFile(outAbs, html, 'utf8');

  console.log(`Portrait sample audit complete -> ${outAbs}`);
  console.log(
    `Sampled: ${funnel.totalSampled} | MB Spotify link: ${funnel.mbDirectSpotifyLink} | Ready: ${funnel.spotifyPortraitFound} | ` +
      `Missing (no_spotify_rel): ${funnel.missingNoSpotifyRel} (with Wikidata rel: ${funnel.missingNoSpotifyRelWithWikidata}) | ` +
      `Missing (spotify_no_image): ${funnel.missingSpotifyNoImage} | Errors/Paused: ${funnel.errorsAndPaused}` +
      (pausedSummary ? ` [PAUSED: ${pausedSummary}]` : ''),
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('portrait-sample-audit failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
