/**
 * Versand der Belege aus dem Shop und regelmäßige Nacharbeit (SO-113).
 * Der Versand läuft nie in der Anfrage des Shops: Der Shop wartet nur wenige Sekunden.
 */
import { pool, query } from '../database.js';
import { MailGuardError, invoiceMailData, normaliseRecipients, takeWorkspaceMailQuota } from '../utils/mailGuard.js';
import logger from '../utils/logger.js';
import { getRequestContext, runWithRequestContext } from '../utils/requestContext.js';
import { sendShopDocumentEmail } from './emailService.js';
import { renderStoredInvoicePdf } from './invoicePdfService.js';
import { shopAccess } from './shopConnections.js';
import { getOrder, retryOpenOrders } from './shopOrders.js';

const LOCK = [113, 1];
export const SHOP_INTERVAL_MS = 15 * 60 * 1000;
const RETENTION = "INTERVAL '90 days'";

const QUEUES = {
  shop_orders: "SELECT o.id, o.invoice_id AS document_id, o.data->'customer'->>'email' AS email, o.data->>'orderNumber' AS order_number FROM shop_orders o",
  shop_refunds: "SELECT r.id, r.credit_note_id AS document_id, o.data->'customer'->>'email' AS email, o.data->>'orderNumber' AS order_number FROM shop_refunds r JOIN shop_orders o ON o.id = r.order_id",
};

async function deliver(table, id, { send, render }) {
  // Erst beanspruchen, dann senden: Zwei Läufe schicken denselben Beleg nicht doppelt.
  const claimed = await query(`UPDATE ${table} SET mail_state = 'sending', mail_at = NOW(), mail_error = NULL WHERE id = $1 AND mail_state = 'pending'`, [id]);
  if (!claimed.rowCount) return;
  const entry = (await query(`${QUEUES[table]} WHERE ${table === 'shop_orders' ? 'o' : 'r'}.id = $1`, [id])).rows[0];
  try {
    const [recipient] = normaliseRecipients(entry.email, { max: 1 });
    const document = await invoiceMailData(query, { id: entry.document_id });
    const pdf = await render(entry.document_id);
    takeWorkspaceMailQuota(getRequestContext().workspaceId, 1);
    await send(recipient, pdf.bytes, document, { creditNote: table === 'shop_refunds', orderNumber: entry.order_number });
    await query(`UPDATE ${table} SET mail_state = 'sent', mail_at = NOW() WHERE id = $1`, [id]);
  } catch (error) {
    if (error instanceof MailGuardError && error.status === 429) { await query(`UPDATE ${table} SET mail_state = 'pending' WHERE id = $1`, [id]); throw error; }
    logger.warn('Beleg aus dem Shop nicht versendet', { table, id, error: error.message });
    await query(`UPDATE ${table} SET mail_state = 'failed', mail_error = $2 WHERE id = $1`, [id, String(error.message || 'Unbekannter Fehler').slice(0, 300)]);
  }
}

export async function deliverPendingMails({ send = sendShopDocumentEmail, render = renderStoredInvoicePdf } = {}) {
  for (const table of Object.keys(QUEUES)) {
    // Nach einem Abbruch mitten im Versand ist offen, ob die Mail ankam. Das entscheidet ein Mensch.
    await query(`UPDATE ${table} SET mail_state = 'failed', mail_error = 'Der Versand wurde unterbrochen. Bitte im E-Mail-Verlauf prüfen, ob die Mail raus ist.' WHERE mail_state = 'sending' AND mail_at < NOW() - INTERVAL '15 minutes'`);
    const { rows } = await query(`SELECT id FROM ${table} WHERE mail_state = 'pending' ORDER BY created_at LIMIT 60`);
    for (const { id } of rows) {
      try { await deliver(table, id, { send, render }); } catch { return; }
    }
  }
}

/** Direkt nach einer Meldung, ohne den Shop warten zu lassen. */
export function kickMails(workspaceId) {
  setImmediate(() => runWithRequestContext({ workspaceId, userId: null }, () => deliverPendingMails())
    .catch(error => logger.warn('Versand aus dem Shop fehlgeschlagen', { workspaceId, error: error.message })));
}

/** Aus der Oberfläche: Rechnung oder zuletzt gescheiterte Mail (erneut) senden. */
export async function sendAgain(orderId, { refundId = null } = {}) {
  const order = await getOrder(orderId);
  if (!order.customer?.email) throw new MailGuardError('Zu dieser Bestellung ist keine E-Mail-Adresse bekannt.', 409);
  const result = refundId
    ? await query("UPDATE shop_refunds SET mail_state = 'pending', mail_error = NULL WHERE id = $1 AND order_id = $2 AND credit_note_id IS NOT NULL AND mail_state NOT IN ('pending','sending')", [refundId, orderId])
    : await query("UPDATE shop_orders SET mail_state = 'pending', mail_error = NULL WHERE id = $1 AND invoice_id IS NOT NULL AND mail_state NOT IN ('pending','sending')", [orderId]);
  if (!result.rowCount) throw new MailGuardError('Hier gibt es gerade nichts zu versenden.', 409);
  await deliverPendingMails();
  return getOrder(orderId);
}

/** Alle 15 Minuten: Liegengebliebenes nachholen, alte Kundendaten entfernen. */
export async function runShopMaintenance() {
  const client = await pool.connect();
  try {
    if (!(await client.query('SELECT pg_try_advisory_lock($1::integer, $2::integer) AS locked', LOCK)).rows[0]?.locked) return;
    const { rows } = await query('SELECT id FROM workspaces WHERE suspended_at IS NULL');
    for (const { id } of rows) {
      await runWithRequestContext({ workspaceId: id, userId: null }, async () => {
        if (!(await query('SELECT 1 FROM shop_orders LIMIT 1')).rows.length) return;
        // Anschrift und Kontakt stehen auf der Rechnung. In der Bestellung braucht sie nach 90 Tagen niemand mehr.
        await query(`UPDATE shop_orders SET data = jsonb_set(data, '{customer}', jsonb_build_object('name', '', 'country', data->'customer'->'country')) WHERE state <> 'open' AND updated_at < NOW() - ${RETENTION} AND COALESCE(data->'customer'->>'name', '') <> ''`);
        if (!(await shopAccess(id)).allowed) return;
        await retryOpenOrders();
        await deliverPendingMails();
      }).catch(error => logger.warn('Nacharbeit der Shop-Anbindung fehlgeschlagen', { workspaceId: id, error: error.message }));
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1::integer, $2::integer)', LOCK).catch(() => undefined);
    client.release();
  }
}
