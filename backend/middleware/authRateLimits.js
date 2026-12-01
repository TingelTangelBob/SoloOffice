import { createHash } from 'node:crypto';
import { persistentRateLimit } from './rateLimit.js';
import { normaliseEmail } from '../utils/auth.js';

/**
 * Strenge Drosselung für die Anmelde-Endpunkte (Prüfbericht M5).
 *
 * Früher hing das strenge Limit am ganzen `/api/auth`-Router, also auch an
 * `/me`, `/config` und Logout. Hinter einem falsch gezählten Proxy teilten sich
 * dann alle Nutzer einen Zähler, und schon das Laden der Oberfläche sperrte die
 * Anmeldung für alle. Jetzt gilt das strenge Limit nur für Endpunkte, an denen
 * Passwörter, Tokens oder Postfächer erraten bzw. belastet werden können.
 *
 * Für Login und „Passwort vergessen“ kommt ein zweiter Zähler pro Konto hinzu
 * (normalisierte E-Mail, nur als Hash gespeichert). Er bremst verteilte Angriffe
 * auf ein einzelnes Konto, die das IP-Limit umgehen.
 */

export const AUTH_WINDOW_MS = 15 * 60 * 1000;

/** Methode + Pfad relativ zu `/api/auth`. */
export const STRICT_AUTH_ROUTES = Object.freeze([
  'POST /login',
  'POST /register',
  'POST /forgot-password',
  'POST /reset-password',
  'GET /verify-email',
  'POST /accept-invitation',
  'POST /change-password',
  'DELETE /account',
]);

const ACCOUNT_LIMITED_ROUTES = Object.freeze(['POST /login', 'POST /forgot-password']);

function routeKey(method, path) {
  // Express gleicht Pfade ohne `strict routing` auch mit abschließendem `/` ab.
  const normalisedPath = String(path || '').replace(/\/+$/, '') || '/';
  return `${String(method || '').toUpperCase()} ${normalisedPath}`;
}

export function isStrictAuthRoute(method, path) {
  return STRICT_AUTH_ROUTES.includes(routeKey(method, path));
}

export function isAccountLimitedAuthRoute(method, path) {
  return ACCOUNT_LIMITED_ROUTES.includes(routeKey(method, path));
}

/**
 * Schlüssel für das Kontolimit. Gibt `null` zurück, wenn keine verwertbare
 * E-Mail vorliegt; solche Anfragen scheitern ohnehin an der Validierung und
 * sollen keinen gemeinsamen Zähler füllen.
 */
export function authAccountKey(body) {
  const email = normaliseEmail(body?.email);
  if (!email || email.length > 320) return null;
  return createHash('sha256').update(email).digest('hex').slice(0, 40);
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function authRateLimitSettings(env = process.env) {
  return {
    ipMax: positiveInteger(env.AUTH_RATE_LIMIT_MAX, 30),
    accountMax: positiveInteger(env.AUTH_ACCOUNT_RATE_LIMIT_MAX, 10),
  };
}

/**
 * Middleware vor dem Auth-Router. Muss nach dem JSON-Parser stehen, damit die
 * E-Mail für das Kontolimit lesbar ist. `limiterFactory` ist für Tests
 * austauschbar.
 */
export function createAuthRateLimits({ env = process.env, limiterFactory = persistentRateLimit } = {}) {
  const { ipMax, accountMax } = authRateLimitSettings(env);
  const ipLimiter = limiterFactory({
    name: 'auth-ip',
    windowMs: AUTH_WINDOW_MS,
    max: ipMax,
    keyGenerator: req => req.ip,
    failClosed: true,
  });
  const accountLimiter = limiterFactory({
    name: 'auth-account',
    windowMs: AUTH_WINDOW_MS,
    max: accountMax,
    keyGenerator: req => `${routeKey(req.method, req.path)}:${authAccountKey(req.body)}`,
    failClosed: true,
  });

  return (req, res, next) => {
    if (!isStrictAuthRoute(req.method, req.path)) return next();
    return ipLimiter(req, res, (error) => {
      if (error) return next(error);
      if (!isAccountLimitedAuthRoute(req.method, req.path) || !authAccountKey(req.body)) return next();
      return accountLimiter(req, res, next);
    });
  };
}
