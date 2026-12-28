import express from 'express';
import { randomUUID } from 'node:crypto';
import { pool, query } from '../database.js';
import { clearAuthCookies, requireRole, requireWorkspaceFromParam } from '../middleware/auth.js';
import { runWithRequestContext } from '../utils/requestContext.js';
import {
  createOpaqueToken,
  createWorkspaceSlug,
  hashOpaqueToken,
  isValidEmail,
  normaliseEmail,
  publicWorkspace,
  verifyPassword,
} from '../utils/auth.js';
import { sendSystemEmail } from '../services/emailService.js';
import { systemMails } from '../services/emailTemplates.js';
import logger from '../utils/logger.js';
import { clearWorkspaceBusinessData } from '../services/workspaceData.js';
import { BillingError, createBillingService } from '../services/billing.js';
import { deleteAccountsWithoutWorkspace, deleteWorkspaceData, removeWorkspaceBackupFiles } from '../services/workspaceDeletion.js';
import { assertWorkspaceCapacity, getWorkspaceCapacity, WorkspaceLimitError, WorkspaceSelfServiceError, workspaceSelfServiceAllowed } from '../services/workspaceQuota.js';

const router = express.Router();
const billing = createBillingService();

router.get('/limits', async (req, res) => {
  const capacity = await getWorkspaceCapacity(pool);
  return res.json(capacity);
});

async function verifyDestructiveAction(req, res) {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const confirmedName = typeof req.body?.workspaceName === 'string' ? req.body.workspaceName.trim() : '';
  if (confirmedName !== req.auth.workspace.name) {
    res.status(400).json({ error: 'Der Workspace-Name stimmt nicht überein.', code: 'WORKSPACE_NAME_MISMATCH' });
    return false;
  }
  const result = await query('SELECT password_hash FROM users WHERE id = $1', [req.auth.userId]);
  if (!result.rows[0] || !(await verifyPassword(currentPassword, result.rows[0].password_hash))) {
    res.status(400).json({ error: 'Das aktuelle Passwort ist nicht korrekt.', code: 'PASSWORD_INVALID' });
    return false;
  }
  return true;
}

function publicAppUrl(req) {
  return (process.env.APP_BASE_URL || process.env.CORS_ORIGIN?.split(',')[0] || `${req.protocol}://${req.get('host') || 'localhost:8080'}`).replace(/\/$/, '');
}

router.get('/', async (req, res) => {
  const result = await query(`
    SELECT w.*, wm.role, wm.permissions
    FROM workspaces w
    JOIN workspace_members wm ON wm.workspace_id = w.id
    WHERE wm.user_id = $1
    ORDER BY w.created_at ASC
  `, [req.auth.userId]);
  res.json(result.rows.map(row => ({
    ...publicWorkspace(row, row.role),
    permissions: row.permissions || {},
  })));
});

router.post('/', async (req, res) => {
  if (!workspaceSelfServiceAllowed()) {
    const error = new WorkspaceSelfServiceError();
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 255) : '';
  if (!name) return res.status(400).json({ error: 'Bitte einen Workspace-Namen eingeben.' });

  const workspaceId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertWorkspaceCapacity(client);
    await client.query(`
      INSERT INTO workspaces (id, name, slug, created_by)
      VALUES ($1, $2, $3, $4)
    `, [workspaceId, name, createWorkspaceSlug(name), req.auth.userId]);
    await runWithRequestContext({ userId: req.auth.userId, workspaceId }, async () => {
      await client.query(`
        INSERT INTO company (name, address, city, postal_code, country, phone, email, tax_id, invoice_start_number, workspace_id)
        VALUES ($1, '', '', '', 'Deutschland', '', '', '', 1, $2)
      `, [name, workspaceId]);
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
    await client.query(`
      INSERT INTO workspace_members (workspace_id, user_id, role)
      VALUES ($1, $2, 'owner')
    `, [workspaceId, req.auth.userId]);
    await client.query('COMMIT');
    const result = await query('SELECT * FROM workspaces WHERE id = $1', [workspaceId]);
    return res.status(201).json({ ...publicWorkspace(result.rows[0], 'owner'), permissions: {} });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof WorkspaceLimitError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    return res.status(500).json({ error: 'Workspace konnte nicht angelegt werden' });
  } finally {
    client.release();
  }
});

router.patch('/:workspaceId', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim().slice(0, 255) : '';
  if (!name) return res.status(400).json({ error: 'Bitte einen Workspace-Namen eingeben.' });

  const result = await query(`
    UPDATE workspaces
    SET name = $1, updated_at = NOW()
    WHERE id = $2
    RETURNING *
  `, [name, req.params.workspaceId]);
  if (result.rows.length === 0) return res.status(404).json({ error: 'Workspace nicht gefunden.' });

  return res.json({
    ...publicWorkspace(result.rows[0], req.auth.role),
    permissions: req.auth.permissions || {},
  });
});

/**
 * Reset-Umfang aus der Anfrage. Fachdaten werden immer entfernt; Firmendaten
 * und der Umzugszustand sind ausdrücklich wählbar. Fehlende Angaben setzen
 * zurück, damit ein Reset ohne Optionen wirklich alles leert.
 */
function readResetOptions(body) {
  const raw = body?.resetOptions;
  if (raw === undefined || raw === null) return { companyProfile: true, takeover: true };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const known = ['companyProfile', 'takeover'];
  if (Object.keys(raw).some(key => !known.includes(key) || (raw[key] !== undefined && typeof raw[key] !== 'boolean'))) return null;
  return { companyProfile: raw.companyProfile !== false, takeover: raw.takeover !== false };
}

router.post('/:workspaceId/reset', requireWorkspaceFromParam('workspaceId'), requireRole('owner'), async (req, res) => {
  const resetOptions = readResetOptions(req.body);
  if (!resetOptions) {
    return res.status(400).json({ error: 'Die Auswahl zum Zurücksetzen ist ungültig.', code: 'RESET_OPTIONS_INVALID' });
  }
  if (!(await verifyDestructiveAction(req, res))) return;
  const workspaceId = req.params.workspaceId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lockedWorkspace = await client.query('SELECT id, name FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId]);
    if (!lockedWorkspace.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Workspace nicht gefunden.' });
    }
    if (String(req.body.workspaceName || '').trim() !== lockedWorkspace.rows[0].name) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Der Workspace-Name stimmt nicht überein.', code: 'WORKSPACE_NAME_MISMATCH' });
    }
    const sessionResult = await client.query('SELECT id, status FROM migration_sessions WHERE workspace_id = $1 FOR UPDATE', [workspaceId]);
    // Ein offener Umzug darf nur dann bestehen bleiben, wenn der Umzugszustand
    // ausdrücklich erhalten werden soll. Sonst würde die Sitzung ohne ihre
    // Importläufe weiterlaufen.
    if (sessionResult.rows[0]?.status === 'open' && !resetOptions.takeover) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Es läuft noch eine Umzugssitzung. Schließen Sie sie unter „Datenübernahme“ ab oder setzen Sie beim Zurücksetzen auch den Umzugsstatus zurück.',
        code: 'TAKEOVER_OPEN',
      });
    }
    const plan = await runWithRequestContext({ userId: req.auth.userId, workspaceId }, async () => {
      const keptCutover = !resetOptions.takeover && resetOptions.companyProfile
        ? (await client.query('SELECT import_cutover_date FROM company WHERE workspace_id = $1', [workspaceId])).rows[0]?.import_cutover_date
        : null;
      const result = await clearWorkspaceBusinessData(client, workspaceId, resetOptions);
      await client.query('DELETE FROM workspace_invitations WHERE workspace_id = $1', [workspaceId]);
      await client.query('DELETE FROM user_notification_settings WHERE workspace_id = $1', [workspaceId]);
      await client.query("UPDATE sessions SET revoked_at = NOW() WHERE workspace_id = $1 AND id <> $2 AND revoked_at IS NULL", [workspaceId, req.auth.sessionId]);
      // Ein zurückgesetzter Workspace bleibt direkt benutzbar und erhält die
      // gleichen neutralen Startwerte wie ein neu angelegter Workspace.
      if (resetOptions.companyProfile) {
        await client.query(`
          INSERT INTO company (name, address, city, postal_code, country, phone, email, tax_id, invoice_start_number, workspace_id, import_cutover_date)
          VALUES ($1, '', '', '', 'Deutschland', '', '', '', 1, $2, $3)
        `, [lockedWorkspace.rows[0].name, workspaceId, keptCutover || null]);
        await client.query(`
          INSERT INTO hourly_rates (name, description, rate, tax_rate, is_default)
          VALUES ('Standard', 'Normale Arbeitszeit', 75, 19, TRUE)
        `);
        await client.query(`
          INSERT INTO material_templates (name, description, unit_price, unit, tax_rate, is_default)
          VALUES ('Kleinmaterial', 'Diverses Kleinmaterial', 15, 'Pauschale', 19, TRUE)
        `);
      }
      if (resetOptions.companyProfile) {
        await client.query(`
          UPDATE workspace_setup SET current_step = 1, completed_at = NULL,
            migration_choice = CASE WHEN $2 THEN 'undecided' ELSE migration_choice END,
            setup_required = TRUE, updated_at = NOW()
          WHERE workspace_id = $1
        `, [workspaceId, resetOptions.takeover]);
      } else if (resetOptions.takeover) {
        // Firmendaten bleiben, der Umzug beginnt von vorn: Stichtag und
        // Übernahmeentscheidung gehören zum Umzug, nicht zu den Firmendaten.
        await client.query(`UPDATE company SET import_cutover_date = NULL WHERE workspace_id = $1`, [workspaceId]);
        await client.query(`
          UPDATE workspace_setup SET migration_choice = 'undecided', updated_at = NOW()
          WHERE workspace_id = $1
        `, [workspaceId]);
      }
      return result;
    });
    await client.query('COMMIT');
    try {
      await removeWorkspaceBackupFiles(workspaceId);
    } catch (error) {
      logger.error('Workspace-Sicherungen konnten nach dem Reset nicht entfernt werden', { workspaceId, error: error.message });
    }
    return res.json({ success: true, resetOptions: { companyProfile: plan.companyProfile, takeover: plan.takeover } });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    logger.error('Workspace-Reset fehlgeschlagen', { workspaceId, error: error.message });
    return res.status(500).json({ error: 'Workspace konnte nicht zurückgesetzt werden.' });
  } finally {
    client.release();
  }
});

router.delete('/:workspaceId', requireWorkspaceFromParam('workspaceId'), requireRole('owner'), async (req, res) => {
  if (!(await verifyDestructiveAction(req, res))) return;
  const workspaceId = req.params.workspaceId;
  const client = await pool.connect();
  let nextWorkspaceId = null;
  try {
    await client.query('BEGIN');
    const lockedWorkspace = await client.query('SELECT id, name FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId]);
    if (!lockedWorkspace.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Workspace nicht gefunden.' });
    }
    if (String(req.body.workspaceName || '').trim() !== lockedWorkspace.rows[0].name) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Der Workspace-Name stimmt nicht überein.', code: 'WORKSPACE_NAME_MISMATCH' });
    }
    const membershipResult = await client.query('SELECT user_id FROM workspace_members WHERE workspace_id = $1 FOR UPDATE', [workspaceId]);
    if (membershipResult.rows.length > 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Der Workspace hat weitere Mitglieder. Entfernen oder übertragen Sie diese zuerst.', code: 'WORKSPACE_HAS_MEMBERS' });
    }
    const alternatives = await client.query(`
      SELECT w.id FROM workspaces w
      JOIN workspace_members wm ON wm.workspace_id = w.id
      WHERE wm.user_id = $1 AND w.id <> $2
      ORDER BY w.created_at ASC LIMIT 1 FOR UPDATE OF w
    `, [req.auth.userId, workspaceId]);
    nextWorkspaceId = alternatives.rows[0]?.id || null;
    // Gehostet lässt sich kein Ersatz anlegen. Dort endet mit dem letzten Workspace auch
    // das Konto, aber nur, wenn die Anfrage das ausdrücklich bestätigt (SO-119).
    const lastHosted = !nextWorkspaceId && !workspaceSelfServiceAllowed();
    if (lastHosted && req.body.deleteAccount !== true) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Das ist Ihr letzter Workspace. Mit ihm wird auch Ihr Konto gelöscht. Bitte laden Sie die Seite neu und bestätigen Sie das.', code: 'LAST_WORKSPACE_DELETES_ACCOUNT' });
    }
    if (!nextWorkspaceId && !lastHosted) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Legen Sie zuerst einen Ersatz-Workspace an. Danach können Sie diesen Workspace löschen und werden in den Ersatz gewechselt.', code: 'LAST_WORKSPACE' });
    }
    await billing.assertDeletable(client, workspaceId);
    if (nextWorkspaceId) await client.query('UPDATE sessions SET workspace_id = $1 WHERE id = $2 AND user_id = $3', [nextWorkspaceId, req.auth.sessionId, req.auth.userId]);
    await runWithRequestContext({ userId: req.auth.userId, workspaceId }, () => deleteWorkspaceData(client, workspaceId));
    if (lastHosted) await deleteAccountsWithoutWorkspace(client, [req.auth.userId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof BillingError) return res.status(error.status).json({ error: error.message, code: error.code });
    logger.error('Workspace-Löschung fehlgeschlagen', { workspaceId, error: error.message });
    return res.status(500).json({ error: 'Workspace konnte nicht gelöscht werden.' });
  } finally {
    client.release();
  }

  try {
    await removeWorkspaceBackupFiles(workspaceId);
  } catch (error) {
    logger.error('Workspace-Backups konnten nach der Löschung nicht entfernt werden', { workspaceId, error: error.message });
  }

  if (!nextWorkspaceId) {
    clearAuthCookies(res);
    return res.json({ signedOut: true, workspace: null, workspaces: [] });
  }
  const { active, remaining } = await runWithRequestContext({ userId: req.auth.userId, workspaceId: nextWorkspaceId }, async () => {
    const [activeResult, remainingResult] = await Promise.all([
      query(`
        SELECT w.*, wm.role, wm.permissions FROM workspaces w
        JOIN workspace_members wm ON wm.workspace_id = w.id
        WHERE w.id = $1 AND wm.user_id = $2
      `, [nextWorkspaceId, req.auth.userId]),
      query(`
        SELECT w.*, wm.role, wm.permissions FROM workspaces w
        JOIN workspace_members wm ON wm.workspace_id = w.id WHERE wm.user_id = $1
        ORDER BY w.created_at ASC
      `, [req.auth.userId]),
    ]);
    return { active: activeResult, remaining: remainingResult };
  });
  return res.json({
    signedOut: false,
    workspace: { ...publicWorkspace(active.rows[0], active.rows[0].role), permissions: active.rows[0].permissions || {} },
    workspaces: remaining.rows.map(row => ({ ...publicWorkspace(row, row.role), permissions: row.permissions || {} })),
  });
});

router.get('/:workspaceId/members', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const result = await query(`
    SELECT u.id, u.email, u.first_name, u.last_name, u.created_at, wm.role, wm.permissions, wm.created_at AS joined_at
    FROM workspace_members wm
    JOIN users u ON u.id = wm.user_id
    WHERE wm.workspace_id = $1
    ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, u.email
  `, [req.params.workspaceId]);
  res.json(result.rows.map(row => ({
    id: row.id,
    email: row.email,
    firstName: row.first_name || '',
    lastName: row.last_name || '',
    role: row.role,
    permissions: row.permissions || {},
    joinedAt: row.joined_at,
  })));
});

router.get('/:workspaceId/invitations', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const result = await query(`
    SELECT id, email, role, expires_at, accepted_at, created_at
    FROM workspace_invitations
    WHERE workspace_id = $1
    ORDER BY created_at DESC
  `, [req.params.workspaceId]);
  res.json(result.rows.map(row => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
  })));
});

router.post('/:workspaceId/invitations', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const email = normaliseEmail(req.body.email);
  const role = ['admin', 'member', 'viewer'].includes(req.body.role) ? req.body.role : 'member';
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse eingeben.' });
  if (req.auth.role !== 'owner' && role === 'admin') {
    return res.status(403).json({ error: 'Nur der Workspace-Eigentümer darf Administratoren einladen.' });
  }

  const existingMember = await query(`
    SELECT 1 FROM workspace_members wm JOIN users u ON u.id = wm.user_id
    WHERE wm.workspace_id = $1 AND LOWER(u.email) = LOWER($2)
  `, [req.params.workspaceId, email]);
  if (existingMember.rows.length > 0) return res.status(409).json({ error: 'Diese Person ist bereits Mitglied.' });

  const token = createOpaqueToken();
  const client = await pool.connect();
  let row;
  try {
    await client.query('BEGIN');
    await billing.assertMemberSlot(client, req.params.workspaceId);
    const result = await client.query(`
      INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
      VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '7 days')
      RETURNING id, email, role, expires_at, created_at
    `, [req.params.workspaceId, email, role, hashOpaqueToken(token), req.auth.userId]);
    await client.query('COMMIT');
    row = result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof BillingError) return res.status(error.status).json({ error: error.message, code: error.code });
    logger.error('Workspace-Einladung fehlgeschlagen', { error: error.message });
    return res.status(500).json({ error: 'Die Einladung konnte nicht angelegt werden.' });
  } finally {
    client.release();
  }
  const inviteLink = `${publicAppUrl(req)}?invite=${encodeURIComponent(token)}`;
  try {
    await sendSystemEmail({
      workspaceId: req.params.workspaceId,
      to: email,
      ...systemMails.workspaceInvitation({
        email,
        link: inviteLink,
        workspaceName: req.auth.workspace?.name || 'SoloOffice',
        invitedBy: req.auth.user?.displayName || req.auth.user?.email || '',
        role,
        expiresInDays: 7,
      }),
    });
  } catch (emailError) {
    logger.warn('Workspace-Einladung konnte nicht per E-Mail versendet werden', { error: emailError.message });
  }
  res.status(201).json({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    ...(process.env.EXPOSE_INVITATION_TOKENS === 'true' ? { inviteToken: token, inviteLink } : {}),
  });
});

router.patch('/:workspaceId/members/:userId', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const role = req.body.role;
  if (!['admin', 'member', 'viewer'].includes(role)) return res.status(400).json({ error: 'Ungültige Rolle.' });
  if (req.params.userId === req.auth.userId) return res.status(400).json({ error: 'Die eigene Rolle kann hier nicht geändert werden.' });
  if (req.auth.role !== 'owner' && role === 'admin') return res.status(403).json({ error: 'Nur der Workspace-Eigentümer darf Administratoren ernennen.' });

  const result = await query(`
    UPDATE workspace_members
    SET role = $1, updated_at = NOW()
    WHERE workspace_id = $2 AND user_id = $3 AND role <> 'owner'
    RETURNING workspace_id, user_id, role, permissions
  `, [role, req.params.workspaceId, req.params.userId]);
  if (result.rows.length === 0) return res.status(404).json({ error: 'Mitglied nicht gefunden.' });
  res.json(result.rows[0]);
});

router.delete('/:workspaceId/members/:userId', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  if (req.params.userId === req.auth.userId) return res.status(400).json({ error: 'Sie können sich nicht selbst entfernen.' });
  const result = await query(`
    DELETE FROM workspace_members
    WHERE workspace_id = $1 AND user_id = $2 AND role <> 'owner'
    RETURNING user_id
  `, [req.params.workspaceId, req.params.userId]);
  if (result.rows.length === 0) return res.status(404).json({ error: 'Mitglied nicht gefunden.' });
  res.status(204).send();
});

router.delete('/:workspaceId/invitations/:invitationId', requireWorkspaceFromParam('workspaceId'), requireRole('owner', 'admin'), async (req, res) => {
  const result = await query(`
    DELETE FROM workspace_invitations WHERE id = $1 AND workspace_id = $2 RETURNING id
  `, [req.params.invitationId, req.params.workspaceId]);
  if (result.rows.length === 0) return res.status(404).json({ error: 'Einladung nicht gefunden.' });
  res.status(204).send();
});

export default router;
