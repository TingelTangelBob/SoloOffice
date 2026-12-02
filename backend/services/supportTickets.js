import { pool } from '../database.js';
import logger from '../utils/logger.js';
import { publicAppBaseUrl } from '../utils/publicAppUrl.js';
import { accountMails, ticketReference } from './emailTemplates.js';
import { sendAccountEmail } from './emailService.js';

/**
 * Support-Tickets der Fachapp (Plan „Control Plane ablösen“, Phase 2).
 *
 * Übertragen aus `control-plane/src/support.js`. Nach E1 ist der Workspace
 * das Kundenkonto. Kunden arbeiten aus ihrer Sitzung (Workspace-RLS), der
 * Betreiber über den privaten BP-Dashboard-Listener (`withOperatorScope`).
 *
 * Statusmodell:
 * - open      wartet auf den Betreiber (neu oder Kunde hat geantwortet)
 * - pending   Betreiber hat geantwortet, wartet auf den Kunden
 * - resolved  als gelöst markiert; eine Kundenantwort öffnet erneut
 * - closed    endgültig geschlossen
 *
 * Mails laufen immer nach dem Commit über den Mailserver der Instanz, nie
 * innerhalb einer offenen Transaktion. Ein Mailfehler ändert nichts am Ticket.
 */

export const TICKET_STATUSES = ['open', 'pending', 'resolved', 'closed'];
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const TICKET_CATEGORIES = ['question', 'bug', 'billing', 'feature', 'other'];
export const OPERATOR_STATUSES = ['open', 'pending', 'resolved'];
export const MAX_SUBJECT_LENGTH = 200;
export const MAX_BODY_LENGTH = 10_000;
export const MAX_TICKETS_PER_DAY = 20;
export const OPERATOR_PAGE_SIZE = 200;
export const OPERATOR_SCOPE = 'bp-dashboard';

export class SupportError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function text(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ------------------------------------------------------------------ Prüfung

export function validateTicketInput(input = {}) {
  const subject = text(input.subject, MAX_SUBJECT_LENGTH + 1);
  const body = text(input.body, MAX_BODY_LENGTH + 1);
  if (!subject) return { error: 'Bitte einen Betreff angeben.', code: 'TICKET_SUBJECT_REQUIRED' };
  if (subject.length > MAX_SUBJECT_LENGTH) return { error: `Der Betreff darf höchstens ${MAX_SUBJECT_LENGTH} Zeichen haben.`, code: 'TICKET_SUBJECT_TOO_LONG' };
  if (!body) return { error: 'Bitte eine Nachricht eingeben.', code: 'TICKET_BODY_REQUIRED' };
  if (body.length > MAX_BODY_LENGTH) return { error: `Die Nachricht darf höchstens ${MAX_BODY_LENGTH} Zeichen haben.`, code: 'TICKET_BODY_TOO_LONG' };
  return {
    value: {
      subject,
      body,
      category: TICKET_CATEGORIES.includes(input.category) ? input.category : 'question',
      priority: TICKET_PRIORITIES.includes(input.priority) ? input.priority : 'normal',
    },
  };
}

export function validateMessageInput(input = {}) {
  const body = text(input.body, MAX_BODY_LENGTH + 1);
  if (!body) return { error: 'Bitte eine Nachricht eingeben.', code: 'TICKET_BODY_REQUIRED' };
  if (body.length > MAX_BODY_LENGTH) return { error: `Die Nachricht darf höchstens ${MAX_BODY_LENGTH} Zeichen haben.`, code: 'TICKET_BODY_TOO_LONG' };
  return { value: { body } };
}

// ------------------------------------------------------------------ Ansichten

/** Ansicht für die Oberfläche der Fachapp (gleiches Format wie früher aus dem Control Plane). */
export function ticketView(row) {
  return {
    id: row.id,
    ticketNumber: Number(row.ticket_number),
    reference: ticketReference(row),
    subject: row.subject,
    status: row.status,
    priority: row.priority,
    category: row.category,
    source: row.source,
    workspaceId: row.workspace_id || null,
    workspaceName: row.workspace_name || null,
    requesterEmail: row.requester_email || null,
    requesterName: row.requester_name || null,
    messageCount: row.message_count != null ? Number(row.message_count) : undefined,
    lastMessagePreview: row.last_message_preview || null,
    lastCustomerMessageAt: iso(row.last_customer_message_at),
    lastAdminMessageAt: iso(row.last_admin_message_at),
    resolvedAt: iso(row.resolved_at),
    closedAt: iso(row.closed_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function messageView(row) {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    authorType: row.author_type,
    authorName: row.author_name || null,
    authorEmail: row.author_type === 'customer' ? row.author_email || null : null,
    body: row.body,
    createdAt: iso(row.created_at),
  };
}

/**
 * Ticket im Format des Vertrags `bp-dashboard/v1` (zod-Schema `soTicket` des
 * Dashboards). `accountId` ist nach E1 die Workspace-ID wie bei `/kunden`,
 * `funktion` die Seite der Fachapp, von der die Anfrage kam.
 */
export function dashboardTicketView(row) {
  const page = typeof row.context?.page === 'string' ? row.context.page.slice(0, 64) : null;
  return {
    id: row.id,
    ticketNumber: Number(row.ticket_number),
    reference: ticketReference(row),
    accountId: row.workspace_id,
    subject: row.subject,
    status: row.status,
    priority: row.priority,
    category: row.category,
    source: row.source,
    requesterEmail: row.requester_email ? row.requester_email.slice(0, 254) : null,
    requesterName: row.requester_name || null,
    funktion: page || null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function dashboardMessageView(row) {
  return { id: row.id, authorType: row.author_type, authorName: row.author_name || null, body: row.body, createdAt: iso(row.created_at) };
}

// ------------------------------------------------------------------ Transaktionen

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

/**
 * Betreiberzugriff über alle Workspaces. Der Schalter gilt nur für diese
 * Transaktion (`set_config(..., true)`) und verfällt mit COMMIT/ROLLBACK.
 */
export function withOperatorScope(callback, db = pool) {
  return inTransaction(db, async client => {
    await client.query("SELECT set_config('app.operator_scope', $1, true)", [OPERATOR_SCOPE]);
    return callback(client);
  });
}

const LIST_SELECT = `
  SELECT t.*,
    (SELECT COUNT(*)::int FROM support_messages m WHERE m.ticket_id = t.id AND m.internal = FALSE) AS message_count,
    (SELECT LEFT(m.body, 160) FROM support_messages m WHERE m.ticket_id = t.id AND m.internal = FALSE ORDER BY m.created_at DESC LIMIT 1) AS last_message_preview
  FROM support_tickets t
`;

function customerScope({ workspaceId, userId, ownOnly }, params, alias = 't') {
  params.push(workspaceId);
  let where = `${alias}.workspace_id = $${params.length}`;
  if (ownOnly) {
    params.push(userId);
    where += ` AND ${alias}.requester_user_id = $${params.length}`;
  }
  return where;
}

// ------------------------------------------------------------------ Kunde

/** Eigentümer und Administratoren sehen alle Tickets des Workspaces, andere Mitglieder nur ihre eigenen. */
export function ownOnlyForRole(role) {
  return !['owner', 'admin'].includes(String(role || ''));
}

export async function listTicketsForCustomer(scope, db = pool) {
  const params = [];
  const where = customerScope(scope, params);
  const result = await db.query(`${LIST_SELECT} WHERE ${where} ORDER BY t.updated_at DESC LIMIT 200`, params);
  return result.rows.map(ticketView);
}

export async function getTicketForCustomer(scope, ticketId, db = pool) {
  const params = [];
  const where = customerScope(scope, params);
  params.push(ticketId);
  const result = await db.query(`${LIST_SELECT} WHERE ${where} AND t.id = $${params.length}`, params);
  const ticket = result.rows[0];
  if (!ticket) return null;
  const messages = await db.query('SELECT * FROM support_messages WHERE ticket_id = $1 AND internal = FALSE ORDER BY created_at ASC, id', [ticket.id]);
  return { ticket: ticketView(ticket), messages: messages.rows.map(messageView) };
}

/**
 * Neue Anfrage samt erster Nachricht. Danach (nach dem Commit) die
 * Eingangsbestätigung an den Kunden.
 */
export async function createTicket({ workspaceId, workspaceName, userId, requesterEmail, requesterName, appVersion, context, input }, { db = pool, sendMail = sendTicketReceivedMail } = {}) {
  const checked = validateTicketInput(input);
  if (checked.error) throw new SupportError(400, checked.code, checked.error);
  const { subject, body, category, priority } = checked.value;
  const safeContext = context && typeof context === 'object' && !Array.isArray(context) ? context : {};

  const created = await inTransaction(db, async client => {
    const today = await client.query(
      "SELECT COUNT(*)::int AS count FROM support_tickets WHERE workspace_id = $1 AND created_at > NOW() - INTERVAL '1 day'",
      [workspaceId],
    );
    if (Number(today.rows[0]?.count || 0) >= MAX_TICKETS_PER_DAY) {
      throw new SupportError(429, 'TICKET_RATE_LIMIT', 'Für diesen Arbeitsbereich wurden heute bereits sehr viele Anfragen gestellt. Bitte morgen erneut versuchen.');
    }
    const ticket = (await client.query(`
      INSERT INTO support_tickets (workspace_id, requester_user_id, subject, status, priority, category, source,
        workspace_name, requester_email, requester_name, app_version, context, last_customer_message_at)
      VALUES ($1, $2, $3, 'open', $4, $5, 'fachapp', $6, $7, $8, $9, $10::jsonb, NOW())
      RETURNING *
    `, [
      workspaceId, userId || null, subject, priority, category,
      text(workspaceName, 255) || null, text(requesterEmail, 255).toLowerCase() || null,
      text(requesterName, 200) || null, text(appVersion, 40) || null, JSON.stringify(safeContext),
    ])).rows[0];
    const message = (await client.query(`
      INSERT INTO support_messages (ticket_id, workspace_id, author_type, author_user_id, author_name, author_email, body)
      VALUES ($1, $2, 'customer', $3, $4, $5, $6) RETURNING *
    `, [ticket.id, workspaceId, userId || null, text(requesterName, 200) || null, text(requesterEmail, 255).toLowerCase() || null, body])).rows[0];
    return { ticket, message };
  });

  const mail = await sendMail({ ticket: created.ticket, firstMessage: created.message.body });
  const detail = await getTicketForCustomer({ workspaceId, userId, ownOnly: false }, created.ticket.id, db);
  return { ...detail, mail };
}

/** Kundenantwort: öffnet ein gelöstes oder wartendes Ticket wieder. */
export async function addCustomerMessage({ workspaceId, userId, ownOnly, ticketId, authorName, authorEmail, body }, db = pool) {
  const checked = validateMessageInput({ body });
  if (checked.error) throw new SupportError(400, checked.code, checked.error);
  await inTransaction(db, async client => {
    const params = [];
    const where = customerScope({ workspaceId, userId, ownOnly }, params, 'support_tickets');
    params.push(ticketId);
    const found = await client.query(`SELECT * FROM support_tickets WHERE ${where} AND id = $${params.length} FOR UPDATE`, params);
    const ticket = found.rows[0];
    if (!ticket) throw new SupportError(404, 'TICKET_NOT_FOUND', 'Ticket nicht gefunden.');
    if (ticket.status === 'closed') throw new SupportError(409, 'TICKET_CLOSED', 'Dieses Ticket ist geschlossen. Bitte eine neue Anfrage stellen.');
    await client.query(`
      INSERT INTO support_messages (ticket_id, workspace_id, author_type, author_user_id, author_name, author_email, body)
      VALUES ($1, $2, 'customer', $3, $4, $5, $6)
    `, [ticket.id, workspaceId, userId || null, text(authorName, 200) || null, text(authorEmail, 255).toLowerCase() || null, checked.value.body]);
    await client.query(`
      UPDATE support_tickets
      SET status = 'open', resolved_at = NULL, last_customer_message_at = NOW(), updated_at = NOW()
      WHERE id = $1
    `, [ticket.id]);
  });
  return getTicketForCustomer({ workspaceId, userId, ownOnly }, ticketId, db);
}

// ------------------------------------------------------------------ Mails

export function customerTicketUrl(ticket, env = process.env) {
  const base = publicAppBaseUrl(env);
  return base ? `${base}/#support/${ticket.id}` : null;
}

async function deliver(kind, ticket, mail, send) {
  if (!ticket.requester_email) return { sent: false, skipped: true };
  try {
    await send({ to: ticket.requester_email, ...mail });
    return { sent: true, skipped: false };
  } catch (error) {
    logger.warn('Ticket-Mail konnte nicht versendet werden', { kind, ticketId: ticket.id, error: error.message });
    return { sent: false, skipped: false, error: 'send_failed' };
  }
}

export function sendTicketReceivedMail({ ticket, firstMessage }, { send = sendAccountEmail, env = process.env } = {}) {
  const mail = accountMails.ticketReceived({ email: ticket.requester_email, ticket, ticketUrl: customerTicketUrl(ticket, env), firstMessage });
  return deliver('received', ticket, mail, send);
}

export function sendTicketReplyMail({ ticket, reply, authorName }, { send = sendAccountEmail, env = process.env } = {}) {
  const mail = accountMails.ticketReply({ email: ticket.requester_email, ticket, ticketUrl: customerTicketUrl(ticket, env), reply, authorName });
  return deliver('reply', ticket, mail, send);
}

export function sendTicketResolvedMail({ ticket }, { send = sendAccountEmail, env = process.env } = {}) {
  const mail = accountMails.ticketResolved({ email: ticket.requester_email, ticket, ticketUrl: customerTicketUrl(ticket, env) });
  return deliver('resolved', ticket, mail, send);
}

// ------------------------------------------------------------------ Betreiber

export async function operatorListTickets({ offset = 0 } = {}, db = pool) {
  return withOperatorScope(async client => {
    const [rows, total] = await Promise.all([
      client.query('SELECT * FROM support_tickets ORDER BY updated_at DESC, id LIMIT $1 OFFSET $2', [OPERATOR_PAGE_SIZE, offset]),
      client.query('SELECT COUNT(*)::int AS total FROM support_tickets'),
    ]);
    return {
      verfuegbar: true,
      tickets: rows.rows.map(dashboardTicketView),
      total: Number(total.rows[0]?.total || 0),
      limit: OPERATOR_PAGE_SIZE,
      offset,
    };
  }, db);
}

async function operatorDetail(client, ticketId) {
  const ticket = (await client.query('SELECT * FROM support_tickets WHERE id = $1', [ticketId])).rows[0];
  if (!ticket) return null;
  const messages = await client.query('SELECT * FROM support_messages WHERE ticket_id = $1 AND internal = FALSE ORDER BY created_at ASC, id', [ticketId]);
  return { verfuegbar: true, ticket: dashboardTicketView(ticket), nachrichten: messages.rows.map(dashboardMessageView) };
}

export async function operatorGetTicket(ticketId, db = pool) {
  return withOperatorScope(client => operatorDetail(client, ticketId), db);
}

/**
 * Betreiberantwort. Kundenmail nur bei `benachrichtigen: true`; das Dashboard
 * verschickt Antworten in der Regel selbst und schickt `false`.
 */
export async function operatorReply({ ticketId, body, benachrichtigen = false, authorName = 'SoloOffice-Support' }, { db = pool, sendMail = sendTicketReplyMail } = {}) {
  const checked = validateMessageInput({ body });
  if (checked.error) throw new SupportError(400, checked.code, checked.error);
  const result = await withOperatorScope(async client => {
    const ticket = (await client.query('SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [ticketId])).rows[0];
    if (!ticket) throw new SupportError(404, 'TICKET_NOT_FOUND', 'Ticket nicht gefunden.');
    const message = (await client.query(`
      INSERT INTO support_messages (ticket_id, workspace_id, author_type, author_name, body)
      VALUES ($1, $2, 'admin', $3, $4) RETURNING *
    `, [ticket.id, ticket.workspace_id, authorName, checked.value.body])).rows[0];
    // Eine Antwort setzt „wartet auf Kunde“, außer das Ticket ist schon gelöst oder geschlossen.
    const nextStatus = ['resolved', 'closed'].includes(ticket.status) ? ticket.status : 'pending';
    const updated = (await client.query(`
      UPDATE support_tickets SET status = $1, last_admin_message_at = NOW(), updated_at = NOW()
      WHERE id = $2 RETURNING *
    `, [nextStatus, ticket.id])).rows[0];
    return { ticket: updated, message };
  }, db);

  let mail = null;
  if (benachrichtigen === true) {
    mail = await sendMail({ ticket: result.ticket, reply: result.message.body, authorName });
    await withOperatorScope(client => client.query(
      'UPDATE support_messages SET email_sent_at = $1, email_error = $2 WHERE id = $3',
      [mail.sent ? new Date() : null, mail.sent ? null : mail.error || null, result.message.id],
    ), db).catch(() => undefined);
  }
  const detail = await operatorGetTicket(ticketId, db);
  return { ...detail, nachrichtId: result.message.id, mail: mail && { sent: mail.sent, skipped: mail.skipped } };
}

/** Status ändern. Mail „gelöst“ nur bei `benachrichtigen: true` und echtem Wechsel nach `resolved`. */
export async function operatorUpdateStatus({ ticketId, status, benachrichtigen = false }, { db = pool, sendMail = sendTicketResolvedMail } = {}) {
  if (!TICKET_STATUSES.includes(status)) throw new SupportError(400, 'INVALID_STATUS', 'Ungültiger Ticketstatus.');
  const result = await withOperatorScope(async client => {
    const ticket = (await client.query('SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [ticketId])).rows[0];
    if (!ticket) throw new SupportError(404, 'TICKET_NOT_FOUND', 'Ticket nicht gefunden.');
    if (ticket.status === status) return { ticket, becameResolved: false };
    const updated = (await client.query(`
      UPDATE support_tickets SET status = $1::varchar,
        resolved_at = CASE WHEN $1::varchar = 'resolved' THEN COALESCE(resolved_at, NOW()) WHEN $1::varchar IN ('open','pending') THEN NULL ELSE resolved_at END,
        closed_at = CASE WHEN $1::varchar = 'closed' THEN COALESCE(closed_at, NOW()) ELSE NULL END,
        updated_at = NOW()
      WHERE id = $2 RETURNING *
    `, [status, ticketId])).rows[0];
    return { ticket: updated, becameResolved: status === 'resolved' };
  }, db);

  let mail = null;
  if (result.becameResolved && benachrichtigen === true) {
    const sent = await sendMail({ ticket: result.ticket });
    mail = { sent: sent.sent, skipped: sent.skipped };
  }
  const detail = await operatorGetTicket(ticketId, db);
  return { ...detail, mail };
}
