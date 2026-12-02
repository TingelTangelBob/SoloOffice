import { createOpaqueToken, hashOpaqueToken } from '../utils/auth.js';

/**
 * Einladungscodes für die Registrierung (übertragen aus
 * `control-plane/src/invites.js`). Gespeichert wird nur der SHA-256-Hash; der
 * Klartext existiert genau einmal, in der Mail an den Interessenten.
 */

export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
export const INVITE_VALID_DAYS = 14;

export function normaliseInviteToken(value) {
  return String(value ?? '').trim();
}

export function isInviteTokenShape(value) {
  return INVITE_TOKEN_RE.test(normaliseInviteToken(value));
}

export function createInviteToken() {
  const token = createOpaqueToken();
  return { token, tokenHash: hashOpaqueToken(token) };
}

/** Link für die Registrierung; `einladung`, weil `invite` in der Fachapp die Workspace-Einladung ist. */
export function inviteUrl(baseUrl, token) {
  const target = new URL(`${String(baseUrl || 'http://localhost:8080').replace(/\/+$/, '')}/`);
  target.searchParams.set('einladung', token);
  return target.toString();
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Prüft eine geladene Einladung. `null` heißt: darf benutzt werden. Sonst
 * Ablehnung mit Code, Status und Text. Reine Funktion.
 */
export function inviteRejection(invite, { now = new Date(), email = null } = {}) {
  if (!invite) return { code: 'INVITE_INVALID', status: 403, message: 'Der Einladungscode ist ungültig.' };
  if (toDate(invite.revoked_at)) return { code: 'INVITE_REVOKED', status: 403, message: 'Diese Einladung wurde zurückgezogen.' };
  const expiresAt = toDate(invite.expires_at);
  if (expiresAt && expiresAt.getTime() <= now.getTime()) return { code: 'INVITE_EXPIRED', status: 403, message: 'Der Einladungscode ist abgelaufen.' };
  if (Number(invite.uses || 0) >= Number(invite.max_uses || 0)) return { code: 'INVITE_EXHAUSTED', status: 403, message: 'Diese Einladung wurde bereits verbraucht.' };
  if (invite.email && String(invite.email).toLowerCase() !== String(email ?? '').toLowerCase()) {
    return { code: 'INVITE_EMAIL_MISMATCH', status: 403, message: 'Diese Einladung gilt für eine andere E-Mail-Adresse.' };
  }
  return null;
}
