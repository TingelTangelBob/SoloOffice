import express from 'express';
import { ControlPlaneClientError, callAccountAction, controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';
import {
  mapAccountResponse,
  mapBillingHistoryResponse,
  mapBillingProfile,
  mapPlansResponse,
  mapRedirectResponse,
  mapReferralLinkResponse,
  validateBillingProfileInput,
} from '../services/accountMapping.js';
import { BillingError, createBillingService } from '../services/billing.js';
import { StripeError } from '../services/stripeClient.js';
import { persistentRateLimit } from '../middleware/rateLimit.js';
import { pool } from '../database.js';
import logger from '../utils/logger.js';
import { hostedInstance } from '../utils/signupConfig.js';

/**
 * Tarif und Abrechnung aus der Fachapp.
 *
 * Konto, Abo und Stripe liegen im Control Plane. Die Fachapp ruft es über den
 * signierten Kanal für den Workspace der Sitzung auf. Nur die Workspace-Rolle
 * `owner` darf Konto-Aktionen auslösen (das Control Plane prüft die
 * mitgeschickte Rolle zusätzlich). `GET /status` darf jede angemeldete Rolle
 * rufen; ohne gehosteten Betrieb (Self-Hosting) meldet es `available: false`.
 *
 * Workspaces aus der lokalen Registrierung (services/localSignup.js) haben noch
 * kein Konto im Control Plane. Für sie meldet `/status` `billingPending: true`,
 * und alle Konto-Aktionen antworten 409 `BILLING_PENDING` mit einem
 * verständlichen Text, ohne das Control Plane zu fragen. Gleiches gilt im
 * gehosteten Betrieb ganz ohne Control Plane.
 *
 * Ist Stripe in der Fachapp eingerichtet (SO-92, utils/billingConfig.js),
 * übernimmt services/billing.js genau diese Workspaces. Bestehende Konten im
 * Control Plane bleiben dort, solange er angebunden ist.
 */

const OWNER_ONLY_MESSAGE = 'Tarif und Abrechnung kann nur der Eigentümer des Workspace verwalten.';
const BAD_REDIRECT_MESSAGE = 'Die Weiterleitung zum Zahlungsanbieter ist gerade nicht möglich. Bitte versuchen Sie es später erneut.';
const PLAN_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
export const BILLING_PENDING_MESSAGE = 'Abrechnung folgt: Ihr Workspace ist freigeschaltet. Tarif und Zahlung richten wir später ein, bis dahin wird nichts berechnet.';

/** Workspace stammt aus der lokalen Registrierung (kein Konto im Control Plane). */
export async function isLocallyRegisteredWorkspace(workspaceId, db = pool) {
  if (!workspaceId) return false;
  const { rows } = await db.query('SELECT 1 FROM signup_registrations WHERE workspace_id = $1 LIMIT 1', [workspaceId]);
  return rows.length > 0;
}

function relayContext(req) {
  return {
    workspaceId: req.auth.workspaceId,
    workspaceName: req.auth.workspace?.name || null,
    requester: {
      email: req.auth.user?.email || null,
      name: req.auth.user?.displayName && req.auth.user.displayName !== req.auth.user.email ? req.auth.user.displayName : null,
      role: req.auth.role,
    },
  };
}

function billingPendingResponse(res) {
  return res.status(409).json({ error: BILLING_PENDING_MESSAGE, code: 'BILLING_PENDING' });
}

function handleError(res, error, next) {
  // Das Control Plane kennt den Workspace nicht: wie ein lokal angelegter behandeln.
  if (error instanceof ControlPlaneClientError && error.code === 'WORKSPACE_NOT_BOUND') return billingPendingResponse(res);
  if (error instanceof BillingError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof StripeError) {
    logger.warn('Stripe-Anfrage fehlgeschlagen', { code: error.code, status: error.stripeStatus, error: error.message });
    return res.status(502).json({ error: 'Der Zahlungsanbieter ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.', code: 'STRIPE_UNAVAILABLE' });
  }
  if (error instanceof ControlPlaneClientError) return res.status(error.status).json({ error: error.message, code: error.code });
  return next(error);
}

function requireOwner(req, res, next) {
  if (req.auth?.role !== 'owner') return res.status(403).json({ error: OWNER_ONLY_MESSAGE, code: 'OWNER_REQUIRED' });
  return next();
}

export function createAccountRouter({
  limiter = persistentRateLimit({
    name: 'account-user',
    windowMs: 60 * 1000,
    max: Number(process.env.ACCOUNT_RATE_LIMIT_MAX || 30),
    keyGenerator: req => req.auth?.userId || req.ip,
  }),
  env = process.env,
  isLocalWorkspace = isLocallyRegisteredWorkspace,
  billing = createBillingService({ env }),
} = {}) {
  const router = express.Router();
  router.use(limiter);

  const billingPending = async req => {
    if (!hostedInstance(env)) return false;
    if (!controlPlaneClientConfiguration(env).enabled) return true;
    return isLocalWorkspace(req.auth?.workspaceId);
  };

  router.get('/status', async (req, res, next) => {
    try {
      const configuration = controlPlaneClientConfiguration(env);
      const isOwner = req.auth?.role === 'owner';
      if (await billingPending(req)) return res.json({ available: true, canManage: isOwner, ...(billing.config.enabled ? {} : { billingPending: true }) });
      return res.json({
        available: configuration.enabled,
        canManage: configuration.enabled && isOwner,
        ...(configuration.enabled ? {} : { reason: configuration.reason }),
      });
    } catch (error) {
      return next(error);
    }
  });

  router.use(requireOwner);
  router.use(async (req, res, next) => {
    try {
      req.localBilling = await billingPending(req);
      return req.localBilling && !billing.config.enabled ? billingPendingResponse(res) : next();
    } catch (error) {
      return next(error);
    }
  });

  const call = (action, req, extra = {}) => {
    if (!req.localBilling) return callAccountAction(action, relayContext(req), extra, { env });
    const { workspaceId } = req.auth;
    const { requester } = relayContext(req);
    switch (action) {
      case 'account/get': return billing.overview(workspaceId, requester);
      case 'account/billing-profile': return billing.saveProfile(workspaceId, extra.billingProfile);
      case 'plans/list': return billing.plans();
      case 'billing/checkout': return billing.checkout(workspaceId, extra.planId, requester);
      case 'billing/portal': return billing.portal(workspaceId);
      case 'billing/history': return billing.history(workspaceId);
      default: throw new BillingError(404, 'NOT_AVAILABLE', 'Diese Funktion ist nicht verfügbar.');
    }
  };

  router.get('/', async (req, res, next) => {
    try {
      return res.json(mapAccountResponse(await call('account/get', req)));
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.put('/billing-profile', async (req, res, next) => {
    const checked = validateBillingProfileInput(req.body);
    if (checked.error) return res.status(400).json({ error: checked.error, code: 'BILLING_PROFILE_INVALID' });
    try {
      const result = await call('account/billing-profile', req, { billingProfile: checked.value });
      return res.json({ billingProfile: mapBillingProfile(result?.billingProfile) ?? checked.value });
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.get('/plans', async (req, res, next) => {
    try {
      return res.json(mapPlansResponse(await call('plans/list', req)));
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.post('/checkout', async (req, res, next) => {
    const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
    if (!PLAN_ID_PATTERN.test(planId)) return res.status(400).json({ error: 'Bitte einen Tarif auswählen.', code: 'PLAN_INVALID' });
    try {
      const redirect = mapRedirectResponse(await call('billing/checkout', req, { planId }), env);
      if (!redirect) return res.status(502).json({ error: BAD_REDIRECT_MESSAGE, code: 'REDIRECT_URL_REJECTED' });
      return res.json(redirect);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  // Tarifwechsel nur bei Abrechnung in der Fachapp; Konten im Control Plane wechseln im Kundenportal.
  router.post('/plan', async (req, res, next) => {
    const planId = typeof req.body?.planId === 'string' ? req.body.planId.trim() : '';
    if (!PLAN_ID_PATTERN.test(planId)) return res.status(400).json({ error: 'Bitte einen Tarif auswählen.', code: 'PLAN_INVALID' });
    if (!req.localBilling) return res.status(409).json({ error: 'Den Tarif wechseln Sie im Kundenportal.', code: 'PLAN_CHANGE_IN_PORTAL' });
    try {
      return res.json(await billing.changePlan(req.auth.workspaceId, planId));
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  // Zusatzfunktionen buchen und kündigen (SO-110), nur bei Abrechnung in der Fachapp.
  const changeAddon = action => async (req, res, next) => {
    if (!PLAN_ID_PATTERN.test(req.params.id)) return res.status(400).json({ error: 'Bitte eine Zusatzfunktion auswählen.', code: 'ADDON_INVALID' });
    if (!req.localBilling) return res.status(409).json({ error: 'Zusatzfunktionen sind für dieses Konto noch nicht buchbar. Bitte wenden Sie sich an den Support.', code: 'ADDON_NOT_AVAILABLE' });
    try {
      return res.json(await billing[action](req.auth.workspaceId, req.params.id));
    } catch (error) {
      return handleError(res, error, next);
    }
  };
  router.post('/extensions/:id', changeAddon('bookAddon'));
  router.delete('/extensions/:id', changeAddon('cancelAddon'));

  router.post('/portal', async (req, res, next) => {
    try {
      const redirect = mapRedirectResponse(await call('billing/portal', req), env);
      if (!redirect) return res.status(502).json({ error: BAD_REDIRECT_MESSAGE, code: 'REDIRECT_URL_REJECTED' });
      return res.json(redirect);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.post('/referrals', async (req, res, next) => {
    try {
      const link = mapReferralLinkResponse(await call('referrals/create', req));
      if (!link) return res.status(502).json({ error: 'Der Empfehlungslink konnte nicht erzeugt werden.', code: 'REFERRAL_LINK_INVALID' });
      res.set('Cache-Control', 'no-store');
      return res.status(201).json(link);
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  router.get('/billing-history', async (req, res, next) => {
    try {
      return res.json(mapBillingHistoryResponse(await call('billing/history', req), env));
    } catch (error) {
      return handleError(res, error, next);
    }
  });

  return router;
}

export default createAccountRouter();
