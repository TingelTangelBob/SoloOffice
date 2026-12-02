import express from 'express';

import { activeAnnouncements, releaseNotes } from '../services/mitteilungen.js';

/**
 * `GET /api/announcements` und `GET /api/release-notes` für angemeldete
 * Nutzer (eingebunden nach `requireAuth`). Quelle ist die Datei
 * `backend/content/mitteilungen.json` (services/mitteilungen.js).
 */
export function createMitteilungenRouter({ env = process.env, load } = {}) {
  const router = express.Router();
  router.get('/announcements', (_req, res) => {
    res.set('Cache-Control', 'private, max-age=300');
    return res.json({ announcements: activeAnnouncements({ env, ...(load ? { data: load() } : {}) }) });
  });
  router.get('/release-notes', (_req, res) => {
    res.set('Cache-Control', 'private, max-age=300');
    return res.json({ releaseNotes: releaseNotes(load ? { data: load() } : {}) });
  });
  return router;
}

export default createMitteilungenRouter();
