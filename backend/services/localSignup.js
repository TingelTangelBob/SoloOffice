import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import { createOpaqueToken, hashOpaqueToken } from '../utils/auth.js';
import logger from '../utils/logger.js';
import { publicAppBaseUrl } from '../utils/publicAppUrl.js';
import { signupRegistrationMode } from '../utils/signupConfig.js';
import { provisionWorkspace } from './controlPlaneWorkspaces.js';
import { sendAccountEmail } from './emailService.js';
import { systemMails } from './emailTemplates.js';
import { inviteRejection, isInviteTokenShape, normaliseInviteToken } from './registrationInvites.js';

/**
 * Öffentliche Registrierung in der Fachapp (übertragen aus
 * `control-plane/src/customerService.js`, `signup*`).
 *
 * Ablauf ohne Stripe:
 * 1. `start`: Name, Adresse, Zustimmung und (im Modus `invite_only`) ein
 *    Einladungscode. Die Antwort ist immer gleich, damit niemand erkennt, ob
 *    eine Adresse bekannt ist. Danach geht eine Bestätigungsmail raus.
 * 2. `verify`: Der Link aus der Mail bestätigt die Adresse. Danach entsteht
 *    der Workspace direkt (`provisionWorkspace`, idempotent je Registrierung)
 *    mit Eigentümer-Einladung per Mail. Die Warteseite bekommt ein
 *    Fortsetzungs-Token.
 * 3. `status`: Zustand für die Warteseite. Eine fehlgeschlagene Anlage wird
 *    höchstens alle 30 Sekunden erneut versucht.
 *
 * Mails laufen nach dem Commit und nie in einer offenen Transaktion. Ein
 * Mailfehler macht die Registrierung nicht ungültig; „erneut senden“ holt
 * die Bestätigung nach.
 */

export const VERIFICATION_TTL_HOURS = 24;
export const STATUS_TOKEN_TTL_MINUTES = 60;
export const MAIL_COOLDOWN_SECONDS = 60;
const PROVISION_RETRY_SECONDS = 30;

export class SignupError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const exposeTestTokens = env => env.EXPOSE_INVITATION_TOKENS === 'true';

// Nur im Testbetrieb (EXPOSE_INVITATION_TOKENS): Einrichtungslink für die Warteseite.
const testOwnerLinks = new Map();

async function inTransaction(db, callback) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function lockAddress(client, email) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))', [`signup:${email}`]);
}

async function sendVerificationMail({ email, name, token }, { env, send }) {
  const base = publicAppBaseUrl(env);
  if (!base) {
    logger.warn('Bestätigungsmail ohne öffentliche Adresse: APP_BASE_URL fehlt');
    return false;
  }
  try {
    await send({ to: email, ...systemMails.verification({ email, name, link: `${base}/?verify=${encodeURIComponent(token)}` }) });
    return true;
  } catch (error) {
    logger.warn('Bestätigungsmail der Registrierung konnte nicht versendet werden', { error: error.message });
    return false;
  }
}

/** Antwort für `signup/config` im Format, das `mapSignupConfig` erwartet. */
export function signupConfig(env = process.env) {
  const registrationMode = signupRegistrationMode(env);
  return {
    registrationMode,
    inviteRequired: registrationMode === 'invite_only',
    stripeConfigured: false,
    betaSignupEnabled: false,
    betaSignupAvailable: false,
    plans: [],
  };
}

/** Neues Bestätigungstoken für eine offene Registrierung, höchstens einmal je Minute. */
async function refreshVerification(client, registration) {
  const sentAt = registration.verification_sent_at ? new Date(registration.verification_sent_at).getTime() : 0;
  if (Date.now() - sentAt < MAIL_COOLDOWN_SECONDS * 1000) return null;
  const token = createOpaqueToken();
  await client.query(`
    UPDATE signup_registrations
    SET verification_token_hash = $1, verification_expires_at = NOW() + ($2 || ' hours')::interval,
        verification_sent_at = NOW(), updated_at = NOW()
    WHERE id = $3
  `, [hashOpaqueToken(token), String(VERIFICATION_TTL_HOURS), registration.id]);
  return token;
}

/**
 * Registrierung beginnen. `input` ist bereits durch `validateStartInput`
 * geprüft (email, name, Zustimmung, optional inviteToken).
 */
export async function startSignup(input, { db = pool, env = process.env, send = sendAccountEmail } = {}) {
  const inviteRequired = signupRegistrationMode(env) === 'invite_only';
  const inviteToken = normaliseInviteToken(input.inviteToken);
  if (inviteRequired && !inviteToken) throw new SignupError(403, 'INVITE_REQUIRED', 'Für die Registrierung wird ein Einladungscode benötigt.');
  if (inviteRequired && !isInviteTokenShape(inviteToken)) throw new SignupError(403, 'INVITE_INVALID', 'Der Einladungscode ist ungültig.');
  const email = input.email;

  const outcome = await inTransaction(db, async client => {
    await lockAddress(client, email);
    // Einladung zuerst prüfen: Die Antwort darf nicht verraten, ob die Adresse schon existiert.
    let invite = null;
    if (inviteToken && isInviteTokenShape(inviteToken)) {
      const found = await client.query('SELECT * FROM registration_invites WHERE token_hash = $1 FOR UPDATE', [hashOpaqueToken(inviteToken)]);
      invite = found.rows[0] || null;
      const rejection = inviteRejection(invite, { email });
      if (rejection) {
        if (inviteRequired) return { rejection };
        invite = null;
      }
    }

    const existing = (await client.query('SELECT * FROM signup_registrations WHERE LOWER(email) = LOWER($1) FOR UPDATE', [email])).rows[0];
    if (existing) {
      // Offene Registrierung: wie „erneut senden“. Bestätigte: nichts tun.
      if (existing.verified_at) return { token: null };
      return { token: await refreshVerification(client, existing), name: existing.name };
    }

    const token = createOpaqueToken();
    await client.query(`
      INSERT INTO signup_registrations (email, name, invite_id, verification_token_hash, verification_expires_at, verification_sent_at)
      VALUES ($1, $2, $3, $4, NOW() + ($5 || ' hours')::interval, NOW())
    `, [email, input.name, invite?.id || null, hashOpaqueToken(token), String(VERIFICATION_TTL_HOURS)]);
    if (invite) {
      await client.query('UPDATE registration_invites SET uses = uses + 1 WHERE id = $1', [invite.id]);
      await client.query(`
        UPDATE beta_requests SET invite_redeemed_at = COALESCE(invite_redeemed_at, NOW()), updated_at = NOW()
        WHERE invite_id = $1
      `, [invite.id]);
    }
    return { token, name: input.name };
  });

  if (outcome.rejection) throw new SignupError(outcome.rejection.status, outcome.rejection.code, outcome.rejection.message);
  if (outcome.token) await sendVerificationMail({ email, name: outcome.name, token: outcome.token }, { env, send });
  return { ok: true, ...(outcome.token && exposeTestTokens(env) ? { verificationToken: outcome.token } : {}) };
}

export async function resendSignup({ email }, { db = pool, env = process.env, send = sendAccountEmail } = {}) {
  const outcome = await inTransaction(db, async client => {
    await lockAddress(client, email);
    const existing = (await client.query('SELECT * FROM signup_registrations WHERE LOWER(email) = LOWER($1) AND verified_at IS NULL FOR UPDATE', [email])).rows[0];
    if (!existing) return { token: null };
    return { token: await refreshVerification(client, existing), name: existing.name };
  });
  if (outcome.token) await sendVerificationMail({ email, name: outcome.name, token: outcome.token }, { env, send });
  return { ok: true, ...(outcome.token && exposeTestTokens(env) ? { verificationToken: outcome.token } : {}) };
}

function provisionHash(registration) {
  return createHash('sha256').update(JSON.stringify({ name: registration.name, email: registration.email.toLowerCase() })).digest('hex');
}

/**
 * Legt den Workspace einer bestätigten Registrierung an (idempotent je
 * Registrierung) und schickt die Eigentümer-Einladung. Wirft nie; das
 * Ergebnis steht in `provisioning_state`.
 *
 * @returns {Promise<'created' | 'failed' | 'pending'>}
 */
export async function ensureWorkspaceForRegistration(registrationId, {
  db = pool, env = process.env, send = sendAccountEmail, provision = provisionWorkspace, minRetrySeconds = 0,
} = {}) {
  const registration = (await db.query('SELECT * FROM signup_registrations WHERE id = $1', [registrationId])).rows[0];
  if (!registration || !registration.verified_at) return 'pending';
  if (registration.workspace_id) return 'created';
  if (registration.provisioning_state === 'failed' && minRetrySeconds > 0
    && Date.now() - new Date(registration.updated_at).getTime() < minRetrySeconds * 1000) return 'failed';

  let result;
  try {
    result = await provision({
      name: registration.name,
      ownerEmail: registration.email.toLowerCase(),
      idempotencyKey: `fachapp-signup:${registration.id}`,
      operationId: registration.id,
      requestHash: provisionHash(registration),
    });
  } catch (error) {
    logger.error('Workspace für Registrierung konnte nicht angelegt werden', { registrationId, error: error.message });
    await db.query("UPDATE signup_registrations SET provisioning_state = 'failed', provisioning_error = 'PROVISIONING_FAILED', updated_at = NOW() WHERE id = $1", [registrationId]);
    return 'failed';
  }

  const workspaceId = result.body?.workspaceId;
  if (result.status >= 300 || !workspaceId) {
    const code = String(result.body?.code || 'PROVISIONING_REJECTED').slice(0, 80);
    await db.query("UPDATE signup_registrations SET provisioning_state = 'failed', provisioning_error = $2, updated_at = NOW() WHERE id = $1", [registrationId, code]);
    return 'failed';
  }
  await db.query(`
    UPDATE signup_registrations
    SET workspace_id = $2, provisioning_state = 'created', provisioning_error = NULL, updated_at = NOW()
    WHERE id = $1
  `, [registrationId, workspaceId]);

  if (!result.replayed) {
    const base = publicAppBaseUrl(env);
    const link = result.ownerInvitationToken ? `${base}/?invite=${encodeURIComponent(result.ownerInvitationToken)}` : `${base}/`;
    if (exposeTestTokens(env) && result.ownerInvitationToken) testOwnerLinks.set(registrationId, link);
    try {
      await send({ to: registration.email, ...systemMails.workspaceReady({ email: registration.email, link, workspaceName: registration.name }) });
    } catch (error) {
      logger.warn('Eigentümer-Einladung der Registrierung konnte nicht versendet werden', { registrationId, error: error.message });
    }
  }
  return 'created';
}

/** Adresse bestätigen, Workspace anlegen, Fortsetzungs-Token ausgeben. */
export async function verifySignup({ token }, options = {}) {
  const { db = pool } = options;
  const statusToken = createOpaqueToken();
  const registration = await inTransaction(db, async client => {
    const result = await client.query(`
      UPDATE signup_registrations
      SET verified_at = COALESCE(verified_at, NOW()), verification_token_hash = NULL, verification_expires_at = NULL,
          status_token_hash = $2, status_token_expires_at = NOW() + ($3 || ' minutes')::interval, updated_at = NOW()
      WHERE verification_token_hash = $1 AND verification_expires_at > NOW()
      RETURNING id
    `, [hashOpaqueToken(token), hashOpaqueToken(statusToken), String(STATUS_TOKEN_TTL_MINUTES)]);
    return result.rows[0] || null;
  });
  if (!registration) throw new SignupError(400, 'VERIFICATION_INVALID', 'Der Bestätigungslink ist ungültig oder abgelaufen.');
  await ensureWorkspaceForRegistration(registration.id, options);
  return { verified: true, next: 'workspace', statusToken, statusTokenExpiresInSeconds: STATUS_TOKEN_TTL_MINUTES * 60 };
}

const STATE_FOR = { created: 'invitation_sent', failed: 'failed', pending: 'creating_workspace' };

/** Zustand für die Warteseite. */
export async function signupStatus({ token }, options = {}) {
  const { db = pool, env = process.env } = options;
  const registration = (await db.query(`
    SELECT id FROM signup_registrations WHERE status_token_hash = $1 AND status_token_expires_at > NOW()
  `, [hashOpaqueToken(token)])).rows[0];
  if (!registration) throw new SignupError(404, 'STATUS_TOKEN_INVALID', 'Der Link zur Statusanzeige ist abgelaufen. Bitte wenden Sie sich an den Support.');
  const outcome = await ensureWorkspaceForRegistration(registration.id, { ...options, minRetrySeconds: PROVISION_RETRY_SECONDS });
  const response = { state: STATE_FOR[outcome] };
  const link = exposeTestTokens(env) ? testOwnerLinks.get(registration.id) : null;
  if (outcome === 'created' && link) response.ownerInvitation = { link };
  return response;
}
