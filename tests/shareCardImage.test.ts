import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { activeLink, createShareLink, readShareSettings, updateShareSettings } from '../src/server/share/links.ts';
import { clearShareCard, MAX_CARD_BYTES, saveShareCard, sniffCardType } from '../src/server/share/card.ts';
import { frontDoor, sharePageHtml } from '../src/server/share/door.ts';
import { renderSharePage } from '../src/server/share/page.ts';
import { buildShareView } from '../src/server/share/view.ts';
import { contentTypeForStoredKey, isValidPortraitObjectKey, type PortraitStorage } from '../src/server/portraits/storage.ts';
import type { ShareSettings } from '../src/server/share/types.ts';

const NOW = new Date('2026-10-28T12:00:00Z');
const base: ShareSettings = { displayName: 'Owner', timeZone: 'UTC', showDates: true, showVenues: true, showFormat: false };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PNG2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

function memoryStorage() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const storage: PortraitStorage = {
    async get(key) {
      const o = objects.get(key);
      return o ? { bytes: o.bytes, contentType: o.contentType as never, etag: 'e', size: o.bytes.length } : null;
    },
    async put(key, bytes, contentType) {
      assert.ok(contentTypeForStoredKey(key), `bad key ${key}`);
      objects.set(key, { bytes, contentType });
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { storage, objects };
}

async function setup(previewPhotos = true) {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'share-card-')));
  const { code } = await createShareLink(store, { ...base, previewPhotos }, NOW);
  return { store, code, ...memoryStorage() };
}

test('sniffCardType trusts only the first bytes', () => {
  assert.equal(sniffCardType(PNG), 'image/png');
  assert.equal(sniffCardType(JPEG), 'image/jpeg');
  assert.equal(sniffCardType(new TextEncoder().encode('<svg onload=x>')), null);
  assert.equal(sniffCardType(new Uint8Array()), null);
});

test('settings: the preview option is off by default and the stored key never comes from the browser', () => {
  const s = readShareSettings({ ...base, previewImage: 'share-cards/evil-0000000000000000.png' });
  assert.ok(!s.previewPhotos);
  assert.equal(s.previewImage, undefined);
  assert.equal(readShareSettings({ ...base, previewPhotos: true }).previewPhotos, true);
});

test('share-card keys are stored in the portrait bucket but never served by /portraits/*', () => {
  const key = 'share-cards/0b6f6c1e-1111-4222-8333-944455556666-0123456789abcdef.png';
  assert.equal(contentTypeForStoredKey(key), 'image/png');
  assert.equal(isValidPortraitObjectKey(key), false);
  assert.equal(contentTypeForStoredKey('share-cards/../../x.png'), null);
});

test('saveShareCard checks the link, the option, the size and the type, and replaces the earlier card', async () => {
  const off = await setup(false);
  await assert.rejects(saveShareCard(off.store, off.storage, PNG), /Turn on/);

  const { store, storage, objects } = await setup();
  await assert.rejects(saveShareCard(store, null, PNG), /storage/);
  await assert.rejects(saveShareCard(store, storage, new Uint8Array(MAX_CARD_BYTES + 1).fill(0x89)), /over 1 MB/);
  await assert.rejects(saveShareCard(store, storage, new TextEncoder().encode('GIF89a')), /PNG or JPEG/);
  assert.equal(objects.size, 0);

  const first = await saveShareCard(store, storage, PNG);
  assert.match(first.settings.previewImage!, /^share-cards\/.+-[0-9a-f]{16}\.png$/);
  assert.deepEqual([...objects.keys()], [first.settings.previewImage]);
  const second = await saveShareCard(store, storage, PNG2);
  assert.notEqual(second.settings.previewImage, first.settings.previewImage);
  assert.deepEqual([...objects.keys()], [second.settings.previewImage], 'the earlier card is removed');
  assert.equal((await activeLink(await store.listShareLinks()))?.settings.previewImage, second.settings.previewImage);
});

test('the card stays while the option stays on; switching it off or clearing forgets it', async () => {
  const { store, storage, objects } = await setup();
  const saved = await saveShareCard(store, storage, JPEG);
  assert.match(saved.settings.previewImage!, /\.jpg$/);
  const kept = await updateShareSettings(store, readShareSettings({ ...base, displayName: 'New', previewPhotos: true }));
  assert.equal(kept?.settings.previewImage, saved.settings.previewImage);
  const dropped = await updateShareSettings(store, readShareSettings({ ...base, previewPhotos: false }));
  assert.equal(dropped?.settings.previewImage, undefined);

  const again = await setup();
  const s2 = await saveShareCard(again.store, again.storage, PNG);
  const cleared = await clearShareCard(again.store, again.storage);
  assert.equal(cleared?.settings.previewImage, undefined);
  assert.equal(again.objects.has(s2.settings.previewImage!), false);
  assert.ok(objects.size <= 1);
});

test('preview tags appear only with a stored card, with the link code in the image address', async () => {
  const view = buildShareView([], base, NOW, {});
  const plain = renderSharePage(view);
  assert.ok(!plain.includes('og:image'));
  const tagged = renderSharePage(view, { cardUrl: 'https://stubsets.com/s/abc/card.png?"<x>' });
  assert.match(tagged, /<meta property="og:image" content="https:\/\/stubsets.com\/s\/abc\/card.png\?&quot;&lt;x&gt;">/);
  assert.match(tagged, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(tagged, /<meta property="og:title" content="Owner&#39;s concerts">/);

  const { store, storage, code } = await setup();
  await saveShareCard(store, storage, PNG);
  const link = activeLink(await store.listShareLinks())!;
  assert.match(await sharePageHtml(store, link.settings, NOW, code), new RegExp(`og:image" content="https://stubsets.com/s/${code}/card.png"`));
  assert.ok(!(await sharePageHtml(store, link.settings, NOW)).includes('og:image'), 'the owner preview has no code, so no tags');
  assert.ok(!(await sharePageHtml(store, { ...link.settings, previewPhotos: false }, NOW, code)).includes('og:image'));
});

test('/s/<code>/card.png serves the stored card only for an active link with the option on', async () => {
  const { store, storage, code } = await setup();
  const door = (url: string, cards: PortraitStorage | null = storage, method = 'GET') =>
    frontDoor(new Request(`https://stubsets.com${url}`, { method }), { store: async () => store, access: null, now: () => NOW, shareCards: () => cards });
  assert.equal((await door(`/s/${code}/card.png`))!.status, 404, 'nothing uploaded yet');
  await saveShareCard(store, storage, PNG);
  const res = (await door(`/s/${code}/card.png`))!;
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG);
  const head = (await door(`/s/${code}/card.png`, storage, 'HEAD'))!;
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await door(`/s/${'x'.repeat(22)}/card.png`))!.status, 404, 'unknown code');
  assert.equal((await door(`/s/${code}/card.png`, null))!.status, 404, 'no storage here');
  assert.equal((await door(`/s/${code}/card.png`, storage, 'POST'))!.status, 404);
  await updateShareSettings(store, readShareSettings({ ...base, previewPhotos: false }));
  assert.equal((await door(`/s/${code}/card.png`))!.status, 404, 'option off');
});
