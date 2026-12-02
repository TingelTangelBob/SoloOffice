import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import { setWorkspaceSuspension } from './controlPlaneWorkspaces.js';

/**
 * Fachlogik des BP-Dashboard-Vertrags `bp-dashboard/v1`.
 *
 * Nach der Entscheidung E1 im Plan „Control Plane ablösen“ ist der Workspace
 * das Kundenkonto. Ansprechpartner ist der Eigentümer. Geliefert werden nur
 * Identitäts- und Betriebsdaten, keine Fachinhalte wie Rechnungen oder Belege.
 */

export const KUNDEN_SEITE = 200;
export const WORKSPACES_MAX = 500;

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function ownerName(row) {
  return [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
}

/** Kunden für `GET /kunden`, nach Workspace-ID sortiert und seitenweise. */
export async function listeKunden({ cursor = null } = {}, db = pool) {
  const { rows } = await db.query(`
    SELECT w.id, w.name, w.created_at,
           owner.email AS owner_email, owner.first_name, owner.last_name,
           (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.workspace_id = w.id) AS last_seen_at
    FROM workspaces w
    LEFT JOIN LATERAL (
      SELECT u.email, u.first_name, u.last_name
      FROM workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = w.id AND m.role = 'owner'
      ORDER BY m.created_at, u.id
      LIMIT 1
    ) owner ON TRUE
    WHERE ($1::uuid IS NULL OR w.id > $1::uuid)
    ORDER BY w.id
    LIMIT $2
  `, [cursor, KUNDEN_SEITE + 1]);

  const seite = rows.slice(0, KUNDEN_SEITE);
  return {
    verfuegbar: true,
    kunden: seite.map(row => ({
      id: row.id,
      name: row.name || ownerName(row) || '',
      email: row.owner_email || '',
      erstellt: iso(row.created_at),
      zuletztAktiv: iso(row.last_seen_at),
    })),
    nextCursor: rows.length > KUNDEN_SEITE ? seite[seite.length - 1].id : null,
  };
}

/** Workspaces für `GET /workspaces` (Administration). */
export async function listeWorkspaces(db = pool) {
  const { rows } = await db.query(
    'SELECT id, name, suspended_at FROM workspaces ORDER BY created_at DESC, id LIMIT $1',
    [WORKSPACES_MAX],
  );
  return {
    workspaces: rows.map(row => ({ id: row.id, name: row.name, status: row.suspended_at ? 'suspended' : 'active' })),
  };
}

export function statusAnfrageHash({ workspaceId, status, reason }) {
  return createHash('sha256').update(JSON.stringify({ workspaceId, status, reason })).digest('hex');
}

/**
 * Sperrt oder entsperrt einen Workspace für `POST /workspaces/:id/status`.
 * Alles läuft in einer Datenbanktransaktion ohne Aufruf nach außen. Dieselbe
 * `vorgangId` mit gleichem Inhalt ist eine Wiederholung, mit anderem Inhalt 409.
 */
// Wer im Dashboard gehandelt hat, protokolliert das Dashboard selbst. Der Grund
// landet unverändert am Workspace, weil die Fachapp ihn dem Kunden zeigen kann.
export async function setzeWorkspaceStatus({ workspaceId, vorgangId, status, reason }, setzen = setWorkspaceSuspension) {
  const ergebnis = await setzen({
    workspaceId,
    suspended: status === 'suspended',
    reason,
    idempotencyKey: `bp-dashboard:${vorgangId}`,
    operationId: vorgangId,
    requestHash: statusAnfrageHash({ workspaceId, status, reason }),
    rejectConflictingReplay: true,
  });
  return {
    verfuegbar: true,
    vorgangId,
    workspace: { id: ergebnis.body.workspaceId, status: ergebnis.body.status },
  };
}

// ---------------------------------------------------------------- Tickets (Vertrag Abschnitt 1)

export {
  operatorListTickets as listeTickets,
  operatorGetTicket as leseTicket,
  operatorReply as antworteTicket,
  operatorUpdateStatus as setzeTicketStatus,
} from './supportTickets.js';

// ---------------------------------------------------------------- Beta-Anfragen (Vertrag Abschnitt 2)

export {
  listBetaRequests as listeBetaAnfragen,
  decideBetaRequest as entscheideBetaAnfrage,
  resendBetaInvitation as einladungErneut,
} from './betaRequests.js';
