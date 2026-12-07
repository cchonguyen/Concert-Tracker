import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  PORTRAIT_CROP_GRAVITY,
  PORTRAIT_FAST_PATH_MAX_BYTES,
  PORTRAIT_PRIMARY_QUALITY,
  PORTRAIT_PRIMARY_SIZE,
  PORTRAIT_THUMB_QUALITY,
  PORTRAIT_THUMB_SIZE,
  PortraitResizeError,
  parseImageDimensions,
  preparePortraitVariants,
  sha256Hex,
  type PortraitImageOutputOptions,
  type PortraitImageTransform,
  type PortraitImagesBinding,
} from '../src/server/portraits/resize.ts';
import {
  PORTRAIT_CACHE_CONTROL,
  contentTypeForPortraitKey,
  createDiskPortraitStorage,
  createR2PortraitStorage,
  isValidPortraitObjectKey,
  type R2BucketLike,
  type R2ObjectBodyLike,
} from '../src/server/portraits/storage.ts';
import { handlePortraitAssetRequest } from '../src/server/portraits/routes.ts';
import { frontDoor } from '../src/server/share/door.ts';
import { PUBLIC_PREFIXES, SITE_ORIGIN, robotsTxt } from '../src/server/site/publicPaths.ts';

// --- Minimal valid binary fixtures for JPEG, PNG, and WebP ---

function makeJpeg(
  width: number,
  height: number,
  opts: { sofMarker?: number; padBytes?: number; includeApp0?: boolean } = {},
): Uint8Array {
  const sofMarker = opts.sofMarker ?? 0xc0; // SOF0
  const chunks: number[] = [0xff, 0xd8]; // SOI
  if (opts.includeApp0) {
    // APP0 segment with 4-byte payload (len = 6)
    chunks.push(0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46);
  }
  // Optional JPEG fill 0xFF byte before SOF marker
  chunks.push(0xff, 0xff, sofMarker);
  // SOF segment length = 11 (2 len + 1 precision + 2 height + 2 width + 1 components + 3 comp info)
  chunks.push(
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
  );
  // Optional COM segment to pad payload size cleanly without corrupting JPEG structure
  let remaining = opts.padBytes ?? 0;
  while (remaining > 0) {
    const chunkPayload = Math.min(remaining, 60_000);
    const segLen = chunkPayload + 2;
    chunks.push(0xff, 0xfe, (segLen >> 8) & 0xff, segLen & 0xff);
    for (let i = 0; i < chunkPayload; i++) chunks.push(0x41);
    remaining -= chunkPayload;
  }
  chunks.push(0xff, 0xd9); // EOI
  return new Uint8Array(chunks);
}

function makePng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(33);
  // PNG signature
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  buf[25] = 6; // color type RGBA
  return buf;
}

function makeWebpVp8(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
  view.setUint32(16, 10, true);
  // 3-byte frame tag (bit 0 = 0 -> keyframe) + 3-byte start code 9D 01 2A
  buf.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a], 20);
  view.setUint16(26, width & 0x3fff, true);
  view.setUint16(28, height & 0x3fff, true);
  return buf;
}

function makeWebpVp8l(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(25);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 17, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x4c], 12); // "VP8L"
  view.setUint32(16, 5, true);
  buf[20] = 0x2f; // VP8L signature
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  view.setUint32(21, bits >>> 0, true);
  return buf;
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 22, true);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  view.setUint32(16, 10, true);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

interface RecordedImageCall {
  inputBytes: number;
  transform: PortraitImageTransform;
  output: PortraitImageOutputOptions;
}

function createMockImagesBinding(outputs: { primary: Uint8Array; thumb: Uint8Array }): {
  binding: PortraitImagesBinding;
  calls: RecordedImageCall[];
} {
  const calls: RecordedImageCall[] = [];
  const binding: PortraitImagesBinding = {
    input(stream) {
      let capturedTransform: PortraitImageTransform = {};
      const transformer = {
        transform(opts: PortraitImageTransform) {
          capturedTransform = { ...capturedTransform, ...opts };
          return transformer;
        },
        async output(outputOpts: PortraitImageOutputOptions) {
          const reader = stream.getReader();
          let total = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
          }
          calls.push({
            inputBytes: total,
            transform: capturedTransform,
            output: outputOpts,
          });
          const payload = capturedTransform.width === 96 ? outputs.thumb : outputs.primary;
          return {
            response: () => new Response(new Uint8Array(payload), { status: 200 }),
          };
        },
      };
      return transformer;
    },
  };
  return { binding, calls };
}

function createMockR2Bucket(): {
  bucket: R2BucketLike;
  puts: Array<{ key: string; contentType?: string; cacheControl?: string; size: number }>;
  gets: string[];
  deletes: string[];
} {
  const objects = new Map<string, { bytes: Uint8Array; etag: string }>();
  const puts: Array<{ key: string; contentType?: string; cacheControl?: string; size: number }> = [];
  const gets: string[] = [];
  const deletes: string[] = [];

  const bucket: R2BucketLike = {
    async get(key: string): Promise<R2ObjectBodyLike | null> {
      gets.push(key);
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
        size: entry.bytes.byteLength,
        async arrayBuffer() {
          return new Uint8Array(entry.bytes).buffer;
        },
      };
    },
    async put(key, value, options) {
      const bytes =
        value instanceof Uint8Array
          ? new Uint8Array(value)
          : new Uint8Array(value as ArrayBuffer);
      const etag = await sha256Hex(bytes);
      objects.set(key, { bytes, etag });
      puts.push({
        key,
        contentType: options?.httpMetadata?.contentType,
        cacheControl: options?.httpMetadata?.cacheControl,
        size: bytes.byteLength,
      });
      return { key, etag };
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        deletes.push(k);
        objects.delete(k);
      }
    },
  };
  return { bucket, puts, gets, deletes };
}

// --- 1. Pure-TS binary dimension parser ---

test('parseImageDimensions parses JPEG SOF0/SOF1/SOF2, PNG IHDR, and WebP VP8/VP8L/VP8X', () => {
  assert.deepEqual(
    parseImageDimensions(makeJpeg(320, 320, { sofMarker: 0xc0, includeApp0: true }), 'image/jpeg'),
    { width: 320, height: 320 },
  );
  assert.deepEqual(
    parseImageDimensions(makeJpeg(640, 480, { sofMarker: 0xc1 }), 'image/jpeg'),
    { width: 640, height: 480 },
  );
  assert.deepEqual(
    parseImageDimensions(makeJpeg(500, 625, { sofMarker: 0xc2, includeApp0: true }), 'image/jpeg'),
    { width: 500, height: 625 },
  );
  assert.deepEqual(parseImageDimensions(makePng(1024, 768), 'image/png'), {
    width: 1024,
    height: 768,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8(300, 300), 'image/webp'), {
    width: 300,
    height: 300,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8l(400, 420), 'image/webp'), {
    width: 400,
    height: 420,
  });
  assert.deepEqual(parseImageDimensions(makeWebpVp8x(1920, 1080), 'image/webp'), {
    width: 1920,
    height: 1080,
  });
});

test('parseImageDimensions rejects truncated/corrupt headers and images smaller than 64x64', () => {
  for (const [buf, mime] of [
    [new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'],
    [new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg'],
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'],
    [new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), 'image/webp'],
  ] as const) {
    assert.throws(
      () => parseImageDimensions(buf, mime),
      (err: unknown) => err instanceof PortraitResizeError && err.code === 'invalid_image_header',
    );
  }

  for (const [buf, mime] of [
    [makeJpeg(63, 64), 'image/jpeg'],
    [makeJpeg(64, 63), 'image/jpeg'],
    [makePng(32, 32), 'image/png'],
    [makeWebpVp8(48, 48), 'image/webp'],
    [makeWebpVp8l(63, 100), 'image/webp'],
    [makeWebpVp8x(100, 63), 'image/webp'],
  ] as const) {
    assert.throws(
      () => parseImageDimensions(buf, mime),
      (err: unknown) => err instanceof PortraitResizeError && err.code === 'image_too_small',
    );
  }
});

// --- 2. preparePortraitVariants (fast path, env.IMAGES, Node fallback) ---

test('preparePortraitVariants uses store-as-is fast path for compact square Spotify JPEG/WebP and skips env.IMAGES', async () => {
  const jpeg = makeJpeg(320, 320, { includeApp0: true });
  const mock = createMockImagesBinding({
    primary: makeWebpVp8(256, 256),
    thumb: makeWebpVp8(96, 96),
  });

  const res = await preparePortraitVariants(
    { bytes: jpeg, mime: 'image/jpeg', source: 'spotify' },
    { images: mock.binding },
  );
  const expectedHash = await sha256Hex(jpeg);

  assert.equal(res.mode, 'fast_path');
  assert.equal(mock.calls.length, 0, 'env.IMAGES must not be invoked on fast path');
  assert.equal(res.hash, expectedHash);
  assert.equal(res.hash.length, 32);
  assert.equal(res.portraitKey, `artists/${expectedHash}.jpg`);
  assert.equal(res.portraitKey96, undefined);
  assert.equal(res.width, 320);
  assert.equal(res.height, 320);
  assert.equal(res.mime, 'image/jpeg');
  assert.equal(res.variants.length, 1);
  assert.deepEqual(res.variants[0].bytes, jpeg);

  // Near-square WebP within 1.05 ratio also qualifies
  const webp = makeWebpVp8(300, 315); // 315/300 = 1.05
  const webpRes = await preparePortraitVariants(
    { bytes: webp, mime: 'image/webp', source: 'spotify' },
    { images: mock.binding },
  );
  assert.equal(webpRes.mode, 'fast_path');
  assert.equal(mock.calls.length, 0);
  assert.match(webpRes.portraitKey, /^artists\/[0-9a-f]{32}\.webp$/);
});

test('preparePortraitVariants invokes env.IMAGES for non-square, oversized, PNG, and manual uploads', async () => {
  const primaryWebp = makeWebpVp8(256, 256);
  const thumbWebp = makeWebpVp8(96, 96);
  const expectedHash = await sha256Hex(primaryWebp);

  const cases: Array<{ label: string; bytes: Uint8Array; mime: string; source: 'spotify' | 'manual' }> = [
    { label: 'non-square (>1.05)', bytes: makeJpeg(400, 300), mime: 'image/jpeg', source: 'spotify' },
    { label: 'oversized dimension (>640)', bytes: makeJpeg(800, 800), mime: 'image/jpeg', source: 'spotify' },
    {
      label: 'oversized payload (>150KB)',
      bytes: makeJpeg(320, 320, { padBytes: PORTRAIT_FAST_PATH_MAX_BYTES + 1024 }),
      mime: 'image/jpeg',
      source: 'spotify',
    },
    { label: 'PNG source', bytes: makePng(320, 320), mime: 'image/png', source: 'spotify' },
    { label: 'manual upload (even compact square JPEG)', bytes: makeJpeg(320, 320), mime: 'image/jpeg', source: 'manual' },
  ];

  for (const c of cases) {
    const mock = createMockImagesBinding({ primary: primaryWebp, thumb: thumbWebp });
    const res = await preparePortraitVariants(
      { bytes: c.bytes, mime: c.mime, source: c.source },
      { images: mock.binding },
    );

    assert.equal(res.mode, 'images_binding', c.label);
    assert.equal(mock.calls.length, 2, `${c.label}: expected 256px and 96px transforms`);
    assert.deepEqual(mock.calls[0].transform, {
      width: PORTRAIT_PRIMARY_SIZE,
      height: PORTRAIT_PRIMARY_SIZE,
      fit: 'cover',
      gravity: PORTRAIT_CROP_GRAVITY,
    });
    assert.deepEqual(mock.calls[0].output, {
      format: 'image/webp',
      quality: PORTRAIT_PRIMARY_QUALITY,
    });
    assert.deepEqual(mock.calls[1].transform, {
      width: PORTRAIT_THUMB_SIZE,
      height: PORTRAIT_THUMB_SIZE,
      fit: 'cover',
      gravity: PORTRAIT_CROP_GRAVITY,
    });
    assert.deepEqual(mock.calls[1].output, {
      format: 'image/webp',
      quality: PORTRAIT_THUMB_QUALITY,
    });
    assert.equal(res.hash, expectedHash, `${c.label}: hash must come from 256px WebP bytes`);
    assert.equal(res.portraitKey, `artists/${expectedHash}-256.webp`);
    assert.equal(res.portraitKey96, `artists/${expectedHash}-96.webp`);
    assert.equal(res.mime, 'image/webp');
    assert.equal(res.width, 256);
    assert.equal(res.height, 256);
    assert.equal(res.variants.length, 2);
  }
});

test('preparePortraitVariants falls back cleanly in local Node dev when env.IMAGES is absent', async () => {
  const png = makePng(512, 384);
  const res = await preparePortraitVariants({ bytes: png, mime: 'image/png', source: 'manual' });
  const expectedHash = await sha256Hex(png);

  assert.equal(res.mode, 'node_fallback');
  assert.equal(res.portraitKey, `artists/${expectedHash}.png`);
  assert.equal(res.portraitKey96, undefined);
  assert.equal(res.width, 512);
  assert.equal(res.height, 384);
  assert.equal(res.mime, 'image/png');
  assert.equal(res.variants.length, 1);

  // Rejects mismatched MIME, non-image bytes, <64x64, and >maxInputBytes even without env.IMAGES
  await assert.rejects(
    () => preparePortraitVariants({ bytes: png, mime: 'image/jpeg', source: 'manual' }),
    (err: unknown) => err instanceof PortraitResizeError && err.code === 'invalid_mime',
  );
  await assert.rejects(
    () => preparePortraitVariants({ bytes: new TextEncoder().encode('<html>nope</html>'), source: 'manual' }),
    (err: unknown) => err instanceof PortraitResizeError && err.code === 'invalid_mime',
  );
  await assert.rejects(
    () => preparePortraitVariants({ bytes: makePng(32, 32), source: 'manual' }),
    (err: unknown) => err instanceof PortraitResizeError && err.code === 'image_too_small',
  );
  await assert.rejects(
    () => preparePortraitVariants({ bytes: png, source: 'manual' }, { maxInputBytes: 10 }),
    (err: unknown) => err instanceof PortraitResizeError && err.code === 'download_too_large',
  );
});

// --- 3. Storage (R2 & Disk) + key validation ---

test('isValidPortraitObjectKey and contentTypeForPortraitKey enforce strict key grammar', () => {
  const validKey = 'artists/0123456789abcdef0123456789abcdef-256.webp';
  assert.equal(isValidPortraitObjectKey(validKey), true);
  assert.equal(isValidPortraitObjectKey('artists/0123456789abcdef-96.webp'), true);
  assert.equal(isValidPortraitObjectKey('artists/0123456789abcdef0123456789abcdef.jpg'), true);
  assert.equal(isValidPortraitObjectKey('artists/0123456789abcdef0123456789abcdef.png'), true);
  assert.equal(contentTypeForPortraitKey(validKey), 'image/webp');
  assert.equal(contentTypeForPortraitKey('artists/0123456789abcdef.jpg'), 'image/jpeg');
  assert.equal(contentTypeForPortraitKey('artists/0123456789abcdef.png'), 'image/png');

  for (const bad of [
    '',
    'artists/short.jpg',
    'artists/0123456789ABCDEF0123456789ABCDEF.jpg', // uppercase
    'artists/0123456789abcdef-128.webp', // invalid size suffix
    'artists/0123456789abcdef.gif', // invalid ext
    'artists/../secret.jpg',
    'artists/%2e%2e/0123456789abcdef.jpg',
    '/artists/0123456789abcdef.jpg',
    'other/0123456789abcdef.jpg',
  ]) {
    assert.equal(isValidPortraitObjectKey(bad), false, bad);
    assert.equal(contentTypeForPortraitKey(bad), null, bad);
  }
});

test('createDiskPortraitStorage round-trips objects and rejects traversal keys', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stubsets-portraits-'));
  try {
    const storage = createDiskPortraitStorage(tmpDir);
    const bytes = makeJpeg(320, 320);
    const hash = await sha256Hex(bytes);
    const key = `artists/${hash}.jpg`;

    assert.equal(await storage.get(key), null);
    await storage.put(key, bytes, 'image/jpeg');

    const loaded = await storage.get(key);
    assert.ok(loaded);
    assert.deepEqual(loaded.bytes, bytes);
    assert.equal(loaded.contentType, 'image/jpeg');
    assert.equal(loaded.etag, hash);
    assert.equal(loaded.size, bytes.byteLength);

    // File is stored under <baseDir>/portraits/artists/<hash>.jpg
    const stat = await fs.stat(path.join(tmpDir, 'portraits', 'artists', `${hash}.jpg`));
    assert.equal(stat.size, bytes.byteLength);

    // Traversal & malformed keys are rejected
    assert.equal(await storage.get('artists/../escape.jpg'), null);
    await assert.rejects(() => storage.put('artists/../escape.jpg', bytes, 'image/jpeg'));
    await assert.rejects(() => storage.delete('artists/../escape.jpg'));

    await storage.delete(key);
    assert.equal(await storage.get(key), null);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('createR2PortraitStorage sets immutable cacheControl and contentType on put and round-trips', async () => {
  const { bucket, puts, gets, deletes } = createMockR2Bucket();
  const storage = createR2PortraitStorage(bucket);
  const bytes = makeWebpVp8(256, 256);
  const hash = await sha256Hex(bytes);
  const key = `artists/${hash}-256.webp`;

  await storage.put(key, bytes, 'image/webp');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].key, key);
  assert.equal(puts[0].contentType, 'image/webp');
  assert.equal(puts[0].cacheControl, PORTRAIT_CACHE_CONTROL);

  const loaded = await storage.get(key);
  assert.ok(loaded);
  assert.deepEqual(loaded.bytes, bytes);
  assert.equal(loaded.contentType, 'image/webp');
  assert.equal(loaded.etag, hash);

  // Invalid keys never touch R2
  const getsBefore = gets.length;
  assert.equal(await storage.get('artists/%2e%2e/secret.webp'), null);
  assert.equal(gets.length, getsBefore);
  await assert.rejects(() => storage.put('artists/../bad.webp', bytes, 'image/webp'));

  await storage.delete(key);
  assert.deepEqual(deletes, [key]);
  assert.equal(await storage.get(key), null);
});

// --- 4. handlePortraitAssetRequest ---

test('handlePortraitAssetRequest serves GET, HEAD, 304, 405, traversal 404, and preview null-storage 404', async () => {
  const { bucket, gets } = createMockR2Bucket();
  const storage = createR2PortraitStorage(bucket);
  const bytes = makeWebpVp8(256, 256);
  const hash = await sha256Hex(bytes);
  const key = `artists/${hash}-256.webp`;
  await storage.put(key, bytes, 'image/webp');

  const url = `https://stubsets.com/portraits/${key}`;

  // GET 200 with exact headers
  const getRes = await handlePortraitAssetRequest(new Request(url, { method: 'GET' }), storage);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('content-type'), 'image/webp');
  assert.equal(getRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(getRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(getRes.headers.get('etag'), `"${hash}"`);
  assert.deepEqual(new Uint8Array(await getRes.arrayBuffer()), bytes);

  // HEAD 200 with identical headers and empty body
  const headRes = await handlePortraitAssetRequest(new Request(url, { method: 'HEAD' }), storage);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'image/webp');
  assert.equal(headRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(headRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headRes.headers.get('etag'), `"${hash}"`);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // If-None-Match -> 304 Not Modified
  const notMod = await handlePortraitAssetRequest(
    new Request(url, { method: 'GET', headers: { 'If-None-Match': `"${hash}"` } }),
    storage,
  );
  assert.equal(notMod.status, 304);
  assert.equal(notMod.headers.get('etag'), `"${hash}"`);
  assert.equal((await notMod.arrayBuffer()).byteLength, 0);

  // POST/PUT/DELETE -> 405 Method Not Allowed with Allow: GET, HEAD
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await handlePortraitAssetRequest(new Request(url, { method }), storage);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET, HEAD', method);
  }

  // Malformed / traversal / encoded-dot keys -> 404 WITHOUT touching storage
  const getsBeforeInvalid = gets.length;
  for (const badPath of [
    '/portraits/',
    '/portraits/artists/../secret.jpg',
    '/portraits/artists/%2e%2e/0123456789abcdef.jpg',
    '/portraits/artists/not-hex-hash.webp',
    '/portraits/artists/0123456789abcdef.svg',
  ]) {
    const res = await handlePortraitAssetRequest(
      new Request(`https://stubsets.com${badPath}`, { method: 'GET' }),
      storage,
    );
    assert.equal(res.status, 404, badPath);
  }
  assert.equal(gets.length, getsBeforeInvalid, 'invalid keys must not query R2/disk storage');

  // Missing valid key -> 404
  const missing = await handlePortraitAssetRequest(
    new Request('https://stubsets.com/portraits/artists/ffffffffffffffffffffffffffffffff.webp'),
    storage,
  );
  assert.equal(missing.status, 404);

  // Null storage (PR preview without PORTRAITS_BUCKET) -> 404
  const preview = await handlePortraitAssetRequest(new Request(url, { method: 'GET' }), null);
  assert.equal(preview.status, 404);
});

// --- 5. Public paths, frontDoor, wrangler.jsonc, and worker/index.ts parity ---

test('/portraits/ is public in frontDoor, disallowed in robots.txt, and blocks traversal to /api', async () => {
  assert.ok(PUBLIC_PREFIXES.includes('/portraits/'));
  assert.match(robotsTxt(SITE_ORIGIN), /^Disallow: \/portraits\/$/m);

  const access = { teamDomain: 'https://team.cloudflareaccess.com', aud: 'aud-tag' };
  const open = await frontDoor(
    new Request('https://stubsets.com/portraits/artists/0123456789abcdef0123456789abcdef.webp'),
    { store: async () => ({}) as never, access },
  );
  assert.equal(open, null, 'portrait asset path passes frontDoor without Access token');

  const traversal = await frontDoor(
    new Request('https://stubsets.com/portraits/../api/events'),
    { store: async () => ({}) as never, access },
  );
  assert.equal(traversal?.status, 403, 'traversal from /portraits/ to /api must still be refused');
});

test('wrangler.jsonc binds stubsets-portraits + IMAGES, runs worker first on /portraits/*, and isolates previews', () => {
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.ok(wrangler.includes('"binding": "PORTRAITS_BUCKET"'));
  assert.ok(wrangler.includes('"bucket_name": "stubsets-portraits"'));
  assert.ok(wrangler.includes('"images": { "binding": "IMAGES" }'));

  const first = wrangler.match(/"run_worker_first":\s*(\[[^\]]*\])/)?.[1] ?? '[]';
  assert.ok(first.includes('"/portraits/*"'), '/portraits/* must be in assets.run_worker_first');

  const previewsIdx = wrangler.indexOf('"previews":');
  assert.ok(previewsIdx > 0, 'previews block exists');
  const previewsBlock = wrangler.slice(previewsIdx);
  assert.ok(!previewsBlock.includes('r2_buckets'), 'previews must not bind r2_buckets');
  assert.ok(!previewsBlock.includes('PORTRAITS_BUCKET'), 'previews must not bind production PORTRAITS_BUCKET');
  assert.ok(!previewsBlock.includes('stubsets-portraits'), 'previews must not reference production portrait bucket');
});

test('worker/index.ts intercepts /portraits/* after frontDoor() and before env.ASSETS.fetch()', () => {
  const worker = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const fetchBody = worker.slice(worker.indexOf('async fetch(request, env, ctx) {'));
  const frontDoorIdx = fetchBody.indexOf('frontDoor(');
  const portraitsIdx = fetchBody.indexOf('handlePortraitAssetRequest(');
  const assetsIdx = fetchBody.indexOf('env.ASSETS.fetch(');
  assert.ok(frontDoorIdx > 0 && portraitsIdx > frontDoorIdx && assetsIdx > portraitsIdx);
});
