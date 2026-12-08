import { createHash } from 'node:crypto';
import type { LineupStore } from '../lineup/store/types';
import type { PortraitStorage } from '../portraits/storage';
import { activeLink } from './links';
import type { ShareLink } from './types';

// The share link's preview image (docs/specs/artist-photo-showcase.md §6). Off by default: the owner turns on
// "Show artist photos in the link preview", the app draws the Most seen card in the browser and uploads it here.
// It is kept in the portrait bucket under share-cards/ and served only at /s/<code>/card.png while the option is on.
// Turning the option off, making a new link or turning the link off removes it.

export const MAX_CARD_BYTES = 1_000_000;
export class ShareCardError extends Error {}

/** The image's real type from its first bytes; the declared type is not trusted. */
export function sniffCardType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((b, i) => bytes[i] === b)) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

export function shareCardKey(linkId: string, bytes: Uint8Array, type: 'image/png' | 'image/jpeg'): string {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  return `share-cards/${linkId}-${hash}.${type === 'image/png' ? 'png' : 'jpg'}`;
}

/** Removes a link's stored card, if any. Best effort: a missing object or a storage error never blocks the owner. */
export async function dropShareCard(storage: PortraitStorage | null | undefined, link: ShareLink | null | undefined): Promise<void> {
  const key = link?.settings.previewImage;
  if (!key || !storage) return;
  try {
    await storage.delete(key);
  } catch {
    // Nothing to do: the object is unreachable once the link no longer names it.
  }
}

/** Stores the uploaded card for the active link and names it on the link; the earlier card is removed. */
export async function saveShareCard(store: LineupStore, storage: PortraitStorage | null | undefined, bytes: Uint8Array): Promise<ShareLink> {
  if (!storage) throw new ShareCardError('Image storage is not set up here.');
  const link = activeLink(await store.listShareLinks());
  if (!link) throw new ShareCardError('There is no active link. Make one first.');
  if (!link.settings.previewPhotos) throw new ShareCardError('Turn on "Show artist photos in the link preview" first.');
  if (!bytes.length) throw new ShareCardError('The image is empty.');
  if (bytes.length > MAX_CARD_BYTES) throw new ShareCardError('The image is over 1 MB.');
  const type = sniffCardType(bytes);
  if (!type) throw new ShareCardError('The image must be a PNG or JPEG.');
  const key = shareCardKey(link.id, bytes, type);
  await storage.put(key, bytes, type);
  const next: ShareLink = { ...link, settings: { ...link.settings, previewImage: key } };
  await store.putShareLink(next);
  if (link.settings.previewImage && link.settings.previewImage !== key) await dropShareCard(storage, link);
  return next;
}

/** Forgets the active link's card and removes the object. */
export async function clearShareCard(store: LineupStore, storage: PortraitStorage | null | undefined): Promise<ShareLink | null> {
  const link = activeLink(await store.listShareLinks());
  if (!link) return null;
  if (!link.settings.previewImage) return link;
  const { previewImage: _gone, ...settings } = link.settings;
  const next: ShareLink = { ...link, settings };
  await store.putShareLink(next);
  await dropShareCard(storage, link);
  return next;
}
