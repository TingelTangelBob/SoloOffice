import { createServer } from 'node:http';

import express from 'express';

import { bpDashboardTokenAuth } from './middleware/bpDashboardTokenAuth.js';
import * as standardDienst from './services/bpDashboard.js';
import { ControlPlaneOperationError, isUuid } from './services/controlPlaneWorkspaces.js';
import { leseBpDashboardKonfiguration } from './utils/bpDashboardConfig.js';
import logger from './utils/logger.js';

/**
 * Privater Listener für das BP-Dashboard (Vertrag `bp-dashboard/v1`).
 *
 * Ein eigenes Express-Objekt, das bewusst nicht an der öffentlichen App hängt:
 * Der Reverse-Proxy reicht `/api/*` nach außen durch, dieser Listener ist nur
 * über Loopback bzw. den SSH-Tunnel erreichbar. Er löst die Dashboard-API der
 * Control Plane ab (Plan „Control Plane ablösen“, Phase 1).
 */

export const BP_DASHBOARD_BASIS = '/api/bp-dashboard/v1';
const STATUS_WERTE = new Set(['active', 'suspended']);
const ANFRAGEN_PRO_MINUTE = 120;

function fehler(res, status, error) {
  return res.status(status).json({ error });
}

/** Einfaches Ratenlimit im Prozessspeicher; der Listener schreibt dafür nichts in die Datenbank. */
function ratenlimit({ max = ANFRAGEN_PRO_MINUTE, fensterMs = 60_000, jetzt = Date.now } = {}) {
  let fensterStart = jetzt();
  let anzahl = 0;
  return (_req, res, next) => {
    const t = jetzt();
    if (t - fensterStart >= fensterMs) { fensterStart = t; anzahl = 0; }
    anzahl += 1;
    if (anzahl > max) return fehler(res, 429, 'rate_limited');
    return next();
  };
}

function pruefeStatusAnfrage(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const erlaubt = new Set(['vorgangId', 'reason', 'status', 'akteur']);
  if (Object.keys(body).some(key => !erlaubt.has(key))) return null;
  const { vorgangId, status, akteur } = body;
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!isUuid(vorgangId) || !STATUS_WERTE.has(status)) return null;
  if (reason.length < 3 || reason.length > 200) return null;
  if (akteur !== undefined && (typeof akteur !== 'string' || akteur.length > 120)) return null;
  return { vorgangId, status, reason };
}

/**
 * @param {{ leseHash: Buffer, adminHash?: Buffer | null, dienst?: typeof standardDienst, limit?: number }} optionen
 */
export function createBpDashboardApp({ leseHash, adminHash = null, dienst = standardDienst, limit = ANFRAGEN_PRO_MINUTE }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(ratenlimit({ max: limit }));

  const lesen = bpDashboardTokenAuth(leseHash);
  const router = express.Router();

  router.get('/kunden', lesen, async (req, res, next) => {
    const cursor = req.query.cursor;
    if (cursor !== undefined && !isUuid(cursor)) return fehler(res, 400, 'invalid_query');
    try {
      return res.json(await dienst.listeKunden({ cursor: cursor ?? null }));
    } catch (error) {
      return next(error);
    }
  });

  if (adminHash) {
    const administration = bpDashboardTokenAuth(adminHash);

    router.get('/workspaces', administration, async (_req, res, next) => {
      try {
        return res.json(await dienst.listeWorkspaces());
      } catch (error) {
        return next(error);
      }
    });

    router.post('/workspaces/:id/status', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      if (!isUuid(req.params.id)) return fehler(res, 400, 'invalid_request');
      const eingabe = pruefeStatusAnfrage(req.body);
      if (!eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.setzeWorkspaceStatus({ workspaceId: req.params.id, ...eingabe }));
      } catch (error) {
        if (error instanceof ControlPlaneOperationError && [404, 409].includes(error.status)) {
          return fehler(res, error.status, error.status === 404 ? 'not_found' : 'conflict');
        }
        return next(error);
      }
    });
  }

  app.use(BP_DASHBOARD_BASIS, router);
  app.use((_req, res) => fehler(res, 404, 'not_found'));
  app.use((error, _req, res, _next) => {
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
      return fehler(res, 400, 'invalid_request');
    }
    logger.error('BP-Dashboard-Listener: interner Fehler', { error: error?.message });
    if (res.headersSent) return undefined;
    return fehler(res, 500, 'internal_error');
  });
  return app;
}

/**
 * Startet den Listener, falls konfiguriert. Wirft nie: Ein Problem hier darf
 * die öffentliche API nicht stoppen.
 *
 * @returns {Promise<import('node:http').Server | null>}
 */
export async function startBpDashboardListener({ env = process.env, dienst } = {}) {
  const { konfiguration, fehler: probleme, hinweise } = leseBpDashboardKonfiguration(env);
  for (const hinweis of hinweise) logger.warn(hinweis);
  for (const problem of probleme) logger.error(problem);
  if (!konfiguration) return null;

  try {
    const app = createBpDashboardApp({ leseHash: konfiguration.leseHash, adminHash: konfiguration.adminHash, dienst });
    const server = createServer(app);
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(konfiguration.port, konfiguration.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    logger.info('BP-Dashboard-Listener gestartet', {
      port: konfiguration.port,
      host: konfiguration.host,
      administration: Boolean(konfiguration.adminHash),
    });
    return server;
  } catch (error) {
    logger.error('BP-Dashboard-Listener konnte nicht starten', { error: error.message });
    return null;
  }
}
