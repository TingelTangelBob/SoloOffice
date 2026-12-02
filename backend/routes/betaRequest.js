import express from 'express';
import { createHmac, randomBytes } from 'node:crypto';
import { submitBetaRequest } from '../services/betaRequests.js';
import { persistentRateLimit } from '../middleware/rateLimit.js';
import logger from '../utils/logger.js';
import { signupEnabled } from '../utils/signupConfig.js';

/**
 * Formular „Einladungscode / Warteliste“ der Website solooffice.de.
 *
 * Die Website ist statisch und schickt das Formular per fetch hierher. Die
 * Fachapp prüft Herkunft, Menge und Eingaben, speichert die Anfrage
 * (Tabelle `beta_requests`) und schickt die Mail ans Betreiberpostfach sowie
 * die Bestätigung an den Interessenten selbst (services/betaRequests.js).
 * Angenommen oder abgelehnt wird im BP-Dashboard über den Listener.
 *
 * Eingebunden VOR dem globalen CORS: Nur diese eine Route erlaubt die Website
 * als Herkunft, ohne Cookies (credentials: false). Der übrige API-Bereich
 * bleibt auf die App-Domain beschränkt. Ohne eingeschaltete Registrierung
 * (`SIGNUP_ENABLED`, Self-Hosting) antwortet sie 404.
 */

export const DEFAULT_BETA_REQUEST_ORIGINS = 'https://solooffice.de,https://www.solooffice.de';
const MAX_MESSAGE_LENGTH = 2000;
const FALLBACK = 'Bitte versuche es später noch einmal oder schreib an info@solooffice.de.';
const FAILED_MESSAGE = `Die Anfrage konnte gerade nicht verschickt werden. ${FALLBACK}`;
const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]{2,}$/;

// Die Mengenbegrenzung liegt in rate_limit_buckets. Dort soll keine IP-Adresse
// stehen: Schlüssel ist ein HMAC mit einem Zufallswert, der nur im Speicher
// dieses Prozesses lebt. Nach einem Neustart lässt er sich nicht mehr zuordnen.
const IP_KEY_SECRET = randomBytes(32);
export function anonymousIpKey(ip) {
  return createHmac('sha256', IP_KEY_SECRET).update(String(ip || '')).digest('hex').slice(0, 32);
}

export function betaRequestOrigins(env = process.env) {
  return String(env.BETA_REQUEST_ORIGINS || DEFAULT_BETA_REQUEST_ORIGINS).split(',').map(value => value.trim()).filter(Boolean);
}

export function validateBetaRequestInput(body) {
  const input = body && typeof body === 'object' ? body : {};
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!email) return { error: 'Bitte gib deine E-Mail-Adresse an.', field: 'email' };
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: 'Diese E-Mail-Adresse sieht nicht gültig aus.', field: 'email' };
  const message = typeof input.message === 'string' ? input.message.replace(/\r\n?/g, '\n').trim() : '';
  if (message.length > MAX_MESSAGE_LENGTH) return { error: `Die Nachricht darf höchstens ${MAX_MESSAGE_LENGTH} Zeichen lang sein.`, field: 'message' };
  return {
    value: {
      kind: input.kind === 'warteliste' ? 'warteliste' : 'einladung',
      email,
      usage: ['allein', 'team'].includes(input.usage) ? input.usage : '',
      message,
    },
  };
}

export function createBetaRequestRouter({
  limiter = persistentRateLimit({
    name: 'beta-request-ip',
    windowMs: 10 * 60 * 1000,
    max: Number(process.env.BETA_REQUEST_RATE_LIMIT_MAX || 5),
    keyGenerator: req => anonymousIpKey(req.ip),
    failClosed: true,
  }),
  env = process.env,
  submit = submitBetaRequest,
} = {}) {
  const router = express.Router();
  const origins = new Set(betaRequestOrigins(env));

  // CORS nur für diese Route: erlaubte Herkunft, kein Cookie, nur POST mit JSON.
  router.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (!origin || !origins.has(origin)) return res.sendStatus(403);
      res.set('Access-Control-Allow-Methods', 'POST');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Max-Age', '600');
      return res.sendStatus(204);
    }
    return next();
  });

  router.post('/', async (req, res, next) => {
    // Browser schicken bei fetch von der Website immer Origin. Fremde Seiten werden abgewiesen.
    if (!origins.has(req.get('origin') || '')) return res.status(403).json({ error: 'Herkunft nicht erlaubt.', code: 'ORIGIN_INVALID' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'Bitte als JSON senden.', code: 'UNSUPPORTED_MEDIA_TYPE' });
    if (!signupEnabled(env)) return res.status(404).json({ error: 'Nicht gefunden.', code: 'NOT_FOUND' });
    return limiter(req, res, next);
  }, express.json({ limit: '16kb' }), async (req, res) => {
    // Unsichtbares Feld: Menschen lassen es leer. Bots bekommen „ok“, es wird nichts gespeichert.
    if (typeof req.body?.website === 'string' && req.body.website.trim()) return res.json({ ok: true });
    const checked = validateBetaRequestInput(req.body);
    if (checked.error) return res.status(400).json({ error: checked.error, code: 'BETA_REQUEST_INVALID', field: checked.field });
    try {
      await submit(checked.value, { env });
      return res.json({ ok: true });
    } catch (error) {
      // Nur das Speichern kann scheitern; Mailfehler fängt der Dienst selbst ab.
      logger.error('Beta-Anfrage konnte nicht gespeichert werden', { error: error.message });
      return res.status(503).json({ error: FAILED_MESSAGE, code: 'BETA_REQUEST_NOT_SAVED' });
    }
  });

  router.use((_req, res) => res.status(405).json({ error: 'Nur POST.', code: 'METHOD_NOT_ALLOWED' }));
  return router;
}

export default createBetaRequestRouter();
