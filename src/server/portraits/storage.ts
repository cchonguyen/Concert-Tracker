import fs from 'node:fs/promises';
import path from 'node:path';
import { currentBudget } from '../lineup/budget';
import type { AllowedImageMime } from '../lineup/http';
import { sha256Hex } from './resize';

export const PORTRAIT_OBJECT_KEY_RE = /^artists\/[0-9a-f]{16,64}(?:-(?:256|96|640))?\.(?:webp|jpg|png)$/;
export const PORTRAIT_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export function isValidPortraitObjectKey(key: string): boolean {
  return PORTRAIT_OBJECT_KEY_RE.test(key);
}

// Share-link preview cards (docs/specs/artist-photo-showcase.md §6) live in the same bucket under their own prefix.
// They are never served by the public /portraits/* route (which checks isValidPortraitObjectKey), only by /s/<code>/card.png.
export const SHARE_CARD_KEY_RE = /^share-cards\/[A-Za-z0-9-]{8,64}-[0-9a-f]{16}\.(?:png|jpg)$/;

/** The content type for any key this storage may hold: a portrait or a share card. */
export function contentTypeForStoredKey(key: string): AllowedImageMime | null {
  if (SHARE_CARD_KEY_RE.test(key)) return key.endsWith('.png') ? 'image/png' : 'image/jpeg';
  return contentTypeForPortraitKey(key);
}

export function contentTypeForPortraitKey(key: string): AllowedImageMime | null {
  if (!isValidPortraitObjectKey(key)) return null;
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.jpg')) return 'image/jpeg';
  if (key.endsWith('.png')) return 'image/png';
  return null;
}

export interface PortraitStoredObject {
  bytes: Uint8Array;
  contentType: AllowedImageMime;
  etag: string;
  size: number;
}

export interface PortraitStorage {
  get(key: string): Promise<PortraitStoredObject | null>;
  put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void>;
  delete(key: string): Promise<void>;
}

// Structural subset of Cloudflare Workers' R2ObjectBody / R2Bucket so this module
// typechecks cleanly under both root tsconfig.json (DOM/Node) and worker/tsconfig.json.
export interface R2ObjectBodyLike {
  etag?: string;
  httpEtag?: string;
  size?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | null | Blob,
    options?: {
      httpMetadata?: {
        contentType?: string;
        cacheControl?: string;
      };
    },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

function normalizeEtag(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^W\//, '').replace(/^"+|"+$/g, '');
}

function assertValidKeyAndMime(key: string, contentType?: AllowedImageMime): AllowedImageMime {
  const expected = contentTypeForStoredKey(key);
  if (!expected) {
    throw new Error(`Invalid portrait object key: ${key}`);
  }
  if (contentType && contentType !== expected) {
    throw new Error(`Portrait contentType "${contentType}" does not match key extension "${key}"`);
  }
  return expected;
}

// Each R2 call is charged to the request budget like a fetch. Cloudflare's docs put binding calls in their own
// pool, but the nightly portrait job hit "Too many subrequests" with only 45 counted (2026-12-10 to 12-14), so
// counting them keeps a batch well clear of the 50 cap; a spent budget re-queues the batch.
export function createR2PortraitStorage(bucket: R2BucketLike): PortraitStorage {
  return {
    async get(key: string): Promise<PortraitStoredObject | null> {
      const contentType = contentTypeForStoredKey(key);
      if (!contentType) return null;
      currentBudget()?.take();
      const obj = await bucket.get(key);
      if (!obj) return null;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const etag = normalizeEtag(obj.etag || obj.httpEtag) || (await sha256Hex(bytes));
      return {
        bytes,
        contentType,
        etag,
        size: bytes.byteLength,
      };
    },

    async put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void> {
      assertValidKeyAndMime(key, contentType);
      currentBudget()?.take();
      await bucket.put(key, bytes, {
        httpMetadata: {
          contentType,
          cacheControl: PORTRAIT_CACHE_CONTROL,
        },
      });
    },

    async delete(key: string): Promise<void> {
      assertValidKeyAndMime(key);
      currentBudget()?.take();
      await bucket.delete(key);
    },
  };
}

export function createDiskPortraitStorage(baseDir: string): PortraitStorage {
  const portraitsRoot = path.resolve(baseDir, 'portraits');

  function resolveSafePath(key: string): string {
    assertValidKeyAndMime(key);
    const resolved = path.resolve(portraitsRoot, key);
    if (!resolved.startsWith(`${portraitsRoot}${path.sep}`)) {
      throw new Error(`Portrait path escapes storage root: ${key}`);
    }
    return resolved;
  }

  return {
    async get(key: string): Promise<PortraitStoredObject | null> {
      const contentType = contentTypeForStoredKey(key);
      if (!contentType) return null;
      const target = resolveSafePath(key);
      try {
        const buf = await fs.readFile(target);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const etag = await sha256Hex(bytes);
        return {
          bytes,
          contentType,
          etag,
          size: bytes.byteLength,
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw err;
      }
    },

    async put(key: string, bytes: Uint8Array, contentType: AllowedImageMime): Promise<void> {
      assertValidKeyAndMime(key, contentType);
      const target = resolveSafePath(key);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        await fs.writeFile(tmp, bytes);
        await fs.rename(tmp, target);
      } catch (err) {
        await fs.unlink(tmp).catch(() => undefined);
        throw err;
      }
    },

    async delete(key: string): Promise<void> {
      const target = resolveSafePath(key);
      try {
        await fs.unlink(target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        throw err;
      }
    },
  };
}
