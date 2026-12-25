import { createHash, randomUUID } from 'node:crypto';
import { query } from '../database.js';
import {
  SHOP_ID, documentItems, invoiceDue, mergeOrder, orderFingerprint, orderProblem, refundItems, validateShopOrder, validateShopRefund,
} from '../shared/shop/index.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import logger from '../utils/logger.js';
import { inTransaction } from '../utils/transaction.js';
import { companyToday } from './courses.js';
import { nextCustomerNumber } from './customerNumbers.js';
import { insertInvoicePayment } from './invoicePayments.js';
import { createInvoice } from './invoiceService.js';
import { getTaxProfile } from './taxProfiles.js';

const fail = (message, statusCode = 400, code) => { throw Object.assign(invoiceError(message, statusCode), code ? { code } : {}); };
const checked = ({ data, error }) => error ? fail(error, 422, 'PAYLOAD_INVALID') : data;
const hashOf = order => createHash('sha256').update(orderFingerprint(order)).digest('hex');
const euro = cents => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const dateLabel = day => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

const REFUNDS = `COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'externalId', r.external_id, 'state', r.state, 'totalCents', (r.data->>'totalCents')::int,
    'refundedOn', r.data->>'refundedOn', 'reason', r.data->>'reason', 'problem', CASE WHEN r.problem_code IS NULL THEN NULL ELSE jsonb_build_object('code', r.problem_code, 'message', r.problem_message) END,
    'creditNoteId', r.credit_note_id, 'creditNoteNumber', n.invoice_number, 'mailState', r.mail_state, 'mailError', r.mail_error) ORDER BY r.created_at)
  FROM shop_refunds r LEFT JOIN invoices n ON n.id = r.credit_note_id WHERE r.order_id = o.id), '[]'::jsonb)`;
const SELECT = `SELECT o.id, o.connection_id AS "connectionId", c.name AS "connectionName", c.system, CASE WHEN c.status = 'active' THEN c.invoice_trigger ELSE 'manual' END AS trigger, c.send_mail AS "sendMail",
  o.external_id AS "externalId", o.order_number AS "orderNumber", o.state, o.total_cents AS "totalCents", o.ordered_on::text AS "orderedOn", o.data,
  o.problem_code, o.problem_message, o.customer_id AS "customerId", o.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.status AS "invoiceStatus",
  i.issue_date::text AS "invoicedOn", o.mail_state AS "mailState", o.mail_error AS "mailError", o.created_at AS "createdAt", ${REFUNDS} AS refunds
  FROM shop_orders o JOIN shop_connections c ON c.id = o.connection_id LEFT JOIN invoices i ON i.id = o.invoice_id`;
const CONFIRMABLE = new Set(['foreign_country', 'failed']);

function view({ problem_code: code, problem_message: message, data, ...row }) {
  const { acknowledged: _acknowledged, pendingChange: _pendingChange, ...order } = data;
  return { ...row, ...order, id: row.id, externalId: row.externalId, totalCents: row.totalCents, problem: code ? { code, message, confirmable: CONFIRMABLE.has(code) } : null };
}

const ATTENTION = `(o.problem_code IS NOT NULL OR o.mail_state = 'failed' OR EXISTS (SELECT 1 FROM shop_refunds r WHERE r.order_id = o.id AND (r.problem_code IS NOT NULL OR r.mail_state = 'failed'))
  OR (o.state = 'open' AND (c.invoice_trigger = 'manual' OR c.status <> 'active')))`;
const VIEWS = { attention: ATTENTION, waiting: `(o.state = 'open' AND NOT ${ATTENTION})`, done: "o.state <> 'open'", all: 'TRUE' };
const PAGE = 50;

export async function listOrders({ view: name = 'all', search = '', page = '1', connectionId = null } = {}) {
  const filter = VIEWS[name] || VIEWS.all;
  const offset = (Math.max(1, Math.min(10_000, Number.parseInt(page, 10) || 1)) - 1) * PAGE;
  const term = String(search || '').trim().slice(0, 100).toLowerCase();
  const where = `WHERE ${filter} AND ($1 = '' OR strpos(lower(o.order_number || ' ' || COALESCE(o.data->'customer'->>'name', '') || ' ' || COALESCE(o.data->'customer'->>'company', '') || ' ' || COALESCE(i.invoice_number, '')), $1) > 0) AND ($2::uuid IS NULL OR o.connection_id = $2)`;
  const [list, counts] = await Promise.all([
    query(`${SELECT} ${where} ORDER BY COALESCE(o.ordered_on, o.created_at::date) DESC, o.created_at DESC LIMIT ${PAGE + 1} OFFSET ${offset}`, [term, connectionId]),
    query(`SELECT COUNT(*) FILTER (WHERE ${VIEWS.attention})::int AS attention, COUNT(*) FILTER (WHERE ${VIEWS.waiting})::int AS waiting, COUNT(*) FILTER (WHERE ${VIEWS.done})::int AS done, COUNT(*)::int AS "all"
      FROM shop_orders o JOIN shop_connections c ON c.id = o.connection_id`),
  ]);
  return { orders: list.rows.slice(0, PAGE).map(view), more: list.rows.length > PAGE, counts: counts.rows[0] };
}

export async function getOrder(id) {
  const row = SHOP_ID.test(String(id)) ? (await query(`${SELECT} WHERE o.id = $1`, [id])).rows[0] : null;
  return row ? view(row) : fail('Die Bestellung wurde nicht gefunden.', 404, 'ORDER_NOT_FOUND');
}
export async function findOrder(connectionId, externalId) {
  const row = (await query(`${SELECT} WHERE o.connection_id = $1 AND o.external_id = $2`, [connectionId, String(externalId)])).rows[0];
  return row ? view(row) : null;
}

const setProblem = (id, problem, table = 'shop_orders') => query(`UPDATE ${table} SET problem_code = $2, problem_message = $3 WHERE id = $1`, [id, problem?.code || null, problem?.message || null]);

/**
 * Nimmt eine Bestellung an. Dieselbe Meldung darf beliebig oft kommen. `strict` ist die
 * offene Schnittstelle: Dort bekommt der Aufrufer einen Fehler, wenn sich eine schon
 * berechnete Bestellung ändert. Webhooks können damit nichts anfangen, dort erscheint
 * die Abweichung in der Oberfläche.
 */
export async function receiveOrder(connection, input, { strict = false } = {}) {
  const { data: incoming, error } = validateShopOrder(input);
  if (error) {
    if (strict || !input?.externalId) fail(error, 422, 'PAYLOAD_INVALID');
    return keepUnreadable(connection, input, error);
  }
  const orderId = await inTransaction(async client => {
    const inserted = await client.query(`INSERT INTO shop_orders (connection_id, external_id, order_number, ordered_on, total_cents, customer_external_id, data)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (connection_id, external_id) DO NOTHING RETURNING id`,
    [connection.id, incoming.externalId, incoming.orderNumber, incoming.orderedOn, incoming.totalCents, incoming.customer.externalId, JSON.stringify(incoming)]);
    if (inserted.rows.length) return inserted.rows[0].id;

    const row = (await client.query('SELECT id, state, problem_code, data FROM shop_orders WHERE connection_id = $1 AND external_id = $2 FOR UPDATE', [connection.id, incoming.externalId])).rows[0];
    const { acknowledged = {}, ...stored } = row.data;
    const merged = row.problem_code === 'unreadable' ? incoming : mergeOrder(stored, incoming);
    if (row.state === 'invoiced') {
      // Die Rechnung steht. Übernommen werden nur Bezahlung und Versand, Abweichungen fallen auf.
      const outdated = merged.updatedAt !== incoming.updatedAt;
      const changed = !outdated && hashOf(incoming) !== hashOf(stored) ? hashOf(incoming) : null;
      if (changed && strict) fail('Zu dieser Bestellung gibt es schon eine Rechnung. Inhalt und Betrag lassen sich nicht mehr ändern; bitte eine Erstattung melden.', 409, 'ORDER_ALREADY_INVOICED');
      const data = { ...stored, paidOn: merged.paidOn, shippedOn: merged.shippedOn, updatedAt: merged.updatedAt, cancelled: merged.cancelled, acknowledged, ...(changed ? { pendingChange: changed } : {}) };
      const problem = changed && acknowledged.changed !== changed
        ? { code: 'changed_after_invoice', message: `Die Bestellung wurde nach der Rechnung geändert (jetzt ${euro(incoming.totalCents)}). Bitte prüfen, ob eine Gutschrift und eine neue Rechnung nötig sind.` }
        : null;
      await client.query('UPDATE shop_orders SET data = $2, updated_at = NOW(), problem_code = COALESCE($3, problem_code), problem_message = CASE WHEN $3::text IS NULL THEN problem_message ELSE $4 END WHERE id = $1',
        [row.id, JSON.stringify(data), problem?.code || null, problem?.message || null]);
      return row.id;
    }
    // Eine im Shop reaktivierte Bestellung geht wieder auf. Bewusst Erledigtes bleibt erledigt.
    const state = row.state === 'cancelled' && !merged.cancelled ? 'open' : row.state;
    await client.query(`UPDATE shop_orders SET data = $2, order_number = $3, ordered_on = $4, total_cents = $5, customer_external_id = $6, state = $7, updated_at = NOW(),
      problem_code = CASE WHEN problem_code = 'unreadable' THEN NULL ELSE problem_code END WHERE id = $1`,
    [row.id, JSON.stringify(merged), merged.orderNumber, merged.orderedOn, merged.totalCents, merged.customer.externalId, state]);
    return row.id;
  });
  return processOrder(orderId);
}

/** Lieber sichtbar liegen lassen als verlieren: Der Rest der Meldung passt nicht ins Format. */
async function keepUnreadable(connection, input, message) {
  const externalId = String(input.externalId).slice(0, 120);
  const customer = { name: String(input.customer?.name || '').slice(0, 200) };
  const data = { externalId, orderNumber: String(input.orderNumber || externalId).slice(0, 60), customer, lines: [], currency: 'EUR', totalCents: Number.isSafeInteger(input.totalCents) ? input.totalCents : 0 };
  const { rows } = await query(`INSERT INTO shop_orders (connection_id, external_id, order_number, ordered_on, total_cents, data, problem_code, problem_message) VALUES ($1, $2, $3, $4, $5, $6, 'unreadable', $7)
    ON CONFLICT (connection_id, external_id) DO UPDATE SET problem_code = 'unreadable', problem_message = EXCLUDED.problem_message, updated_at = NOW() WHERE shop_orders.state = 'open' RETURNING id`,
  [connection.id, externalId, data.orderNumber, input.orderedOn || null, Math.max(0, Math.min(data.totalCents, 2_000_000_000)), JSON.stringify(data), `SoloOffice kann diese Bestellung nicht lesen (${message}). Bitte die Rechnung von Hand schreiben.`]);
  return rows.length ? getOrder(rows[0].id) : findOrder(connection.id, externalId);
}

export async function receiveRefund(connection, orderExternalId, input, { mayInvoice = true } = {}) {
  const refund = checked(validateShopRefund(input));
  const order = (await query('SELECT id FROM shop_orders WHERE connection_id = $1 AND external_id = $2', [connection.id, String(orderExternalId)])).rows[0];
  if (!order) fail('Zu dieser Erstattung fehlt die Bestellung.', 404, 'ORDER_NOT_FOUND');
  const inserted = await query('INSERT INTO shop_refunds (order_id, external_id, data) VALUES ($1, $2, $3) ON CONFLICT (order_id, external_id) DO NOTHING RETURNING id', [order.id, refund.externalId, JSON.stringify(refund)]);
  if (!inserted.rows.length) {
    const existing = (await query('SELECT data FROM shop_refunds WHERE order_id = $1 AND external_id = $2', [order.id, refund.externalId])).rows[0];
    if (existing && existing.data.totalCents !== refund.totalCents) fail('Diese Erstattung ist schon mit einem anderen Betrag gemeldet.', 409, 'REFUND_CHANGED');
  }
  return processOrder(order.id, { mayInvoice });
}

/** Kunde zur Bestellung. Zugeordnet wird nur über Verbindung und Kundennummer des Shops, nie über die E-Mail. */
async function customerFor(orderId) {
  return inTransaction(async client => {
    const run = client.query.bind(client);
    // Gleichzeitige Bestellungen desselben Kunden warten hier aufeinander.
    const number = await nextCustomerNumber(run, { lock: true });
    const order = (await run('SELECT connection_id, customer_id, customer_external_id, data FROM shop_orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    const { customer } = order.data;
    let customerId = order.customer_id;
    if (!customerId && order.customer_external_id) {
      customerId = (await run('SELECT customer_id FROM shop_orders WHERE connection_id = $1 AND customer_external_id = $2 AND customer_id IS NOT NULL ORDER BY created_at DESC LIMIT 1', [order.connection_id, order.customer_external_id])).rows[0]?.customer_id;
    }
    const country = new Intl.DisplayNames(['de'], { type: 'region' }).of(customer.country);
    const supplement = [customer.company && customer.name && customer.name !== customer.company ? customer.name : '', customer.addressSupplement].filter(Boolean).join(', ');
    const values = [customer.company || customer.name, customer.company ? 'organization' : 'person', customer.email || null, customer.address, supplement || null, customer.city, customer.postalCode, country, customer.taxId || null, customer.phone || null];
    if (customerId) {
      await run(`UPDATE customers SET name = $2, customer_type = $3, email = $4, address = $5, address_supplement = $6, city = $7, postal_code = $8, country = $9, tax_id = COALESCE($10, tax_id), phone = COALESCE($11, phone)
        WHERE id = $1 AND origin = 'shop'`, [customerId, ...values]);
    } else {
      customerId = (await run(`INSERT INTO customers (customer_number, name, customer_type, email, address, address_supplement, city, postal_code, country, tax_id, phone, origin)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'shop') RETURNING id`, [number, ...values])).rows[0].id;
    }
    await run('UPDATE shop_orders SET customer_id = $2 WHERE id = $1', [orderId, customerId]);
    return customerId;
  });
}

// Angehalten oder nach einer Wiederherstellung gesperrt: Es entsteht nichts von selbst.
const CONNECTION = "SELECT id, CASE WHEN status = 'active' THEN invoice_trigger ELSE 'manual' END AS invoice_trigger, payment_source, send_mail, number_series_id FROM shop_connections WHERE id = $1";

/** Zahlung an der Rechnung festhalten: ohne EÜR-Buchung, wenn sie später aus dem Import kommt. */
async function markPaid(client, invoice, { paidOn, paymentSource, orderNumber }) {
  if (paymentSource === 'shop') await insertInvoicePayment(client, { ...invoice, status: 'sent' }, { amountCents: Math.round(Number(invoice.total) * 100), entryDate: paidOn, notes: `Shop-Bestellung ${orderNumber}` });
  else await client.query("UPDATE invoices SET status = 'paid' WHERE id = $1", [invoice.id]);
}

/**
 * Bringt eine Bestellung so weit wie möglich: Rechnung, Zahlung, Gutschriften. Darf jederzeit
 * erneut laufen. Fehler bleiben als Hinweis an der Bestellung, der Shop bekommt davon nichts mit.
 */
export async function processOrder(orderId, { manual = false, confirmed = false, mayInvoice = true } = {}) {
  const row = (await query('SELECT id, connection_id, state, problem_code, invoice_id, data FROM shop_orders WHERE id = $1', [orderId])).rows[0];
  if (!row) fail('Die Bestellung wurde nicht gefunden.', 404);
  // Ohne Buchung entstehen keine neuen Rechnungen, Gutschriften zu vorhandenen schon.
  if (row.state === 'open' && row.problem_code !== 'unreadable') { if (mayInvoice) await invoiceOrder(row, { manual, confirmed }); }
  else if (row.state === 'invoiced') await followUp(row);
  await creditRefunds(orderId);
  return getOrder(orderId);
}

async function invoiceOrder(row, { manual, confirmed }) {
  const order = row.data;
  const refunded = Number((await query("SELECT COALESCE(SUM((data->>'totalCents')::int), 0) AS total FROM shop_refunds WHERE order_id = $1", [row.id])).rows[0].total);
  if (order.cancelled || (refunded > 0 && refunded >= order.totalCents)) {
    await query("UPDATE shop_orders SET state = 'cancelled', problem_code = NULL, problem_message = NULL WHERE id = $1 AND state = 'open'", [row.id]);
    return;
  }
  const connection = (await query(CONNECTION, [row.connection_id])).rows[0];
  const today = await companyToday();
  const company = (await query("SELECT is_small_business FROM company WHERE workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid LIMIT 1")).rows[0];
  const profile = await getTaxProfile(Number(today.slice(0, 4)), query);
  const problem = orderProblem(order, { isSmallBusiness: company?.is_small_business === true || profile?.vatStatus === 'small_business', taxExempt: profile?.vatStatus === 'education_exempt' });
  if (problem && !(confirmed && problem.confirmable)) { await setProblem(row.id, problem); return; }
  if (!manual && !invoiceDue(order, connection.invoice_trigger)) { await setProblem(row.id, null); return; }

  try {
    const customerId = await customerFor(row.id);
    const paid = Boolean(order.paidOn);
    await createInvoice({
      customerId, items: documentItems(order.lines), agreedTotal: order.totalCents / 100, status: 'sent', issueDate: today, ...(paid ? { dueDate: today, prepaidOn: order.paidOn } : {}),
      serviceDate: order.shippedOn || null, numberSeriesId: connection.number_series_id,
      notes: [`Bestellung ${order.orderNumber}${order.orderedOn ? ` vom ${dateLabel(order.orderedOn)}` : ''}`, order.shippedOn ? '' : 'Das Leistungsdatum entspricht dem Rechnungsdatum.'].filter(Boolean).join('\n'),
    }, async (client, invoice) => {
      if (Math.round(Number(invoice.total) * 100) !== order.totalCents) throw invoiceError(`Die Rechnung ergäbe ${euro(Math.round(Number(invoice.total) * 100))} statt ${euro(order.totalCents)}.`);
      // Die einzige Stelle, die Bestellung und Rechnung verbindet. Wer zu spät kommt, rollt seine Rechnung samt Nummer zurück.
      const linked = await client.query(`UPDATE shop_orders SET invoice_id = $2, state = 'invoiced', problem_code = NULL, problem_message = NULL, mail_state = $3, updated_at = NOW()
        WHERE id = $1 AND invoice_id IS NULL AND state = 'open'`, [row.id, invoice.id, connection.send_mail && order.customer.email ? 'pending' : 'none']);
      if (!linked.rowCount) throw Object.assign(invoiceError('Zu dieser Bestellung gibt es schon eine Rechnung.', 409), { code: 'ALREADY_INVOICED' });
      if (paid) await markPaid(client, invoice, { paidOn: order.paidOn, paymentSource: connection.payment_source, orderNumber: order.orderNumber });
    });
  } catch (error) {
    if (error.code === 'ALREADY_INVOICED') return;
    if (!error.statusCode) logger.error('Rechnung aus Shop-Bestellung fehlgeschlagen', { orderId: row.id, error: error.message });
    await setProblem(row.id, error.code === 'COMPANY_DATA_INCOMPLETE'
      ? { code: 'company_incomplete', message: error.message }
      : { code: 'failed', message: error.statusCode ? error.message : 'Die Rechnung ließ sich nicht anlegen. SoloOffice versucht es erneut.' });
  }
}

/** Nach der Rechnung: spätere Zahlung übernehmen und auf eine Stornierung hinweisen. */
async function followUp(row) {
  const order = row.data;
  if (order.paidOn && row.invoice_id) {
    const connection = (await query(CONNECTION, [row.connection_id])).rows[0];
    await inTransaction(async client => {
      const invoice = (await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [row.invoice_id])).rows[0];
      const booked = await client.query("SELECT 1 FROM euer_entries WHERE source_type = 'invoice_payment' AND source_id = $1 AND status = 'active' LIMIT 1", [row.invoice_id]);
      if (invoice && invoice.status !== 'paid' && !booked.rows.length) await markPaid(client, invoice, { paidOn: order.paidOn, paymentSource: connection.payment_source, orderNumber: order.orderNumber });
    });
  }
  if (order.cancelled && !order.acknowledged?.cancelled && !row.problem_code && await openCents(row.invoice_id) > 0) {
    await setProblem(row.id, { code: 'cancelled_after_invoice', message: 'Die Bestellung wurde im Shop storniert, die Rechnung steht noch. Wenn der Kunde sein Geld zurückbekommt, bitte eine Gutschrift erstellen.' });
  }
}

/** Rechnungsbetrag abzüglich aller Gutschriften, auch der von Hand geschriebenen. */
async function openCents(invoiceId, run = query) {
  const { rows } = await run(`SELECT ROUND(i.total * 100)::int - COALESCE((SELECT SUM(ROUND(ABS(n.total) * 100)) FROM invoices n WHERE n.reference_invoice_id = i.id AND n.document_type = 'credit_note'), 0)::int AS open
    FROM invoices i WHERE i.id = $1`, [invoiceId]);
  return rows[0] ? Number(rows[0].open) : 0;
}

async function creditRefunds(orderId) {
  const row = (await query('SELECT id, connection_id, state, invoice_id, customer_id, data FROM shop_orders WHERE id = $1', [orderId])).rows[0];
  if (row.state === 'cancelled') { await query("UPDATE shop_refunds SET state = 'settled', problem_code = NULL WHERE order_id = $1 AND state = 'open'", [orderId]); return; }
  if (row.state !== 'invoiced' || !row.invoice_id) return;
  const refunds = (await query("SELECT id, data FROM shop_refunds WHERE order_id = $1 AND state = 'open' ORDER BY created_at, id", [orderId])).rows;
  if (!refunds.length) return;
  const connection = (await query(CONNECTION, [row.connection_id])).rows[0];
  const invoice = (await query('SELECT id, customer_id, vat_treatment, number_series_id FROM invoices WHERE id = $1', [row.invoice_id])).rows[0];
  for (const { id, data: refund } of refunds) {
    const { items, problem } = refundItems(refund, row.data, await openCents(invoice.id));
    if (problem) { await setProblem(id, problem, 'shop_refunds'); continue; }
    try {
      await createInvoice({
        documentType: 'credit_note', customerId: invoice.customer_id, referenceInvoiceId: invoice.id, creditNoteReason: refund.reason || 'Erstattung',
        items, agreedTotal: refund.totalCents / 100, vatTreatment: invoice.vat_treatment, status: 'sent', issueDate: await companyToday(), dueDate: await companyToday(),
        numberSeriesId: invoice.number_series_id, notes: `Bestellung ${row.data.orderNumber}`,
      }, async (client, creditNote) => {
        if (Math.round(Math.abs(Number(creditNote.total)) * 100) !== refund.totalCents) throw invoiceError('Der Betrag der Gutschrift passt nicht zur Erstattung.');
        await client.query('SELECT id FROM invoices WHERE id = $1 FOR UPDATE', [invoice.id]);
        if (await openCents(invoice.id, client.query.bind(client)) < 0) throw invoiceError('Die Gutschriften wären höher als die Rechnung.', 409);
        const linked = await client.query("UPDATE shop_refunds SET credit_note_id = $2, state = 'credited', problem_code = NULL, problem_message = NULL, mail_state = $3 WHERE id = $1 AND state = 'open'",
          [id, creditNote.id, connection.send_mail && row.data.customer?.email ? 'pending' : 'none']);
        if (!linked.rowCount) throw Object.assign(invoiceError('Diese Erstattung ist schon erledigt.', 409), { code: 'ALREADY_INVOICED' });
      });
    } catch (error) {
      if (error.code === 'ALREADY_INVOICED') continue;
      if (!error.statusCode) logger.error('Gutschrift aus Shop-Erstattung fehlgeschlagen', { orderId, error: error.message });
      await setProblem(id, { code: 'failed', message: error.statusCode ? error.message : 'Die Gutschrift ließ sich nicht anlegen. SoloOffice versucht es erneut.' }, 'shop_refunds');
    }
  }
}

// ---- Aktionen aus der Oberfläche ----

export async function invoiceNow(id, { confirmed = false } = {}) {
  const order = await getOrder(id);
  if (order.state !== 'open') fail('Diese Bestellung ist nicht mehr offen.', 409);
  if (order.problem?.code === 'unreadable') fail(order.problem.message, 409);
  return processOrder(id, { manual: true, confirmed: confirmed === true });
}

/** „Erledigt“: Bestellung ohne Rechnung abschließen oder einen Hinweis abhaken. */
export async function dismiss(id) {
  const order = await getOrder(id);
  if (order.state === 'open') {
    await query("UPDATE shop_orders SET state = 'dismissed', problem_code = NULL, problem_message = NULL, updated_at = NOW() WHERE id = $1 AND state = 'open'", [id]);
  } else {
    await query(`UPDATE shop_orders SET problem_code = NULL, problem_message = NULL, mail_state = CASE WHEN mail_state = 'failed' THEN 'none' ELSE mail_state END, mail_error = NULL,
      data = jsonb_set(data, '{acknowledged}', COALESCE(data->'acknowledged', '{}'::jsonb) || jsonb_build_object('changed', data->'pendingChange', 'cancelled', data->'cancelled')) WHERE id = $1`, [id]);
    await query("UPDATE shop_refunds SET state = CASE WHEN state = 'open' THEN 'settled' ELSE state END, problem_code = NULL, problem_message = NULL, mail_state = CASE WHEN mail_state = 'failed' THEN 'none' ELSE mail_state END, mail_error = NULL WHERE order_id = $1 AND (problem_code IS NOT NULL OR mail_state = 'failed')", [id]);
  }
  return getOrder(id);
}

export async function reopen(id) {
  const result = await query("UPDATE shop_orders SET state = 'open', updated_at = NOW() WHERE id = $1 AND state = 'dismissed' RETURNING id", [(await getOrder(id)).id]);
  if (!result.rows.length) fail('Nur ohne Rechnung erledigte Bestellungen lassen sich wieder öffnen.', 409);
  return processOrder(id);
}

/** Gutschrift über alles, was von der Rechnung noch offen ist. */
export async function creditRest(id, { reason = '' } = {}) {
  const order = await getOrder(id);
  if (order.state !== 'invoiced') fail('Zu dieser Bestellung gibt es keine Rechnung.', 409);
  const rest = await openCents(order.invoiceId);
  if (rest <= 0) fail('Diese Rechnung ist schon vollständig gutgeschrieben.', 409);
  const refund = checked(validateShopRefund({ externalId: `solooffice-${randomUUID()}`, refundedOn: await companyToday(), reason: String(reason || 'Stornierung').slice(0, 300), totalCents: rest }));
  const items = refundItems(refund, order, rest);
  if (items.problem) fail(items.problem.message, 409);
  await query('INSERT INTO shop_refunds (order_id, external_id, data) VALUES ($1, $2, $3)', [id, refund.externalId, JSON.stringify(refund)]);
  await query("UPDATE shop_orders SET problem_code = NULL, problem_message = NULL WHERE id = $1 AND problem_code = 'cancelled_after_invoice'", [id]);
  return processOrder(id);
}

/** Noch einmal versuchen, was an einem vorübergehenden Fehler hing. */
export async function retryOpenOrders() {
  const { rows } = await query(`SELECT o.id FROM shop_orders o WHERE (o.state = 'open' AND (o.problem_code IS NULL OR o.problem_code IN ('failed', 'company_incomplete')))
    OR EXISTS (SELECT 1 FROM shop_refunds r WHERE r.order_id = o.id AND r.state = 'open' AND r.problem_code IS DISTINCT FROM 'refund_exceeds' AND r.problem_code IS DISTINCT FROM 'refund_rates' AND o.state = 'invoiced')
    ORDER BY o.created_at LIMIT 200`);
  for (const { id } of rows) await processOrder(id);
}
