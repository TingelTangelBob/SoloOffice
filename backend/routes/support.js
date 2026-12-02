import express from 'express';
import { persistentRateLimit } from '../middleware/rateLimit.js';
import {
  SupportError,
  addCustomerMessage,
  createTicket,
  getTicketForCustomer,
  listTicketsForCustomer,
  ownOnlyForRole,
} from '../services/supportTickets.js';
import { leseBpDashboardKonfiguration } from '../utils/bpDashboardConfig.js';

/**
 * Support-Tickets aus der Fachapp (E1, Plan „Control Plane ablösen“, Phase 2).
 *
 * Die Fachapp führt die Tickets selbst (Migration 067). Beantwortet werden sie
 * im BP-Dashboard über den privaten Listener. Ohne diesen Listener (typisch
 * Self-Hosting) gäbe es niemanden, der antwortet: Dann meldet `/status`
 * `available: false` und die Oberfläche blendet den Bereich aus.
 * `SUPPORT_TICKETS_ENABLED=true|false` überschreibt das ausdrücklich.
 *
 * Berechtigung: Jedes Mitglied darf Anfragen stellen. Eigentümer und
 * Administratoren sehen alle Tickets des Workspaces, andere Mitglieder nur
 * ihre eigenen.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function supportConfiguration(env = process.env) {
  const flag = String(env.SUPPORT_TICKETS_ENABLED || '').trim().toLowerCase();
  if (flag === 'true') return { enabled: true };
  if (flag === 'false') return { enabled: false, reason: 'disabled' };
  return leseBpDashboardKonfiguration(env).konfiguration ? { enabled: true } : { enabled: false, reason: 'not_configured' };
}

function scope(req) {
  return { workspaceId: req.auth.workspaceId, userId: req.auth.userId, ownOnly: ownOnlyForRole(req.auth.role) };
}

function requesterName(req) {
  const user = req.auth.user || {};
  return user.displayName && user.displayName !== user.email ? user.displayName : null;
}

function handleError(res, error, next) {
  if (error instanceof SupportError) return res.status(error.status).json({ error: error.message, code: error.code });
  return next(error);
}

export function createSupportRouter({
  env = process.env,
  limiter = persistentRateLimit({
    name: 'support-user',
    windowMs: 60 * 1000,
    max: Number(process.env.SUPPORT_RATE_LIMIT_MAX || 30),
    keyGenerator: req => req.auth?.userId || req.ip,
  }),
  service = { addCustomerMessage, createTicket, getTicketForCustomer, listTicketsForCustomer },
} = {}) {
  const router = express.Router();
  router.use(limiter);

  router.get('/status', (_req, res) => {
    const configuration = supportConfiguration(env);
    return res.json({ available: configuration.enabled, ...(configuration.enabled ? {} : { reason: configuration.reason }) });
  });

  router.use((_req, res, next) => {
    if (!supportConfiguration(env).enabled) {
      return res.status(503).json({ error: 'Der Support ist für diese Installation nicht eingerichtet.', code: 'SUPPORT_NOT_CONFIGURED' });
    }
    return next();
  });

  router.get('/tickets', async (req, res, next) => {
    try {
      return res.json({ tickets: await service.listTicketsForCustomer(scope(req)) });
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.post('/tickets', async (req, res, next) => {
    try {
      const result = await service.createTicket({
        workspaceId: req.auth.workspaceId,
        workspaceName: req.auth.workspace?.name || null,
        userId: req.auth.userId,
        requesterEmail: req.auth.user?.email || null,
        requesterName: requesterName(req),
        appVersion: (env.SOLOOFFICE_VERSION || env.APP_VERSION || 'dev').slice(0, 40),
        context: {
          page: typeof req.body?.page === 'string' ? req.body.page.slice(0, 120) : undefined,
          userAgent: req.get('user-agent')?.slice(0, 200) || undefined,
        },
        input: req.body || {},
      });
      return res.status(201).json(result);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.get('/tickets/:ticketId', async (req, res, next) => {
    if (!UUID_PATTERN.test(req.params.ticketId)) return res.status(400).json({ error: 'Ungültige Ticket-Kennung.', code: 'INVALID_UUID' });
    try {
      const result = await service.getTicketForCustomer(scope(req), req.params.ticketId);
      if (!result) return res.status(404).json({ error: 'Ticket nicht gefunden.', code: 'TICKET_NOT_FOUND' });
      return res.json(result);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.post('/tickets/:ticketId/messages', async (req, res, next) => {
    if (!UUID_PATTERN.test(req.params.ticketId)) return res.status(400).json({ error: 'Ungültige Ticket-Kennung.', code: 'INVALID_UUID' });
    try {
      const result = await service.addCustomerMessage({
        ...scope(req),
        ticketId: req.params.ticketId,
        authorName: requesterName(req),
        authorEmail: req.auth.user?.email || null,
        body: req.body?.body,
      });
      return res.status(201).json(result);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  return router;
}

export default createSupportRouter();
