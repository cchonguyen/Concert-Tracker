import express, { Router } from 'express';
import type { PipelineDeps } from '../lineup/pipeline';
import { logServerError } from '../lineup/http';
import { activeLink, createShareLink, readShareSettings, revokeShareLinks, ShareSettingsError, updateShareSettings } from './links';
import { SHARE_HEADERS } from './page';
import { sharePageHtml } from './door';
import type { ShareLink } from './types';
import { clearShareCard, dropShareCard, MAX_CARD_BYTES, saveShareCard, ShareCardError } from './card';

// /api/share: the owner's controls for the share page, behind Cloudflare
// Access like the rest of /api. The link's code is returned once, when the
// link is made, and never stored; the preview renders the active link's page
// through the same code as /s/<code>.

// The stored card's key stays on the server; the panel only learns whether a preview image is ready.
const linkView = (l: ShareLink) => {
  const { previewImage, ...settings } = l.settings;
  return { id: l.id, createdAt: l.createdAt, settings, previewReady: Boolean(previewImage) };
};

export function shareRouter(deps: PipelineDeps): Router {
  const router = Router();
  const fail = (res: any, err: unknown) => {
    const status = err instanceof ShareSettingsError || err instanceof ShareCardError ? 400 : 500;
    if (status === 500) logServerError('shareRouter', err);
    return res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
  };

  router.get('/share', async (_req, res) => {
    try {
      const link = activeLink(await deps.store.listShareLinks());
      res.json({ link: link ? linkView(link) : null });
    } catch (err) {
      fail(res, err);
    }
  });

  // Makes a new link and turns off the old one.
  router.post('/share', async (req, res) => {
    try {
      const before = activeLink(await deps.store.listShareLinks());
      const { link, code } = await createShareLink(deps.store, readShareSettings(req.body?.settings), deps.now());
      await dropShareCard(deps.portraitStorage, before);
      res.json({ link: linkView(link), code });
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/share/settings', async (req, res) => {
    try {
      const before = activeLink(await deps.store.listShareLinks());
      const link = await updateShareSettings(deps.store, readShareSettings(req.body?.settings));
      if (!link) return res.status(404).json({ error: 'There is no active link. Make one first.' });
      // Turning the preview option off removes the stored card.
      if (before?.settings.previewImage && !link.settings.previewImage) await dropShareCard(deps.portraitStorage, before);
      res.json({ link: linkView(link) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/share', async (_req, res) => {
    try {
      const before = activeLink(await deps.store.listShareLinks());
      await revokeShareLinks(deps.store, deps.now());
      await dropShareCard(deps.portraitStorage, before);
      res.json({ link: null });
    } catch (err) {
      fail(res, err);
    }
  });

  // The link preview image: the Most seen card drawn in the browser, as PNG or JPEG bytes (checked, at most 1 MB).
  router.put('/share/card', express.raw({ type: ['image/png', 'image/jpeg'], limit: MAX_CARD_BYTES }), async (req, res) => {
    try {
      const body = Buffer.isBuffer(req.body) ? new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength) : new Uint8Array();
      const link = await saveShareCard(deps.store, deps.portraitStorage, body);
      res.json({ link: linkView(link) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/share/card', async (_req, res) => {
    try {
      const link = await clearShareCard(deps.store, deps.portraitStorage);
      res.json({ link: link ? linkView(link) : null });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/share/preview', async (_req, res) => {
    try {
      const link = activeLink(await deps.store.listShareLinks());
      if (!link) return res.status(404).json({ error: 'There is no active link.' });
      res.set(SHARE_HEADERS).send(await sharePageHtml(deps.store, link.settings, deps.now()));
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}
