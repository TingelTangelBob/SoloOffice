import { randomBytes } from 'node:crypto';
import { query } from '../database.js';
import {
  COURSE_ID, buildDirectDebitXml, collectionDateError, creditorIdError, creditorProblem, isDay, mandateExpiresOn, mandateProblem, nextMandateReference, validateMandate,
} from '../shared/courses/index.js';
import { normalizeIdentifier } from '../shared/companyValidation.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import { decryptSecret, encryptSecret, isEncryptionConfigured } from '../utils/secretBox.js';
import { companyToday, inTransaction } from './courses.js';
import { insertInvoicePayment, openInvoiceCents, syncInvoicePaymentStatus } from './invoicePayments.js';

const fail = (message, statusCode = 400) => { throw invoiceError(message, statusCode); };
const id = value => COURSE_ID.test(String(value)) ? value : fail('Der Eintrag wurde nicht gefunden.', 404);

const MANDATE_SELECT = `SELECT m.id, m.customer_id AS "customerId", c.name AS "customerName", m.reference, m.signed_on::text AS "signedOn", m.account_holder AS "accountHolder",
  m.iban_last4 AS "ibanLast4", m.status, m.revoked_on::text AS "revokedOn", m.last_collected_on::text AS "lastCollectedOn"
  FROM sepa_mandates m JOIN customers c ON c.id = m.customer_id`;
const mapMandate = row => ({ ...row, expiresOn: mandateExpiresOn(row) });

async function creditor(run) {
  const row = (await run(`SELECT name, COALESCE(NULLIF(bank_account, ''), payment_bank_account) AS iban, COALESCE(NULLIF(bic, ''), payment_bic) AS bic, sepa_creditor_id AS "creditorId" FROM company LIMIT 1`)).rows[0] || {};
  return { name: row.name || '', iban: normalizeIdentifier(row.iban) || '', bic: normalizeIdentifier(row.bic) || '', creditorId: row.creditorId || '' };
}

// Rechnungen mit Gutschrift bleiben außen vor: Ob und wie viel noch offen ist, entscheidet der Nutzer.
const INVOICE_SELECT = `SELECT i.id, i.invoice_number AS "invoiceNumber", i.customer_id AS "customerId", i.customer_name AS "customerName", i.due_date::text AS "dueDate", i.status,
    i.invoice_number, i.total, i.tax_amount,
    EXISTS (SELECT 1 FROM direct_debit_items d WHERE d.invoice_id = i.id AND d.status = 'submitted') AS submitted,
    EXISTS (SELECT 1 FROM invoices n WHERE n.reference_invoice_id = i.id AND n.document_type = 'credit_note' AND n.status <> 'draft') AS credited
  FROM invoices i`;

export async function directDebitOverview(run = query) {
  const today = await companyToday(run);
  const [company, mandates, batches, items, open] = await Promise.all([
    creditor(run), run(`${MANDATE_SELECT} ORDER BY m.status, lower(c.name), m.created_at DESC`),
    run('SELECT id, message_id AS "messageId", collection_date::text AS "collectionDate", created_at AS "createdAt" FROM direct_debit_batches ORDER BY created_at DESC'),
    run(`SELECT d.id, d.batch_id AS "batchId", d.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.customer_name AS "customerName", d.amount_cents AS "amountCents",
        d.iban_last4 AS "ibanLast4", d.mandate_reference AS "mandateReference", d.status, d.paid_on::text AS "paidOn", d.returned_on::text AS "returnedOn", d.return_reason AS "returnReason"
      FROM direct_debit_items d JOIN invoices i ON i.id = d.invoice_id ORDER BY lower(i.customer_name), i.invoice_number`),
    run(`SELECT * FROM (${INVOICE_SELECT} WHERE COALESCE(i.document_type, 'invoice') = 'invoice' AND i.status NOT IN ('draft','paid')) open_invoices WHERE NOT credited AND NOT submitted ORDER BY "dueDate", "invoiceNumber"`),
  ]);
  const active = new Map(mandates.rows.filter(row => row.status === 'active').map(row => [row.customerId, row]));
  const invoices = [];
  for (const row of open.rows.filter(row => active.has(row.customerId))) {
    const amountCents = await openInvoiceCents({ query: run }, row);
    if (amountCents > 0) invoices.push({ id: row.id, invoiceNumber: row.invoiceNumber, customerId: row.customerId, customerName: row.customerName, dueDate: row.dueDate, amountCents, problem: mandateProblem(active.get(row.customerId), today) });
  }
  return {
    today, creditor: { ...company, problem: creditorProblem(company) }, encryptionReady: isEncryptionConfigured(),
    nextReference: nextMandateReference(mandates.rows.map(row => row.reference), today.slice(0, 4)),
    mandates: mandates.rows.map(mapMandate), invoices,
    batches: batches.rows.map(batch => ({ ...batch, items: items.rows.filter(item => item.batchId === batch.id).map(({ batchId: _batchId, ...item }) => item) })),
  };
}

export async function saveCreditorId(value) {
  const problem = creditorIdError(value);
  if (problem) fail(problem);
  const result = await query('UPDATE company SET sepa_creditor_id = $1 WHERE workspace_id = NULLIF(current_setting(\'app.workspace_id\', true), \'\')::uuid RETURNING id', [normalizeIdentifier(value)]);
  if (!result.rowCount) fail('Bitte zuerst die Firmendaten anlegen.', 409);
}

export async function createMandate(input = {}) {
  if (!isEncryptionConfigured()) fail('Auf diesem Server fehlt ENCRYPTION_KEY. Ohne Verschlüsselung werden keine Bankdaten gespeichert.', 409);
  try {
    return await inTransaction(async client => {
      const run = client.query.bind(client);
      const { data, error } = validateMandate(input, await companyToday(run));
      if (error) fail(error);
      if (!(await run('SELECT 1 FROM customers WHERE id = $1', [id(input.customerId)])).rowCount) fail('Der Zahler wurde nicht gefunden.');
      const result = await run(`INSERT INTO sepa_mandates (customer_id, reference, signed_on, account_holder, iban_encrypted, iban_last4) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [input.customerId, data.reference, data.signedOn, data.accountHolder, encryptSecret(data.iban), data.iban.slice(-4)]);
      return mapMandate((await run(`${MANDATE_SELECT} WHERE m.id = $1`, [result.rows[0].id])).rows[0]);
    });
  } catch (error) {
    if (error.code === '23505') fail(error.constraint === 'sepa_mandates_reference_key' ? 'Diese Mandatsreferenz gibt es schon.' : 'Dieser Zahler hat bereits ein Mandat. Widerrufen Sie es zuerst.', 409);
    throw error;
  }
}

export async function revokeMandate(mandateId) {
  const result = await query("UPDATE sepa_mandates SET status = 'revoked', revoked_on = $2 WHERE id = $1 AND status = 'active'", [id(mandateId), await companyToday()]);
  if (!result.rowCount) fail('Das Mandat wurde nicht gefunden oder ist bereits widerrufen.', 409);
}

function readIban(encrypted, reference) {
  try { return decryptSecret(encrypted); } catch {
    // Etwa nach einem Umzug auf einen Server mit anderem Schlüssel.
    return fail(`Die IBAN zum Mandat ${reference} lässt sich auf diesem Server nicht lesen. Bitte das Mandat widerrufen und neu anlegen.`, 409);
  }
}

export async function createBatch({ collectionDate, invoiceIds } = {}) {
  if (!Array.isArray(invoiceIds) || !invoiceIds.length) fail('Bitte mindestens eine Rechnung auswählen.');
  if (invoiceIds.length > 500 || new Set(invoiceIds).size !== invoiceIds.length) fail('Bitte höchstens 500 verschiedene Rechnungen auswählen.');
  invoiceIds.forEach(id);
  try {
    return await inTransaction(async client => {
      const run = client.query.bind(client);
      const today = await companyToday(run);
      const company = await creditor(run);
      const problem = creditorProblem(company) || collectionDateError(collectionDate, today);
      if (problem) fail(problem);
      await run('SELECT id FROM invoices WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [invoiceIds]);
      const invoices = (await run(`${INVOICE_SELECT} WHERE i.id = ANY($1::uuid[]) AND COALESCE(i.document_type, 'invoice') = 'invoice' ORDER BY i.invoice_number`, [invoiceIds])).rows;
      if (invoices.length !== invoiceIds.length) fail('Mindestens eine Rechnung wurde nicht gefunden.', 409);
      const mandates = new Map((await run(`SELECT id, customer_id AS "customerId", reference, signed_on::text AS "signedOn", last_collected_on::text AS "lastCollectedOn", status, account_holder, iban_encrypted, iban_last4
        FROM sepa_mandates WHERE status = 'active' AND customer_id = ANY($1::uuid[]) FOR UPDATE`, [invoices.map(row => row.customerId)])).rows.map(row => [row.customerId, row]));
      const messageId = `SO-${today.replaceAll('-', '')}-${randomBytes(4).toString('hex').toUpperCase()}`;
      const batch = (await run('INSERT INTO direct_debit_batches (message_id, collection_date, creditor) VALUES ($1,$2,$3) RETURNING id', [messageId, collectionDate, JSON.stringify(company)])).rows[0];
      for (const [index, invoice] of invoices.entries()) {
        const mandate = mandates.get(invoice.customerId);
        const issue = invoice.submitted ? 'bereits eingereicht' : invoice.credited ? 'per Gutschrift korrigiert' : invoice.status === 'draft' ? 'noch ein Entwurf' : mandateProblem(mandate, collectionDate);
        if (issue) fail(`${invoice.invoiceNumber} kann nicht eingezogen werden: ${issue}.`, 409);
        const cents = await openInvoiceCents(client, invoice);
        if (!cents) fail(`${invoice.invoiceNumber} ist bereits bezahlt.`, 409);
        readIban(mandate.iban_encrypted, mandate.reference);
        await run(`INSERT INTO direct_debit_items (batch_id, invoice_id, mandate_id, amount_cents, end_to_end_id, account_holder, mandate_reference, mandate_signed_on, iban_encrypted, iban_last4)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [batch.id, invoice.id, mandate.id, cents, `${messageId}-${index + 1}`, mandate.account_holder, mandate.reference, mandate.signedOn, mandate.iban_encrypted, mandate.iban_last4]);
      }
      return { id: batch.id, messageId };
    });
  } catch (error) {
    if (error.code === '23505') fail('Mindestens eine Rechnung wurde gerade schon eingereicht. Bitte neu laden.', 409);
    throw error;
  }
}

/** Die Datei wird aus den gespeicherten Einzügen erzeugt und ist bei jedem Abruf gleich. */
export async function batchFile(batchId, run = query) {
  const batch = (await run('SELECT message_id AS "messageId", collection_date::text AS "collectionDate", created_at AS "createdAt", creditor FROM direct_debit_batches WHERE id = $1', [id(batchId)])).rows[0];
  if (!batch) fail('Die Lastschriftdatei wurde nicht gefunden.', 404);
  const items = (await run(`SELECT d.end_to_end_id AS "endToEndId", d.amount_cents AS "amountCents", d.mandate_reference AS "mandateReference", d.mandate_signed_on::text AS "mandateSignedOn",
      d.account_holder AS "accountHolder", d.iban_encrypted, i.invoice_number AS "invoiceNumber", d.status
    FROM direct_debit_items d JOIN invoices i ON i.id = d.invoice_id WHERE d.batch_id = $1 ORDER BY i.invoice_number`, [batchId])).rows;
  if (items.some(item => item.status !== 'submitted')) fail('Diese Datei ist abgeschlossen und kann nicht noch einmal eingereicht werden.', 409);
  return { filename: `lastschrift-${batch.messageId}.xml`, xml: buildDirectDebitXml({ ...batch, items: items.map(item => ({ ...item, iban: readIban(item.iban_encrypted, item.mandateReference) })) }) };
}

async function lockBatch(client, batchId) {
  const batch = (await client.query('SELECT id, collection_date::text AS "collectionDate" FROM direct_debit_batches WHERE id = $1 FOR UPDATE', [id(batchId)])).rows[0];
  if (!batch) fail('Die Lastschriftdatei wurde nicht gefunden.', 404);
  const items = (await client.query("SELECT * FROM direct_debit_items WHERE batch_id = $1 AND status = 'submitted' ORDER BY invoice_id FOR UPDATE", [batchId])).rows;
  if (!items.length) fail('In dieser Datei ist kein Einzug mehr offen.', 409);
  return { batch, items };
}

export async function cancelBatch(batchId) {
  await inTransaction(async client => {
    const { items } = await lockBatch(client, batchId);
    const settled = await client.query("SELECT 1 FROM direct_debit_items WHERE batch_id = $1 AND status IN ('paid','returned') LIMIT 1", [batchId]);
    if (settled.rowCount) fail('Zu dieser Datei sind schon Zahlungen erfasst. Sie lässt sich nicht mehr verwerfen.', 409);
    await client.query("UPDATE direct_debit_items SET status = 'cancelled' WHERE id = ANY($1::uuid[])", [items.map(item => item.id)]);
  });
}

/** Bucht den Eingang aller noch offenen Einzüge. */
export async function confirmBatch(batchId, { paidOn } = {}) {
  return inTransaction(async client => {
    const { batch, items } = await lockBatch(client, batchId);
    const today = await companyToday(client.query.bind(client));
    if (!isDay(paidOn) || paidOn < batch.collectionDate || paidOn > today) fail('Das Datum des Zahlungseingangs muss zwischen dem Einzugstermin und heute liegen.');
    let booked = 0;
    const skipped = [];
    for (const item of items) {
      const invoice = (await client.query('SELECT id, invoice_number, status, total, tax_amount FROM invoices WHERE id = $1 FOR UPDATE', [item.invoice_id])).rows[0];
      const open = await openInvoiceCents(client, invoice);
      const amountCents = Math.min(open, item.amount_cents);
      // Wurde zwischendurch schon gezahlt, bleibt die Differenz ein Guthaben des Zahlers. Nur melden, nicht buchen.
      if (amountCents < item.amount_cents) skipped.push(invoice.invoice_number);
      const entryId = amountCents ? await insertInvoicePayment(client, invoice, { amountCents, entryDate: paidOn, notes: 'SEPA-Lastschrift' }) : null;
      if (entryId) booked += 1;
      await client.query("UPDATE direct_debit_items SET status = 'paid', paid_on = $2, payment_entry_id = $3 WHERE id = $1", [item.id, paidOn, entryId]);
      await client.query('UPDATE sepa_mandates SET last_collected_on = GREATEST(COALESCE(last_collected_on, $2::date), $2::date) WHERE id = $1', [item.mandate_id, batch.collectionDate]);
    }
    return { booked, skipped };
  });
}

/** Rücklastschrift: Zahlung stornieren, Rechnung wieder öffnen, Bankgebühr auf Wunsch als Ausgabe buchen. */
export async function returnItem(itemId, { returnedOn, reason = '', feeCents = 0 } = {}) {
  return inTransaction(async client => {
    const item = (await client.query(`SELECT d.*, d.paid_on::text AS paid_day, b.collection_date::text AS collection_date FROM direct_debit_items d JOIN direct_debit_batches b ON b.id = d.batch_id WHERE d.id = $1 FOR UPDATE OF d`, [id(itemId)])).rows[0];
    if (!item) fail('Der Einzug wurde nicht gefunden.', 404);
    if (!['submitted', 'paid'].includes(item.status)) fail('Dieser Einzug ist bereits abgeschlossen.', 409);
    const today = await companyToday(client.query.bind(client));
    // Vor dem Einzugstermin kann die Bank einen Einzug bereits abweisen, deshalb gilt nur „nicht in der Zukunft“.
    if (!isDay(returnedOn) || returnedOn > today || (item.paid_day && returnedOn < item.paid_day)) fail('Das Datum der Rücklastschrift ist ungültig.');
    if (!Number.isInteger(feeCents) || feeCents < 0 || feeCents > 100_000) fail('Die Bankgebühr ist ungültig.');
    const text = String(reason || '').trim();
    if (text.length > 200) fail('Der Grund darf höchstens 200 Zeichen haben.');
    const invoice = (await client.query('SELECT id, invoice_number FROM invoices WHERE id = $1 FOR UPDATE', [item.invoice_id])).rows[0];
    if (item.payment_entry_id) {
      await client.query("UPDATE euer_entries SET status = 'voided', correction_reason = $1, updated_at = NOW() WHERE id = $2 AND status = 'active'", [`Rücklastschrift vom ${returnedOn}`, item.payment_entry_id]);
      await syncInvoicePaymentStatus(client, invoice.id);
    }
    const fee = feeCents ? (await client.query(`INSERT INTO euer_entries (entry_type, entry_date, description, category, amount, tax_rate, source_type)
      VALUES ('expense', $1, $2, 'bank_fees', $3, 0, 'manual') RETURNING id`, [returnedOn, `Gebühr Rücklastschrift ${invoice.invoice_number}`, feeCents / 100])).rows[0].id : null;
    await client.query("UPDATE direct_debit_items SET status = 'returned', returned_on = $2, return_reason = $3, fee_entry_id = $4 WHERE id = $1", [itemId, returnedOn, text, fee]);
    return { previousYear: Boolean(item.payment_entry_id && item.paid_day.slice(0, 4) !== returnedOn.slice(0, 4)) };
  });
}
