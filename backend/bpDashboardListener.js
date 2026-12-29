import { createServer } from 'node:http';

import express from 'express';

import { bpDashboardTokenAuth } from './middleware/bpDashboardTokenAuth.js';
import * as standardDienst from './services/bpDashboard.js';
import { ControlPlaneOperationError, isUuid } from './services/controlPlaneWorkspaces.js';
import { OPERATOR_STATUSES } from './services/supportTickets.js';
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
// Der Listener ist nur per SSH-Tunnel erreichbar. Das Limit fängt nur eine
// Schleife im Dashboard ab und muss den Erstabgleich vieler Tickets
// (Liste plus Detail je Ticket) zulassen.
export const ANFRAGEN_PRO_MINUTE = 600;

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

const FEHLER_CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' };

const TAG_MUSTER = /^\d{4}-\d{2}-\d{2}$/;
const tagOderNull = wert => wert === null || wert === undefined || (typeof wert === 'string' && TAG_MUSTER.test(wert));
const konditionenAkteur = wert => typeof wert === 'string' && wert.length >= 1 && wert.length <= 120;

export function pruefeFreischaltung(body) {
  if (!nurSchluessel(body, ['freigeschaltet', 'bis', 'akteur'])) return null;
  const { freigeschaltet, bis = null, akteur } = body;
  if (typeof freigeschaltet !== 'boolean' || !tagOderNull(bis) || !konditionenAkteur(akteur)) return null;
  return { freigeschaltet, bis, akteur };
}

export function pruefeKonditionen(body) {
  if (!nurSchluessel(body, ['kostenlos', 'kostenlosBis', 'rabattProzent', 'notiz', 'akteur'])) return null;
  const { kostenlos, kostenlosBis = null, rabattProzent, akteur } = body;
  const notiz = typeof body.notiz === 'string' ? body.notiz.trim() : '';
  if (typeof kostenlos !== 'boolean' || !tagOderNull(kostenlosBis) || !konditionenAkteur(akteur) || notiz.length > 200) return null;
  if (!Number.isInteger(rabattProzent) || rabattProzent < 0 || rabattProzent > 99) return null;
  return { kostenlos, kostenlosBis, rabattProzent, notiz: notiz || null, akteur };
}

/** Meldungen aus Konditionen und Abrechnung zeigt das Dashboard im Wortlaut. */
function konditionenFehler(res, error, next) {
  const status = Number(error?.status);
  if (!FEHLER_CODES[status] && status !== 503) return next(error);
  return res.status(status).json({ error: FEHLER_CODES[status] ?? 'unavailable', message: error.message });
}

/** Fachliche Fehler der Dienste (mit `status`) im Vertragsformat, alles andere ist intern. */
function dienstFehler(res, error, next) {
  const status = Number(error?.status);
  if (FEHLER_CODES[status]) return fehler(res, status, FEHLER_CODES[status]);
  return next(error);
}

function nurSchluessel(body, erlaubt) {
  return Boolean(body) && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).every(key => erlaubt.includes(key));
}

function leseOffset(wert) {
  if (wert === undefined) return 0;
  if (typeof wert !== 'string' || !/^\d{1,7}$/.test(wert)) return null;
  const zahl = Number(wert);
  return zahl <= 1_000_000 ? zahl : null;
}

const benachrichtigenGueltig = body => body.benachrichtigen === undefined || typeof body.benachrichtigen === 'boolean';

export function pruefeTicketNachricht(body) {
  if (!nurSchluessel(body, ['body', 'benachrichtigen']) || !benachrichtigenGueltig(body)) return null;
  if (typeof body.body !== 'string' || !body.body.trim() || body.body.length > 10_000) return null;
  return { body: body.body, benachrichtigen: body.benachrichtigen === true };
}

export function pruefeTicketStatus(body) {
  if (!nurSchluessel(body, ['status', 'benachrichtigen']) || !benachrichtigenGueltig(body)) return null;
  if (!OPERATOR_STATUSES.includes(body.status)) return null;
  return { status: body.status, benachrichtigen: body.benachrichtigen === true };
}

const BETA_STATUS_FILTER = new Set(['offen', 'angenommen', 'abgelehnt', 'alle']);
const akteurGueltig = wert => typeof wert === 'string' && wert.trim().length >= 1 && wert.length <= 200;

export function pruefeBetaEntscheidung(body) {
  if (!nurSchluessel(body, ['vorgangId', 'entscheidung', 'akteur', 'absageMail'])) return null;
  if (!isUuid(body.vorgangId) || !['annehmen', 'ablehnen'].includes(body.entscheidung) || !akteurGueltig(body.akteur)) return null;
  if (body.absageMail !== undefined && typeof body.absageMail !== 'boolean') return null;
  return { vorgangId: body.vorgangId, entscheidung: body.entscheidung, akteur: body.akteur.trim(), absageMail: body.absageMail === true };
}

export function pruefeBetaEinladungErneut(body) {
  if (!nurSchluessel(body, ['vorgangId', 'akteur'])) return null;
  if (!isUuid(body.vorgangId) || !akteurGueltig(body.akteur)) return null;
  return { vorgangId: body.vorgangId, akteur: body.akteur.trim() };
}

export function pruefeWorkspaceAnlage(body) {
  if (!nurSchluessel(body, ['accountId', 'reason', 'akteur', 'vorgangId'])) return null;
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!isUuid(body.accountId) || reason.length < 3 || reason.length > 200 || !akteurGueltig(body.akteur)) return null;
  if (body.vorgangId !== undefined && !isUuid(body.vorgangId)) return null;
  return { accountId: body.accountId.toLowerCase(), reason, akteur: body.akteur.trim(), vorgangId: body.vorgangId ? body.vorgangId.toLowerCase() : null };
}

export function pruefeLoeschung(body) {
  if (!nurSchluessel(body, ['vorgangId', 'name', 'akteur'])) return null;
  if (!isUuid(body.vorgangId) || !akteurGueltig(body.akteur) || typeof body.name !== 'string') return null;
  const name = body.name.trim();
  if (!name || name.length > 255) return null;
  return { vorgangId: body.vorgangId.toLowerCase(), name, akteur: body.akteur.trim() };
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

  // Tickets (Vertrag Abschnitt 1): Lesen mit dem Leseschlüssel.
  router.get('/tickets', lesen, async (req, res, next) => {
    const offset = leseOffset(req.query.offset);
    if (offset === null) return fehler(res, 400, 'invalid_request');
    try {
      return res.json(await dienst.listeTickets({ offset }));
    } catch (error) {
      return dienstFehler(res, error, next);
    }
  });

  router.get('/tickets/:id', lesen, async (req, res, next) => {
    if (!isUuid(req.params.id)) return fehler(res, 400, 'invalid_request');
    try {
      const detail = await dienst.leseTicket(req.params.id);
      return detail ? res.json(detail) : fehler(res, 404, 'not_found');
    } catch (error) {
      return dienstFehler(res, error, next);
    }
  });

  // Erweiterungen und Stand je Kunde (Vertrag Abschnitt 5): Lesen mit dem Leseschlüssel.
  router.get('/erweiterungen', lesen, async (_req, res, next) => {
    try {
      return res.json(await dienst.listeErweiterungen());
    } catch (error) {
      return next(error);
    }
  });

  router.get('/kunden/:id', lesen, async (req, res, next) => {
    if (!isUuid(req.params.id)) return fehler(res, 400, 'invalid_request');
    try {
      return res.json(await dienst.leseKunde(req.params.id.toLowerCase()));
    } catch (error) {
      return konditionenFehler(res, error, next);
    }
  });

  // Kennzahlen (Vertrag Abschnitt 3), Format `dashboard-kennzahlen/v1`.
  router.get('/kennzahlen', lesen, async (_req, res, next) => {
    try {
      return res.json(await dienst.leseKennzahlen());
    } catch (error) {
      return next(error);
    }
  });

  // Beta-Anfragen (Vertrag Abschnitt 2): Lesen mit dem Leseschlüssel.
  router.get('/beta-anfragen', lesen, async (req, res, next) => {
    const status = req.query.status ?? 'alle';
    const offset = leseOffset(req.query.offset);
    if (typeof status !== 'string' || !BETA_STATUS_FILTER.has(status) || offset === null) return fehler(res, 400, 'invalid_request');
    try {
      return res.json(await dienst.listeBetaAnfragen({ status, offset }));
    } catch (error) {
      return dienstFehler(res, error, next);
    }
  });

  if (adminHash) {
    const administration = bpDashboardTokenAuth(adminHash);

    // Workspace anlegen (Vertrag Abschnitt 4).
    router.post('/workspaces/anlegen', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeWorkspaceAnlage(req.body);
      if (!eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.legeWorkspaceAn(eingabe));
      } catch (error) {
        return dienstFehler(res, error, next);
      }
    });

    router.post('/beta-anfragen/:id/entscheidung', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeBetaEntscheidung(req.body);
      if (!isUuid(req.params.id) || !eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.entscheideBetaAnfrage({ requestId: req.params.id, ...eingabe }));
      } catch (error) {
        return dienstFehler(res, error, next);
      }
    });

    router.post('/beta-anfragen/:id/einladung-erneut', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeBetaEinladungErneut(req.body);
      if (!isUuid(req.params.id) || !eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.einladungErneut({ requestId: req.params.id, ...eingabe }));
      } catch (error) {
        return dienstFehler(res, error, next);
      }
    });

    router.post('/tickets/:id/nachrichten', administration, express.json({ limit: '64kb' }), async (req, res, next) => {
      if (!isUuid(req.params.id)) return fehler(res, 400, 'invalid_request');
      const eingabe = pruefeTicketNachricht(req.body);
      if (!eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.status(201).json(await dienst.antworteTicket({ ticketId: req.params.id, ...eingabe }));
      } catch (error) {
        return dienstFehler(res, error, next);
      }
    });

    router.patch('/tickets/:id', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      if (!isUuid(req.params.id)) return fehler(res, 400, 'invalid_request');
      const eingabe = pruefeTicketStatus(req.body);
      if (!eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.setzeTicketStatus({ ticketId: req.params.id, ...eingabe }));
      } catch (error) {
        return dienstFehler(res, error, next);
      }
    });

    router.post('/workspaces/:id/konditionen', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeKonditionen(req.body);
      if (!isUuid(req.params.id) || !eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.setzeKonditionen({ workspaceId: req.params.id.toLowerCase(), ...eingabe }));
      } catch (error) {
        return konditionenFehler(res, error, next);
      }
    });

    router.post('/workspaces/:id/erweiterungen/:erweiterung', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeFreischaltung(req.body);
      if (!isUuid(req.params.id) || !/^[a-z][A-Za-z0-9]{1,39}$/.test(req.params.erweiterung) || !eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.setzeFreischaltung({ workspaceId: req.params.id.toLowerCase(), extensionId: req.params.erweiterung, ...eingabe }));
      } catch (error) {
        return konditionenFehler(res, error, next);
      }
    });

    router.get('/workspaces', administration, async (_req, res, next) => {
      try {
        return res.json(await dienst.listeWorkspaces());
      } catch (error) {
        return next(error);
      }
    });

    // Löschliste nach Vertragsende (SO-116). Gelöscht wird nur einzeln und mit Namen.
    router.get('/loeschungen', administration, async (_req, res, next) => {
      try {
        return res.json(await dienst.listeLoeschungen());
      } catch (error) {
        return next(error);
      }
    });

    router.post('/loeschungen/:id', administration, express.json({ limit: '8kb' }), async (req, res, next) => {
      const eingabe = pruefeLoeschung(req.body);
      if (!isUuid(req.params.id) || !eingabe) return fehler(res, 400, 'invalid_request');
      try {
        return res.json(await dienst.loescheWorkspace({ workspaceId: req.params.id.toLowerCase(), ...eingabe }));
      } catch (error) {
        return dienstFehler(res, error, next);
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
