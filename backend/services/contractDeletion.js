import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import logger from '../utils/logger.js';
import { runWithRequestContext } from '../utils/requestContext.js';
import { createBillingService } from './billing.js';
import { deleteWorkspaceData, removeWorkspaceBackupFiles } from './workspaceDeletion.js';

/**
 * Löschliste für beendete Abos (SO-116, AGB 9.4). Eine abgelaufene Testphase oder Beta
 * gehört nicht dazu (AGB 4.6, SO-117). Von selbst wird nichts
 * gelöscht: Der Betreiber bestätigt jeden Workspace einzeln im BP-Dashboard und
 * tippt dafür dessen Namen ein. Ob der Vertrag wirklich beendet und die Frist zum
 * Exportieren vorbei ist, prüft die Fachapp dabei selbst noch einmal.
 */

const OPERATION = 'workspace-loeschen';
const GRUND = { cancelled: 'gekuendigt', unpaid: 'nicht_bezahlt' };
const iso = value => (value ? new Date(value).toISOString() : null);

export class LoeschFehler extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function listeLoeschungen({ billing = createBillingService() } = {}) {
  const ended = await billing.endedContracts();
  return {
    abrechnungAktiv: billing.config.enabled,
    eintraege: ended.map(entry => ({
      id: entry.workspaceId,
      name: entry.name,
      email: entry.ownerEmail || '',
      grund: GRUND[entry.reason],
      vertragsende: iso(entry.endedAt),
      loeschbarAb: iso(entry.deletableFrom),
      loeschenBis: iso(entry.deleteBy),
      faellig: entry.due,
      zuletztAktiv: iso(entry.lastSeenAt),
    })),
  };
}

export function loeschHash({ workspaceId, name }) {
  return createHash('sha256').update(JSON.stringify({ operation: OPERATION, workspaceId, name })).digest('hex');
}

/** Endgültig löschen, samt Konten, die nur zu diesem Workspace gehörten. */
export async function loescheWorkspace({ workspaceId, vorgangId, name, akteur }, { db = pool, billing = createBillingService({ db }), removeFiles = removeWorkspaceBackupFiles } = {}) {
  const requestHash = loeschHash({ workspaceId, name });
  const antwort = { geloescht: true, vorgangId, workspaceId };
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Der Vorgang wird zusammen mit der Löschung gespeichert: Gibt es ihn schon, ist sie erledigt.
    const neu = await client.query(`
      INSERT INTO bp_dashboard_operations (vorgang_id, operation, request_hash) VALUES ($1, $2, $3)
      ON CONFLICT (vorgang_id) DO NOTHING RETURNING vorgang_id`, [vorgangId, OPERATION, requestHash]);
    if (!neu.rows.length) {
      const bekannt = (await client.query('SELECT operation, request_hash FROM bp_dashboard_operations WHERE vorgang_id = $1', [vorgangId])).rows[0];
      if (bekannt?.operation !== OPERATION || bekannt.request_hash !== requestHash) throw new LoeschFehler(409, 'Die Vorgangs-ID wurde für andere Daten verwendet.');
      await client.query('ROLLBACK');
      return antwort;
    }
    const workspace = (await client.query('SELECT name FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId])).rows[0];
    if (!workspace) throw new LoeschFehler(404, 'Workspace nicht gefunden.');
    if (workspace.name.trim() !== name) throw new LoeschFehler(400, 'Der Name stimmt nicht überein.');
    const ende = await billing.assertContractOver(client, workspaceId);

    const members = (await client.query('SELECT user_id FROM workspace_members WHERE workspace_id = $1', [workspaceId])).rows.map(row => row.user_id);
    await runWithRequestContext({ workspaceId }, () => deleteWorkspaceData(client, workspaceId));
    const accounts = await client.query(`
      DELETE FROM users u WHERE u.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = u.id)`, [members]);
    // Nachweis ohne Namen und Adressen.
    await client.query(`
      INSERT INTO control_plane_audit_events (operation, workspace_id, idempotency_key, operation_id, previous_state, next_state, reason)
      VALUES ('delete', $1, $2, $3, 'suspended', 'deleted', $4)`,
    [workspaceId, `bp-dashboard:${vorgangId}`, vorgangId, `Vertragsende ${ende.endedAt.toISOString().slice(0, 10)} (${GRUND[ende.reason]}), bestätigt im Dashboard`]);
    await client.query('COMMIT');
    logger.info('Workspace nach Vertragsende gelöscht', { workspaceId, akteur, accounts: accounts.rowCount });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  try {
    await removeFiles(workspaceId);
  } catch (error) {
    logger.error('Workspace-Backups konnten nach der Löschung nicht entfernt werden', { workspaceId, error: error.message });
  }
  return antwort;
}
