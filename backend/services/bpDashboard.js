import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import logger from '../utils/logger.js';
import { operatorService } from './bpOperator.js';
import { setWorkspaceSuspension } from './controlPlaneWorkspaces.js';
import { ensureWorkspaceForRegistration } from './localSignup.js';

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
export async function listeKunden({ cursor = null } = {}, db = pool, operator = db === pool ? operatorService : null) {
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
  const angaben = operator ? await operator.kurzangaben(seite.map(row => row.id)) : new Map();
  return {
    verfuegbar: true,
    kunden: seite.map(row => ({
      ...angaben.get(row.id),
      // „Gekauft“ heißt hier: ein laufendes Abo oder eine bezahlte Zusatzfunktion.
      ...(angaben.has(row.id) ? { gekauft: Boolean(angaben.get(row.id).tarif || angaben.get(row.id).bezahlt.length) } : {}),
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

// ---------------------------------------------------------------- Konditionen und Erweiterungen (Vertrag Abschnitt 5, SO-123)

export const leseKunde = workspaceId => operatorService.kunde(workspaceId);
export const listeErweiterungen = () => operatorService.erweiterungen();
export const setzeFreischaltung = eingabe => operatorService.freischaltung(eingabe);
export const setzeKonditionen = eingabe => operatorService.konditionen(eingabe);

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

// ---------------------------------------------------------------- Kennzahlen (Vertrag Abschnitt 3)

export { leseKennzahlen } from './bpKennzahlen.js';

// ---------------------------------------------------------------- Löschliste nach Vertragsende (SO-116)

export { listeLoeschungen, loescheWorkspace } from './contractDeletion.js';

// ---------------------------------------------------------------- Workspace anlegen (Vertrag Abschnitt 4)

export class AnlageFehler extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function anlageHash({ accountId, reason, akteur }) {
  return createHash('sha256').update(JSON.stringify({ operation: 'workspace-anlegen', accountId, reason, akteur })).digest('hex');
}

/** Vorgangs-ID merken; gleiche ID mit anderem Inhalt ist ein Konflikt. */
async function pruefeVorgang(db, vorgangId, hash) {
  await db.query(`
    INSERT INTO bp_dashboard_operations (vorgang_id, operation, request_hash) VALUES ($1, 'workspace-anlegen', $2)
    ON CONFLICT (vorgang_id) DO NOTHING
  `, [vorgangId, hash]);
  const gespeichert = (await db.query('SELECT operation, request_hash FROM bp_dashboard_operations WHERE vorgang_id = $1', [vorgangId])).rows[0];
  if (!gespeichert || gespeichert.operation !== 'workspace-anlegen' || gespeichert.request_hash !== hash) {
    throw new AnlageFehler(409, 'Die Vorgangs-ID wurde für andere Daten verwendet.');
  }
}

/**
 * Workspace für ein Kundenkonto anlegen (Vorlage
 * `control-plane/src/bpWorkspaceAdmin.js`, `POST /anlegen`).
 *
 * `accountId` ist nach E1 entweder schon eine Workspace-ID (aus `/kunden`,
 * Ergebnis `exists`) oder die ID einer bestätigten Registrierung, deren
 * Workspace noch fehlt (etwa nach einem Fehler bei der Anlage). Die Anlage ist
 * je Registrierung idempotent (`fachapp-signup:<id>`); eine optionale
 * `vorgangId` sichert zusätzlich gegen Verwechslung.
 *
 * @returns {Promise<{ status: 'created'|'exists'|'in_progress'|'skipped'|'failed', grund: string|null, workspaceId: string|null }>}
 */
export async function legeWorkspaceAn({ accountId, reason, akteur, vorgangId = null }, { db = pool, ensure = ensureWorkspaceForRegistration } = {}) {
  if (vorgangId) await pruefeVorgang(db, vorgangId, anlageHash({ accountId, reason, akteur }));
  logger.info('BP-Dashboard: Workspace-Anlage angefragt', { accountId, akteur, reason });

  const workspace = (await db.query('SELECT id FROM workspaces WHERE id = $1', [accountId])).rows[0];
  if (workspace) return { status: 'exists', grund: null, workspaceId: workspace.id };

  const registrierung = (await db.query('SELECT id, verified_at, workspace_id FROM signup_registrations WHERE id = $1', [accountId])).rows[0];
  // Wie die Control Plane: unbekanntes oder unbestätigtes Konto ist kein Fehler, sondern „übersprungen“.
  if (!registrierung || !registrierung.verified_at) return { status: 'skipped', grund: 'account_not_ready', workspaceId: null };
  if (registrierung.workspace_id) return { status: 'exists', grund: null, workspaceId: registrierung.workspace_id };

  const ergebnis = await ensure(registrierung.id, { db, minRetrySeconds: 30 });
  const stand = (await db.query('SELECT workspace_id, provisioning_error FROM signup_registrations WHERE id = $1', [registrierung.id])).rows[0] || {};
  if (ergebnis === 'created') return { status: 'created', grund: null, workspaceId: stand.workspace_id ?? null };
  if (ergebnis === 'failed') return { status: 'failed', grund: stand.provisioning_error || 'PROVISIONING_FAILED', workspaceId: null };
  return { status: 'in_progress', grund: null, workspaceId: null };
}
