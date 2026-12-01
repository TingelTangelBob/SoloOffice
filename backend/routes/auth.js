import express from 'express';
import { randomUUID } from 'node:crypto';
import { pool, query } from '../database.js';
import { runWithRequestContext } from '../utils/requestContext.js';
import { requireAuth, loadSession, clearAuthCookies } from '../middleware/auth.js';
import { sendAccountEmail } from '../services/emailService.js';
import { systemMails } from '../services/emailTemplates.js';
import { lockRegistrationBootstrap } from '../services/registrationBootstrap.js';
import { assertWorkspaceCapacity, WorkspaceLimitError } from '../services/workspaceQuota.js';
import logger from '../utils/logger.js';
import { controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_MS,
  cookieOptions,
  createOpaqueToken,
  createWorkspaceSlug,
  hashOpaqueToken,
  hashPassword,
  isValidEmail,
  normaliseEmail,
  publicUser,
  publicWorkspace,
  validatePassword,
  verifyPassword,
} from '../utils/auth.js';

import { createAuthRateLimits } from '../middleware/authRateLimits.js';

const router = express.Router();
// Strenge Drosselung nur an den Endpunkten, an denen Zugangsdaten erraten werden können.
router.use(createAuthRateLimits());

function csrfCookieOptions() {
  return {
    httpOnly: false,
    sameSite: process.env.COOKIE_SAME_SITE || 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  };
}

function setAuthCookies(res, token) {
  res.cookie(SESSION_COOKIE, token, cookieOptions(SESSION_MAX_AGE_MS));
  res.cookie(CSRF_COOKIE, createOpaqueToken(), csrfCookieOptions());
}

function getClientMetadata(req) {
  return {
    ipAddress: req.ip || req.socket?.remoteAddress || null,
    userAgent: req.get('user-agent')?.slice(0, 1000) || null,
  };
}

async function createSession(client, userId, workspaceId, req) {
  const token = createOpaqueToken();
  const metadata = getClientMetadata(req);
  await client.query(`
    INSERT INTO sessions (token_hash, user_id, workspace_id, expires_at, ip_address, user_agent)
    VALUES ($1, $2, $3, NOW() + INTERVAL '30 days', $4, $5)
  `, [hashOpaqueToken(token), userId, workspaceId, metadata.ipAddress, metadata.userAgent]);
  return token;
}

async function getMemberships(userId) {
  const result = await query(`
    SELECT w.*, wm.role, wm.permissions
    FROM workspaces w
    JOIN workspace_members wm ON wm.workspace_id = w.id
    WHERE wm.user_id = $1
    ORDER BY w.created_at ASC
  `, [userId]);
  return result.rows.map(row => ({
    ...publicWorkspace(row, row.role),
    permissions: row.permissions || {},
  }));
}

async function getAuthResponse(token) {
  const auth = await loadSession(token);
  if (!auth) return null;
  const userResult = await query('SELECT * FROM users WHERE id = $1', [auth.userId]);
  const currentWorkspace = {
    ...publicWorkspace({
      id: auth.workspace.id,
      name: auth.workspace.name,
      slug: auth.workspace.slug,
      created_at: auth.workspace.createdAt,
      suspended_at: auth.workspace.suspendedAt,
    }, auth.role),
    permissions: auth.permissions,
  };
  return {
    user: userResult.rows[0] ? publicUser(userResult.rows[0]) : auth.user,
    workspace: currentWorkspace,
    workspaces: await getMemberships(auth.userId),
  };
}

function validateIdentityPayload(body) {
  const email = normaliseEmail(body.email);
  if (!isValidEmail(email)) return { error: 'Bitte eine gültige E-Mail-Adresse eingeben.' };
  const passwordError = validatePassword(body.password);
  if (passwordError) return { error: passwordError };
  return { email };
}

function publicAppUrl(req) {
  return (process.env.APP_BASE_URL || process.env.CORS_ORIGIN?.split(',')[0] || `${req.protocol}://${req.get('host') || 'localhost:8080'}`).replace(/\/$/, '');
}

function verificationRequired() {
  return process.env.REQUIRE_EMAIL_VERIFICATION === 'true';
}

async function sendVerificationEmail(req, { workspaceId, email, token, name }) {
  const link = `${publicAppUrl(req)}?verifyEmail=${encodeURIComponent(token)}`;
  const mail = systemMails.verification({ email, link, name });
  await sendAccountEmail({ fallbackWorkspaceId: workspaceId, to: email, ...mail });
}

async function sendPasswordResetEmail(req, { workspaceId, email, token, name }) {
  const link = `${publicAppUrl(req)}?resetPassword=${encodeURIComponent(token)}`;
  const mail = systemMails.passwordReset({ email, link, name, ttlHours: 1 });
  await sendAccountEmail({ fallbackWorkspaceId: workspaceId, to: email, ...mail });
}

/**
 * Registrierungsmodus der Fachapp selbst. Ist ein Control Plane angebunden
 * (gehosteter Betrieb), entstehen Konten ausschließlich über dessen
 * Registrierung (`/api/signup/*`) und die Eigentümer-Einladung: Die eigene
 * Registrierung ist dann für Fremde immer geschlossen. Self-Hosting ohne
 * Control Plane liest weiter `REGISTRATION_MODE`.
 */
export function effectiveRegistrationMode(env = process.env) {
  if (controlPlaneClientConfiguration(env).enabled) return 'invite-only';
  return env.REGISTRATION_MODE || 'closed-after-first';
}

export const MAIL_NOT_CONFIGURED_MESSAGE = 'Der E-Mail-Versand ist auf diesem System nicht eingerichtet. Bitte wenden Sie sich an den Betreiber.';

/**
 * Steht ohne Blick auf die eingegebene Adresse fest, dass diese Instanz keine
 * System-E-Mails verschicken kann? Der SMTP-Zugang je Workspace (Tabelle
 * `smtp_settings`) ist zeilenweise geschützt und vor der Anmeldung nicht
 * lesbar. Nur im gehosteten Betrieb (Control Plane angebunden) kommt der
 * Mailversand ausschließlich aus der Umgebung (`SMTP_HOST`); dort ist ein
 * fehlendes `SMTP_HOST` eindeutig. Self-Hosting bleibt bei der neutralen Antwort.
 */
export function instanceMailKnownMissing(env = process.env) {
  if (!controlPlaneClientConfiguration(env).enabled) return false;
  return !String(env.SMTP_HOST || '').trim();
}

/** Öffentlich: welche Registrierung gilt (die Anmeldeseite wählt danach ihren Ablauf). */
router.get('/config', (req, res) => {
  res.json({ signupAvailable: controlPlaneClientConfiguration().enabled });
});

router.post('/register', async (req, res) => {
  const identity = validateIdentityPayload(req.body || {});
  if (identity.error) return res.status(400).json({ error: identity.error });
  if (req.body.termsAccepted !== true) {
    return res.status(400).json({ error: 'Bitte bestätigen Sie, dass Sie Unternehmer sind und AGB sowie AVV akzeptieren.' });
  }

  const firstName = typeof req.body.firstName === 'string' ? req.body.firstName.trim().slice(0, 100) : '';
  const lastName = typeof req.body.lastName === 'string' ? req.body.lastName.trim().slice(0, 100) : '';
  const workspaceName = typeof req.body.workspaceName === 'string' && req.body.workspaceName.trim()
    ? req.body.workspaceName.trim().slice(0, 255)
    : 'Mein Workspace';
  const passwordHash = await hashPassword(req.body.password);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await lockRegistrationBootstrap(client);
    const registrationMode = effectiveRegistrationMode();
    const registeredUsers = await client.query('SELECT COUNT(*)::integer AS count FROM users');
    const isFirstRegistration = registeredUsers.rows[0]?.count === 0;
    if (registrationMode === 'invite-only' || (registrationMode === 'closed-after-first' && !isFirstRegistration)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Die öffentliche Registrierung ist derzeit geschlossen. Bitte verwenden Sie eine Einladung.' });
    }
    const existingUser = await client.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [identity.email]);
    if (existingUser.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Für diese E-Mail-Adresse existiert bereits ein Konto.' });
    }

    await assertWorkspaceCapacity(client);

    const emailVerificationToken = verificationRequired() ? createOpaqueToken() : null;
    const userResult = await client.query(`
      INSERT INTO users (
        email, password_hash, first_name, last_name, email_verified_at,
        email_verification_token_hash, email_verification_expires_at
      )
      VALUES ($1, $2, $3, $4, ${verificationRequired() ? 'NULL' : 'NOW()'}, $5, ${verificationRequired() ? "NOW() + INTERVAL '24 hours'" : 'NULL'})
      RETURNING *
    `, [identity.email, passwordHash, firstName, lastName, emailVerificationToken ? hashOpaqueToken(emailVerificationToken) : null]);
    const user = userResult.rows[0];
    const userCount = await client.query('SELECT COUNT(*)::integer AS count FROM users');
    const isFirstUser = userCount.rows[0].count === 1;
    let workspaceId;

    if (isFirstUser) {
      const workspaceResult = await client.query('SELECT id FROM workspaces ORDER BY created_at ASC LIMIT 1');
      workspaceId = workspaceResult.rows[0]?.id;
      if (!workspaceId) throw new Error('Initial workspace is missing');
      await client.query('UPDATE workspaces SET name = $1, updated_at = NOW() WHERE id = $2', [workspaceName, workspaceId]);
      await runWithRequestContext({ userId: user.id, workspaceId }, async () => {
        await client.query(`
          UPDATE company
          SET name = $1, email = $2, updated_at = NOW()
          WHERE workspace_id = $3
        `, [workspaceName, identity.email, workspaceId]);
        // Der initial Workspace aus Migration 021 ist bei der ersten echten
        // Registrierung neu für diesen Nutzer und soll die geführte Einrichtung zeigen.
        await client.query(`
          UPDATE workspace_setup
          SET setup_required = TRUE, updated_at = NOW()
          WHERE workspace_id = $1 AND completed_at IS NULL
        `, [workspaceId]);
      });
    } else {
      workspaceId = randomUUID();
      await client.query(`
        INSERT INTO workspaces (id, name, slug, created_by)
        VALUES ($1, $2, $3, $4)
      `, [workspaceId, workspaceName, createWorkspaceSlug(workspaceName), user.id]);

      await runWithRequestContext({ userId: user.id, workspaceId }, async () => {
        await client.query(`
          INSERT INTO company (name, address, city, postal_code, country, phone, email, tax_id, invoice_start_number, workspace_id)
          VALUES ($1, '', '', '', 'Deutschland', '', $2, '', 1, $3)
        `, [workspaceName, identity.email, workspaceId]);
        await client.query('INSERT INTO workspace_setup (workspace_id) VALUES ($1)', [workspaceId]);
        await client.query(`
          INSERT INTO hourly_rates (name, description, rate, tax_rate, is_default)
          VALUES ('Standard', 'Normale Arbeitszeit', 75, 19, TRUE)
        `);
        await client.query(`
          INSERT INTO material_templates (name, description, unit_price, unit, tax_rate, is_default)
          VALUES ('Kleinmaterial', 'Diverses Kleinmaterial', 15, 'Pauschale', 19, TRUE)
        `);
      });
    }

    await client.query(`
      INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES ($1, $2, 'owner')
    `, [workspaceId, user.id]);
    const token = verificationRequired() ? null : await createSession(client, user.id, workspaceId, req);
    await client.query('COMMIT');

    if (verificationRequired()) {
      try {
        await sendVerificationEmail(req, { workspaceId, email: identity.email, token: emailVerificationToken, name: [firstName, lastName].filter(Boolean).join(' ') });
      } catch (emailError) {
        // Account creation is complete; the operator can configure SMTP and
        // resend through a future admin flow without exposing a token here.
        logger.warn('Verifizierungs-E-Mail konnte nicht versendet werden', { error: emailError.message });
      }
      return res.status(201).json({
        verificationRequired: true,
        message: 'Bitte bestätigen Sie Ihre E-Mail-Adresse. Falls keine Nachricht ankommt, wenden Sie sich an den Administrator.',
      });
    }

    setAuthCookies(res, token);
    const payload = await getAuthResponse(token);
    return res.status(201).json(payload);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof WorkspaceLimitError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    return res.status(500).json({ error: 'Registrierung konnte nicht abgeschlossen werden' });
  } finally {
    client.release();
  }
});

router.post('/login', async (req, res) => {
  const identity = validateIdentityPayload(req.body || {});
  if (identity.error) return res.status(400).json({ error: identity.error });
  const userResult = await query('SELECT * FROM users WHERE LOWER(email) = LOWER($1) AND is_active = TRUE', [identity.email]);
  const user = userResult.rows[0];
  if (!user || !(await verifyPassword(req.body.password, user.password_hash))) {
    return res.status(401).json({ error: 'E-Mail-Adresse oder Passwort ist nicht korrekt.' });
  }
  if (verificationRequired() && !user.email_verified_at) {
    return res.status(403).json({
      error: 'Bitte bestätigen Sie zunächst Ihre E-Mail-Adresse.',
      code: 'EMAIL_NOT_VERIFIED',
    });
  }

  const memberships = await query(`
    SELECT workspace_id, role FROM workspace_members WHERE user_id = $1 ORDER BY created_at ASC
  `, [user.id]);
  if (memberships.rows.length === 0) return res.status(403).json({ error: 'Für dieses Konto ist kein Workspace freigeschaltet.' });

  const requestedWorkspaceId = typeof req.body.workspaceId === 'string' ? req.body.workspaceId : null;
  const membership = memberships.rows.find(row => row.workspace_id === requestedWorkspaceId) || memberships.rows[0];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const token = await createSession(client, user.id, membership.workspace_id, req);
    await client.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
    await client.query('COMMIT');
    setAuthCookies(res, token);
    return res.json(await getAuthResponse(token));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return res.status(500).json({ error: 'Anmeldung konnte nicht abgeschlossen werden' });
  } finally {
    client.release();
  }
});

router.get('/verify-email', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) return res.status(400).json({ error: 'Bestätigungstoken fehlt.' });
  const result = await query(`
    UPDATE users
    SET email_verified_at = COALESCE(email_verified_at, NOW()),
        email_verification_token_hash = NULL,
        email_verification_expires_at = NULL,
        updated_at = NOW()
    WHERE email_verification_token_hash = $1
      AND email_verification_expires_at > NOW()
    RETURNING id
  `, [hashOpaqueToken(token)]);
  if (result.rows.length === 0) return res.status(400).json({ error: 'Der Bestätigungslink ist ungültig oder abgelaufen.' });
  res.json({ message: 'E-Mail-Adresse erfolgreich bestätigt.' });
});

router.post('/forgot-password', async (req, res) => {
  const email = normaliseEmail(req.body?.email);
  const genericMessage = 'Wenn ein Konto mit dieser E-Mail-Adresse existiert, wurde eine Nachricht zum Zurücksetzen versendet.';
  // Unabhängig von der Adresse: verrät nichts über Konten.
  if (instanceMailKnownMissing()) return res.status(503).json({ error: MAIL_NOT_CONFIGURED_MESSAGE, code: 'MAIL_NOT_CONFIGURED' });
  if (!isValidEmail(email)) return res.json({ message: genericMessage });

  try {
    const userResult = await query('SELECT id, email, first_name, last_name FROM users WHERE LOWER(email) = LOWER($1) AND is_active = TRUE', [email]);
    const user = userResult.rows[0];
    if (user) {
      const token = createOpaqueToken();
      const workspaceResult = await query(`
        SELECT workspace_id FROM workspace_members WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1
      `, [user.id]);
      await query(`
        UPDATE users
        SET password_reset_token_hash = $1,
            password_reset_expires_at = NOW() + INTERVAL '1 hour',
            updated_at = NOW()
        WHERE id = $2
      `, [hashOpaqueToken(token), user.id]);
      try {
        await sendPasswordResetEmail(req, { workspaceId: workspaceResult.rows[0]?.workspace_id, email: user.email, token, name: [user.first_name, user.last_name].filter(Boolean).join(' ') });
      } catch (emailError) {
        logger.warn('Passwort-Reset-E-Mail konnte nicht versendet werden', { error: emailError.message });
      }
    }
  } catch (error) {
    // Keep the endpoint indistinguishable for unknown addresses and log only
    // the operational failure, never the requested address or token.
    logger.warn('Passwort-Reset-Anfrage konnte nicht verarbeitet werden', { error: error.message });
  }
  res.json({ message: genericMessage });
});

router.post('/reset-password', async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const passwordError = validatePassword(req.body?.password);
  if (!token || passwordError) return res.status(400).json({ error: passwordError || 'Zurücksetzungstoken fehlt.' });
  const passwordHash = await hashPassword(req.body.password);
  const result = await query(`
    UPDATE users
    SET password_hash = $1,
        password_reset_token_hash = NULL,
        password_reset_expires_at = NULL,
        updated_at = NOW()
    WHERE password_reset_token_hash = $2
      AND password_reset_expires_at > NOW()
      AND is_active = TRUE
    RETURNING id
  `, [passwordHash, hashOpaqueToken(token)]);
  if (result.rows.length === 0) return res.status(400).json({ error: 'Der Zurücksetzungslink ist ungültig oder abgelaufen.' });
  await query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1', [result.rows[0].id]);
  res.json({ message: 'Passwort erfolgreich geändert. Bitte melden Sie sich erneut an.' });
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({
    user: req.auth.user,
    workspace: {
      ...req.auth.workspace,
      role: req.auth.role,
      permissions: req.auth.permissions,
    },
    workspaces: await getMemberships(req.auth.userId),
  });
});

router.post('/logout', requireAuth, async (req, res) => {
  await query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1', [req.auth.sessionId]);
  clearAuthCookies(res);
  res.status(204).send();
});

router.post('/logout-all', requireAuth, async (req, res) => {
  await query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1', [req.auth.userId]);
  clearAuthCookies(res);
  res.status(204).send();
});

router.post('/switch-workspace/:workspaceId', requireAuth, async (req, res) => {
  const membership = await query(`
    SELECT workspace_id FROM workspace_members WHERE user_id = $1 AND workspace_id = $2
  `, [req.auth.userId, req.params.workspaceId]);
  if (membership.rows.length === 0) return res.status(404).json({ error: 'Workspace nicht gefunden' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1', [req.auth.sessionId]);
    const token = await createSession(client, req.auth.userId, req.params.workspaceId, req);
    await client.query('COMMIT');
    setAuthCookies(res, token);
    return res.json(await getAuthResponse(token));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return res.status(500).json({ error: 'Workspace konnte nicht gewechselt werden' });
  } finally {
    client.release();
  }
});

router.patch('/profile', requireAuth, async (req, res) => {
  const firstName = typeof req.body.firstName === 'string' ? req.body.firstName.trim().slice(0, 100) : '';
  const lastName = typeof req.body.lastName === 'string' ? req.body.lastName.trim().slice(0, 100) : '';
  const result = await query(`
    UPDATE users SET first_name = $1, last_name = $2, updated_at = NOW()
    WHERE id = $3
    RETURNING *
  `, [firstName, lastName, req.auth.userId]);
  res.json({ user: publicUser(result.rows[0]) });
});

router.post('/change-password', requireAuth, async (req, res) => {
  const passwordError = validatePassword(req.body.password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  const userResult = await query('SELECT password_hash FROM users WHERE id = $1', [req.auth.userId]);
  if (!userResult.rows[0] || !(await verifyPassword(req.body.currentPassword, userResult.rows[0].password_hash))) {
    return res.status(400).json({ error: 'Das bisherige Passwort ist nicht korrekt.' });
  }
  const passwordHash = await hashPassword(req.body.password);
  // Offene Reset-Links verlieren mit dem neuen Passwort ihre Gültigkeit.
  await query(`
    UPDATE users
    SET password_hash = $1,
        password_reset_token_hash = NULL,
        password_reset_expires_at = NULL,
        updated_at = NOW()
    WHERE id = $2
  `, [passwordHash, req.auth.userId]);
  await query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [req.auth.userId, req.auth.sessionId]);
  res.status(204).send();
});

router.delete('/account', requireAuth, async (req, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const userResult = await query('SELECT password_hash FROM users WHERE id = $1', [req.auth.userId]);
  if (!userResult.rows[0] || !(await verifyPassword(currentPassword, userResult.rows[0].password_hash))) {
    return res.status(400).json({ error: 'Das aktuelle Passwort ist nicht korrekt.' });
  }

  const ownedWorkspaces = await query(`
    SELECT w.id
    FROM workspaces w
    JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1 AND wm.role = 'owner'
  `, [req.auth.userId]);
  if (ownedWorkspaces.rows.length > 0) {
    return res.status(409).json({ error: 'Löschen Sie eigene Workspaces zuerst einzeln in der Workspace-Verwaltung. Dort werden Name, Passwort, Teamstatus und Folge-Workspace geprüft.', code: 'OWNED_WORKSPACES_MUST_BE_DELETED_FIRST' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM users WHERE id = $1', [req.auth.userId]);
    await client.query('COMMIT');
    clearAuthCookies(res);
    return res.status(204).send();
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return res.status(500).json({ error: 'Konto konnte nicht gelöscht werden' });
  } finally {
    client.release();
  }
});

router.post('/accept-invitation', async (req, res) => {
  const token = typeof req.body.token === 'string' ? req.body.token.trim() : '';
  const identity = validateIdentityPayload(req.body || {});
  if (!token || identity.error) return res.status(400).json({ error: identity.error || 'Einladungstoken fehlt.' });

  const invitationResult = await query(`
    SELECT * FROM workspace_invitations
    WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > NOW()
  `, [hashOpaqueToken(token)]);
  const invitation = invitationResult.rows[0];
  if (!invitation || invitation.email !== identity.email) return res.status(400).json({ error: 'Die Einladung ist ungültig oder abgelaufen.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let userResult = await client.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [identity.email]);
    let user = userResult.rows[0];
    if (user) {
      if (!(await verifyPassword(req.body.password, user.password_hash))) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Für dieses Konto ist das bestehende Passwort erforderlich.' });
      }
    } else {
      const passwordHash = await hashPassword(req.body.password);
      userResult = await client.query(`
        INSERT INTO users (email, password_hash, first_name, last_name, email_verified_at)
        VALUES ($1, $2, $3, $4, NOW()) RETURNING *
      `, [identity.email, passwordHash, req.body.firstName?.trim() || '', req.body.lastName?.trim() || '']);
      user = userResult.rows[0];
    }
    await client.query(`
      INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = NOW()
    `, [invitation.workspace_id, user.id, invitation.role]);
    await client.query('UPDATE workspace_invitations SET accepted_at = NOW() WHERE id = $1', [invitation.id]);
    const sessionToken = await createSession(client, user.id, invitation.workspace_id, req);
    await client.query('COMMIT');
    setAuthCookies(res, sessionToken);
    return res.status(201).json(await getAuthResponse(sessionToken));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return res.status(500).json({ error: 'Einladung konnte nicht angenommen werden' });
  } finally {
    client.release();
  }
});

export default router;
