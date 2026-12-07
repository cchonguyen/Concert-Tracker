import { Fetcher, FetchResponse } from './types';
import { currentBudget } from './budget';

// Minimum spacing between requests per host. MusicBrainz bans clients that
// exceed 1 req/s; the others are kept polite.
// Hosts that retry a 429 or 503 by default (up to two more tries, waiting as the server asks).
const RETRY_HOSTS = new Set(['musicbrainz.org', 'api.setlist.fm']);

export const HOST_INTERVAL_MS: Record<string, number> = {
  'api.search.brave.com': 1100,
  'musicbrainz.org': 1500,
  'api.setlist.fm': 600,
  'app.ticketmaster.com': 300,
  'clashfinder.com': 1000,
  'archive.org': 1000,
  'web.archive.org': 1000,
  'geocoding-api.open-meteo.com': 200,
  'archive-api.open-meteo.com': 200,
  'accounts.spotify.com': 500,
  'api.spotify.com': 300,
  'i.scdn.co': 200,
};
const DEFAULT_INTERVAL_MS = 500;

export function userAgent(): string {
  const contact = process.env.CONTACT_EMAIL || 'set-CONTACT_EMAIL@example.com';
  return `StubSetsConcertTracker/2.0 ( ${contact} )`;
}

// Query parameters that carry credentials. Job logs are shown in the UI and
// stored in the database, so URLs are redacted before they reach a message.
const SECRET_PARAMS = /^(api_?key|key|token|access_token|authPublicKey|auth_?key|secret|signature)$/i;

export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_PARAMS.test(name)) url.searchParams.set(name, 'REDACTED');
    }
    return url.toString();
  } catch {
    return raw.replace(/([?&](?:api_?key|key|token|authPublicKey)=)[^&\s]+/gi, '$1REDACTED');
  }
}

export const SECRET_ENV = [
  'GEMINI_API_KEY',
  'TICKETMASTER_API_KEY',
  'SETLISTFM_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'CLASHFINDER_PUBLIC_KEY',
  'CLASHFINDER_PRIVATE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'SUPABASE_JWT_SECRET',
  'IMPORT_TOKEN',
  'GOOGLE_CLIENT_SECRET',
  'SHEETS_TOKEN_ENC_KEY',
  'GOOGLE_PICKER_API_KEY',
  'RESEND_API_KEY',
  'EMAIL_UNSUBSCRIBE_SECRET',
  'SPOTIFY_CLIENT_SECRET',
];

// Last line of defence for text shown to people: removes configured secret
// values and credential query parameters wherever they appear.
export function redactSecrets(text: string): string {
  let out = text.replace(/https?:\/\/[^\s"'<>]+/g, (u) => redactUrl(u));
  for (const name of SECRET_ENV) {
    const value = process.env[name];
    if (value && value.length >= 8) out = out.split(value).join('REDACTED');
  }
  return out;
}

export class HttpError extends Error {
  public readonly url: string;

  constructor(
    public readonly status: number,
    url: string,
    message?: string,
  ) {
    const safeUrl = redactUrl(url);
    super(message || `HTTP ${status} for ${safeUrl}`);
    this.url = safeUrl;
  }
}

// Lineup URLs come from user input and search results, so refuse anything
// that points back into the server's own network.
export function assertPublicHttpUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Refusing non-web URL: ${raw}`);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    /^(0|10|127)\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(::1?|::ffff:.*|f[cd][0-9a-f]{2}:.*|fe80:.*)$/.test(host) ||
    /^\d+$/.test(host);
  if (privateHost) throw new Error(`Refusing private or local address: ${url.hostname}`);
  return url;
}

// AXS is never fetched (AGENTS.md). Checked on the first URL and on every redirect hop.
// The optional trailing dot is covered so "axs.com." cannot slip past.
const AXS_HOST_RE = /(^|\.)axs\.com\.?$/i;
function assertNotAxs(url: URL): void {
  if (AXS_HOST_RE.test(url.hostname)) throw new Error('AXS pages are never fetched.');
}

const DEFAULT_MAX_BYTES = 3145728;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Follows redirects by hand, so each hop is checked as a public address and
// charged to the budget. A fourth redirect is refused.
async function fetchFollowingRedirects(
  start: string,
  host: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<{ res: Response; url: string }> {
  let target = start;
  for (let hops = 0; ; hops++) {
    currentBudget()?.take();
    const res = await fetchImpl(target, { ...init, redirect: 'manual' }).catch((err) => {
      if (init.signal?.aborted) throw err;
      const cause = (err as { cause?: { code?: string } })?.cause?.code;
      throw new Error(`Could not reach ${host}${cause ? ` (${cause})` : ''}: ${err instanceof Error ? err.message : String(err)}`);
    });
    const location = res.headers.get('location');
    if (!REDIRECT_STATUSES.has(res.status) || !location) return { res, url: target };
    if (hops >= MAX_REDIRECTS) throw new Error(`Too many redirects for ${host}`);
    await res.body?.cancel().catch(() => undefined);
    const next = assertPublicHttpUrl(new URL(location, target).toString());
    assertNotAxs(next);
    target = next.toString();
  }
}

// Reads at most maxBytes. The rest of the stream is cancelled, not read.
async function readCapped(res: Response, maxBytes: number): Promise<{ body: string; truncated: boolean }> {
  if (!res.body) return { body: '', truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { body: new TextDecoder().decode(bytes), truncated };
}

export function createRateLimitedFetcher(): Fetcher {
  const nextSlot = new Map<string, number>();

  async function waitTurn(host: string): Promise<void> {
    const interval = HOST_INTERVAL_MS[host] ?? DEFAULT_INTERVAL_MS;
    const now = Date.now();
    const slot = Math.max(now, nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + interval);
    if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
  }

  return {
    async get(url, init = {}): Promise<FetchResponse> {
      const parsed = assertPublicHttpUrl(url);
      assertNotAxs(parsed);
      const host = parsed.hostname.replace(/^www\./, '');
      // setlist.fm answers 429 when lookups run close together (its spacing is per Worker instance), so it retries too.
      const maxRetries = init.maxRetries ?? (RETRY_HOSTS.has(host) ? 2 : 0);
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        await waitTurn(host);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), init.timeoutMs ?? 15000);
        try {
          const { res, url: finalUrl } = await fetchFollowingRedirects(url, host, {
            signal: controller.signal,
            headers: { 'User-Agent': userAgent(), ...init.headers },
          });
          const maxBytes = init.maxBytes ?? DEFAULT_MAX_BYTES;
          const declared = res.headers.get('content-length');
          if (declared !== null && Number(declared) > maxBytes) {
            await res.body?.cancel().catch(() => undefined);
            throw new Error(`Response from ${host} is larger than ${maxBytes} bytes`);
          }
          const headers: Record<string, string> = {};
          res.headers.forEach((v, k) => (headers[k] = v));
          const { body, truncated } = await readCapped(res, maxBytes);
          const response: FetchResponse = {
            url: finalUrl,
            status: res.status,
            headers,
            body,
            ...(truncated ? { truncated } : {}),
          };

          if ((res.status === 503 || res.status === 429) && attempt < maxRetries) {
            const retryHeader = headers['retry-after'];
            const retrySeconds = retryHeader ? Number(retryHeader) : NaN;
            const delayMs = !Number.isNaN(retrySeconds) && retrySeconds > 0
              ? Math.min(retrySeconds * 1000, 10000)
              : 2000 * Math.pow(2, attempt);
            nextSlot.set(host, Math.max(nextSlot.get(host) ?? 0, Date.now() + delayMs));
            await new Promise((r) => setTimeout(r, delayMs));
            continue;
          }

          return response;
        } finally {
          clearTimeout(timeout);
        }
      }
      throw new Error(`Exceeded max retries for ${host}`);
    },
  };
}

export function parseJson<T>(res: FetchResponse): T {
  if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, res.url);
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new HttpError(res.status, res.url, `Invalid JSON from ${redactUrl(res.url)}`);
  }
}

export function logServerError(label: string, err: unknown): void {
  const detail = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(`${label}:`, redactSecrets(detail));
}

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
export const ALLOWED_IMAGE_MIMES: ReadonlySet<AllowedImageMime> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
export const DEFAULT_BINARY_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_BINARY_TIMEOUT_MS = 10_000;

export type BinaryFetchErrorCode =
  | 'download_too_large'
  | 'invalid_mime'
  | 'http_error'
  | 'timeout'
  | 'fetch_error';

export class BinaryFetchError extends Error {
  public readonly url: string;

  constructor(
    public readonly code: BinaryFetchErrorCode,
    url: string,
    message: string,
    public readonly status?: number,
  ) {
    const safeUrl = redactUrl(url);
    super(message);
    this.url = safeUrl;
  }
}

// Validates file signature magic bytes for JPEG, PNG, and WebP so misconfigured
// HTML/JSON responses served with image/* headers are rejected before storage.
export function detectImageMime(bytes: Uint8Array): AllowedImageMime | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }
  return null;
}

export interface FetchBinaryOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  allowedMimes?: ReadonlySet<string>;
  waitTurn?: (host: string) => Promise<void>;
  fetchImpl?: typeof fetch;
}

export interface FetchBinaryResponse {
  url: string;
  status: number;
  contentType: AllowedImageMime;
  bytes: Uint8Array;
}

const binaryNextSlot = new Map<string, number>();

async function waitBinaryTurn(host: string): Promise<void> {
  const interval = HOST_INTERVAL_MS[host] ?? DEFAULT_INTERVAL_MS;
  const now = Date.now();
  const slot = Math.max(now, binaryNextSlot.get(host) ?? 0);
  binaryNextSlot.set(host, slot + interval);
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

async function readBinaryCapped(res: Response, maxBytes: number, url: string): Promise<Uint8Array> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new BinaryFetchError('download_too_large', url, `Binary response exceeds ${maxBytes} bytes`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BinaryFetchError('download_too_large', url, `Binary response exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Binary image download helper sharing the same SSRF, AXS, redirect, spacing,
// and budget guards as createRateLimitedFetcher(), without decoding through TextDecoder.
export async function fetchBinary(url: string, opts: FetchBinaryOptions = {}): Promise<FetchBinaryResponse> {
  const parsed = assertPublicHttpUrl(url);
  assertNotAxs(parsed);
  const host = parsed.hostname.replace(/^www\./, '');
  const maxBytes = opts.maxBytes ?? DEFAULT_BINARY_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_BINARY_TIMEOUT_MS;
  const allowedMimes = opts.allowedMimes ?? ALLOWED_IMAGE_MIMES;
  const wait = opts.waitTurn ?? waitBinaryTurn;

  await wait(host);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    let finalUrl: string;
    try {
      const out = await fetchFollowingRedirects(
        url,
        host,
        {
          signal: controller.signal,
          headers: { 'User-Agent': userAgent(), ...opts.headers },
        },
        opts.fetchImpl ?? fetch,
      );
      res = out.res;
      finalUrl = out.url;
    } catch (err) {
      if (controller.signal.aborted) {
        throw new BinaryFetchError('timeout', url, `Timed out downloading ${redactUrl(url)} after ${timeoutMs}ms`);
      }
      if (err instanceof BinaryFetchError) throw err;
      throw new BinaryFetchError(
        'fetch_error',
        url,
        err instanceof Error ? err.message : String(err),
      );
    }

    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => undefined);
      throw new BinaryFetchError(
        'http_error',
        finalUrl,
        `HTTP ${res.status} for ${redactUrl(finalUrl)}`,
        res.status,
      );
    }

    const rawContentType = res.headers.get('content-type') ?? '';
    const contentType = rawContentType.split(';')[0].trim().toLowerCase();
    if (!allowedMimes.has(contentType)) {
      await res.body?.cancel().catch(() => undefined);
      throw new BinaryFetchError(
        'invalid_mime',
        finalUrl,
        `Unsupported Content-Type "${contentType || '(none)'}" for ${redactUrl(finalUrl)}`,
      );
    }

    const declared = res.headers.get('content-length');
    if (declared !== null && declared.trim() !== '') {
      const declaredNum = Number(declared);
      if (Number.isFinite(declaredNum) && declaredNum > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new BinaryFetchError(
          'download_too_large',
          finalUrl,
          `Response from ${host} is larger than ${maxBytes} bytes`,
        );
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = await readBinaryCapped(res, maxBytes, finalUrl);
    } catch (err) {
      if (controller.signal.aborted) {
        throw new BinaryFetchError('timeout', finalUrl, `Timed out reading ${redactUrl(finalUrl)} after ${timeoutMs}ms`);
      }
      if (err instanceof BinaryFetchError) throw err;
      throw new BinaryFetchError('fetch_error', finalUrl, err instanceof Error ? err.message : String(err));
    }

    const detected = detectImageMime(bytes);
    if (!detected || !allowedMimes.has(detected) || detected !== contentType) {
      throw new BinaryFetchError(
        'invalid_mime',
        finalUrl,
        `Magic bytes (${detected ?? 'unknown'}) do not match Content-Type "${contentType}" for ${redactUrl(finalUrl)}`,
      );
    }

    return {
      url: finalUrl,
      status: res.status,
      contentType: detected,
      bytes,
    };
  } finally {
    clearTimeout(timer);
  }
}
