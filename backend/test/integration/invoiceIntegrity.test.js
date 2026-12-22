import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, query } from '../../database.js';
import { createInvoice, updateInvoice, deleteInvoice } from '../../services/invoiceService.js';
import { findInvoiceById } from '../../queries/invoiceQueries.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { readBackupSnapshot } from '../../services/backupExport.js';
import { hasValidBackupManifest } from '../../utils/backupIntegrity.js';
import { createQuote, updateQuote, convertQuoteToInvoice, convertQuoteToJob } from '../../services/quoteService.js';
import { assertDateOnly } from '../../shared/recurrence.js';
import { clearWorkspaceData } from '../../routes/backup.js';
import { deleteWorkspaceData } from '../../services/workspaceDeletion.js';
import invoicesRouter from '../../routes/invoices.js';
import { calculateDocumentMoney } from '../../utils/documentMoney.js';
import { computeVatForYear } from '../../services/vatComputation.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Dieser Test benötigt eine ausdrücklich als Test benannte Datenbank.');
}
const workspaceId = randomUUID();
const inWorkspace = callback => runWithRequestContext({ workspaceId, userId: randomUUID() }, callback);
let customerId;
const item = { description: 'Beratung', quantity: 2, unitPrice: 100, taxRate: 19 };
const draft = (extra = {}) => ({ customerId, issueDate: '2099-02-01', dueDate: '2099-03-01', items: [item], ...extra });

async function recordPayment(invoiceId, amount) {
  const handler = invoicesRouter.stack.find(layer => layer.route?.path === '/:id/payments' && layer.route.methods.post)?.route.stack[0].handle;
  assert.equal(typeof handler, 'function');
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; } };
  await handler({ params: { id: invoiceId }, body: { amount, entryDate: '2099-02-15' } }, response);
  return response;
}

async function updateInvoiceStatuses(ids, status) {
  const handler = invoicesRouter.stack.find(layer => layer.route?.path === '/bulk-status' && layer.route.methods.patch)?.route.stack[0].handle;
  assert.equal(typeof handler, 'function');
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; },
  };
  await handler({ body: { ids, status } }, response);
  return response;
}

before(async () => {
  await query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [workspaceId, 'Rechnungsintegrität', `invoice-integrity-${workspaceId}`]);
  await inWorkspace(async () => {
    const customer = await query(`INSERT INTO customers (customer_number,name,address,city,postal_code,country)
      VALUES ('TEST-1','Originalkunde','Teststraße 1','Berlin','10115','Deutschland') RETURNING id`);
    customerId = customer.rows[0].id;
    // Nur separate Zahlungsdaten: auch dieser gültige Pflegepfad muss reichen.
    await query(`INSERT INTO company (name,address,city,postal_code,country,phone,email,tax_id,payment_bank_account)
      VALUES ('Originalfirma','Firmenstraße 1','Berlin','10115','Deutschland','0123','test@example.invalid','DE123456789','DE89370400440532013000')`);
    await query("INSERT INTO smtp_settings (smtp_host,is_enabled) VALUES ('smtp.example.invalid',FALSE)");
  });
});

after(async () => {
  try {
    await inWorkspace(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.audit_disabled','true',true), set_config('app.allow_history_purge','true',true)");
        await client.query('DELETE FROM euer_entry_history');
        await client.query('DELETE FROM euer_entries');
        await client.query('DELETE FROM smtp_settings');
        await client.query('DELETE FROM invoices');
        await client.query('DELETE FROM job_entries');
        await client.query('DELETE FROM quotes');
        await client.query('DELETE FROM invoice_history');
        await client.query('DELETE FROM company');
        await client.query('DELETE FROM customers');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    });
    await query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
  } finally { await pool.end(); }
});

test('API ignoriert manipulierte Summen und berechnet geänderte Rabatte ohne neue Positionen', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ subtotal: 1, taxAmount: 0, total: 1 }));
  assert.deepEqual([invoice.subtotal, invoice.taxAmount, invoice.total], [200, 38, 238]);
  const unchanged = await updateInvoice(invoice.id, { subtotal: 1, taxAmount: 0, total: 1 });
  assert.equal(unchanged.total, 238);
  const discounted = await updateInvoice(invoice.id, { globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 199 });
  assert.deepEqual([discounted.globalDiscountAmount, discounted.taxAmount, discounted.total], [20, 34.2, 214.2]);
  const cleared = await updateInvoice(invoice.id, { globalDiscountType: null });
  assert.equal(cleared.total, 238);
  await assert.rejects(updateInvoice(invoice.id, { items: [{ ...item, quantity: -1 }] }), error => error.statusCode === 400);
  assert.equal((await findInvoiceById(invoice.id)).total, 238);
  await assert.rejects(createInvoice(draft({ status: 'paid' })), error => error.statusCode === 409);
}));

test('Manuelle Rechnungsnummern werden übernommen und im Workspace eindeutig geprüft', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ invoiceNumber: 'MIGRATION-2021-001', issueDate: '2021-10-10', dueDate: '2021-11-09' }));
  assert.equal(invoice.invoiceNumber, 'MIGRATION-2021-001');
  await assert.rejects(
    createInvoice(draft({ invoiceNumber: 'MIGRATION-2021-001' })),
    error => error.statusCode === 409 && /bereits vergeben/.test(error.message),
  );
}));

test('Ausstellen sperrt Inhalte in Service und Datenbank, Status bleibt fortschreibbar', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft());
  const issued = await updateInvoice(invoice.id, { items: [{ ...item, quantity: 1 }], status: 'sent' });
  assert.equal(issued.total, 119);
  for (const update of [{ notes: 'nachträglich' }, { status: 'draft' }, { total: 1 }, { attachments: [] }]) {
    await assert.rejects(updateInvoice(invoice.id, update), error => error.statusCode === 409);
  }
  await assert.rejects(query("UPDATE invoices SET notes='direkt' WHERE id=$1", [invoice.id]), error => error.code === '23514');
  await assert.rejects(query('UPDATE invoice_items SET quantity=10 WHERE invoice_id=$1', [invoice.id]), error => error.code === '23514');
  await assert.rejects(query(`INSERT INTO invoice_attachments (invoice_id,name,content,content_type,size)
    VALUES ($1,'später.txt','x','text/plain',1)`, [invoice.id]), error => error.code === '23514');
  await assert.rejects(deleteInvoice(invoice.id), error => error.statusCode === 409);
  assert.equal((await updateInvoice(invoice.id, { status: 'overdue' })).status, 'overdue');
}));

test('Bulk-Statuswechsel funktioniert auch einzeln und mit großer Auswahl', () => inWorkspace(async () => {
  // Sequentiell anlegen: parallele Creates belasten Nummernvergabe und CI-Timeouts unnötig.
  const invoices = [];
  for (let index = 0; index < 101; index += 1) {
    invoices.push(await createInvoice(draft()));
  }
  const singleResponse = await updateInvoiceStatuses([invoices[0].id], 'sent');
  assert.equal(singleResponse.statusCode, 200, singleResponse.payload?.error || JSON.stringify(singleResponse.payload));
  assert.equal(singleResponse.payload.updatedIds.length, 1);
  const batchResponse = await updateInvoiceStatuses(invoices.slice(1).map(invoice => invoice.id), 'sent');
  assert.equal(batchResponse.statusCode, 200, batchResponse.payload?.error || JSON.stringify(batchResponse.payload));
  assert.equal(batchResponse.payload.partial, false);
  assert.equal(batchResponse.payload.updatedIds.length, 100);
  assert.deepEqual(batchResponse.payload.failedIds, []);
  assert.equal((await findInvoiceById(invoices[0].id)).status, 'sent');
}));

test('Bulk-Statuswechsel bewahrt bezahlte Rechnungen in einer gemischten Auswahl', () => inWorkspace(async () => {
  const paid = await createInvoice(draft({ status: 'sent' }));
  const unpaid = await createInvoice(draft({ status: 'sent' }));
  assert.equal((await recordPayment(paid.id, paid.total)).statusCode, 201);

  for (const status of ['overdue', 'sent', 'reminded_1x']) {
    const response = await updateInvoiceStatuses([paid.id, unpaid.id], status);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.payload.failedIds, []);
    const persistedPaid = await findInvoiceById(paid.id);
    assert.equal(persistedPaid.status, 'paid');
    assert.equal(persistedPaid.paidAmount, paid.total);
    assert.equal(persistedPaid.outstandingAmount, 0);
    assert.equal((await findInvoiceById(unpaid.id)).status, status);
  }
}));

test('Bulk-Status bezahlt benötigt vollständige Zahlungen und meldet Teilfehler', () => inWorkspace(async () => {
  const paid = await createInvoice(draft({ status: 'sent' }));
  const unpaid = await createInvoice(draft({ status: 'sent' }));
  const partial = await createInvoice(draft({ status: 'sent' }));
  assert.equal((await recordPayment(paid.id, paid.total)).statusCode, 201);
  assert.equal((await recordPayment(partial.id, 100)).statusCode, 201);

  const response = await updateInvoiceStatuses([paid.id, unpaid.id, partial.id], 'paid');
  assert.equal(response.statusCode, 207);
  assert.equal(response.payload.partial, true);
  assert.deepEqual(response.payload.updatedIds, [paid.id]);
  assert.deepEqual(response.payload.failedIds, [unpaid.id, partial.id]);
  assert.ok(response.payload.failures.every(failure => /Zahlungseingang/.test(failure.message)));
  assert.equal((await findInvoiceById(unpaid.id)).status, 'sent');
  assert.equal((await findInvoiceById(partial.id)).status, 'sent');
}));

test('Dokumentdaten bleiben nach Änderungen an Firma und Kunde erhalten und sind im Backup enthalten', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ status: 'sent' }));
  const original = invoice.documentSnapshot;
  assert.equal(original.customer.name, 'Originalkunde');
  assert.equal(original.company.name, 'Originalfirma');
  assert.ok(!Object.keys(original.company).some(key => /password|smtp|secret/i.test(key)));
  await query("UPDATE company SET name='Spätere Firma', payment_bank_account='NEU'");
  await query("UPDATE customers SET name='Späterer Kunde' WHERE id=$1", [customerId]);
  assert.deepEqual((await updateInvoice(invoice.id, { status: 'overdue' })).documentSnapshot, original);
  const client = await pool.connect();
  try {
    const backup = await readBackupSnapshot(client, ['invoices', 'invoice_items']);
    assert.equal(hasValidBackupManifest(backup), true);
    assert.deepEqual(backup.data.invoices.find(row => row.id === invoice.id).document_snapshot, original);
  } finally { client.release(); }
  await query("UPDATE company SET name='Originalfirma', payment_bank_account='DE89370400440532013000'");
  await query("UPDATE customers SET name='Originalkunde' WHERE id=$1", [customerId]);
}));

test('Bestandsrechnung ohne Snapshot bleibt beim Statuswechsel unverändert', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft());
  await query('UPDATE invoices SET document_snapshot=NULL, status=$1 WHERE id=$2', ['sent', invoice.id]);
  const changed = await updateInvoice(invoice.id, { status: 'overdue' });
  assert.equal(changed.documentSnapshot, undefined);
  assert.equal(changed.total, 238);
}));

test('Gutschrift berechnet negative Beträge und Gesamtrabatt konsistent', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ documentType: 'credit_note', creditNoteReason: 'Korrektur', globalDiscountType: 'percentage', globalDiscountValue: 10 }));
  assert.deepEqual([invoice.subtotal, invoice.globalDiscountAmount, invoice.taxAmount, invoice.total], [-200, -20, -34.2, -214.2]);
  assert.equal((await updateInvoice(invoice.id, { status: 'sent' })).total, -214.2);
}));

test('Ein ausgewählter Nullrabatt bleibt nach Speicherung und Angebotsumwandlung berechenbar', () => inWorkspace(async () => {
  const items = [{ ...item, discountType: 'percentage', discountValue: 0 }];
  const invoice = await createInvoice(draft({ items, status: 'sent' }));
  assert.equal(invoice.items[0].discountValue, 0);
  assert.equal(calculateDocumentMoney(invoice).total, 238);
  const quote = await createQuote(draft({ items, validUntil: '2099-03-01' }));
  assert.equal(quote.items[0].discountValue, 0);
  const updated = await updateQuote(quote.id, { items, status: 'accepted' });
  assert.equal(updated.items[0].discountValue, 0);
  const converted = await convertQuoteToInvoice(quote.id);
  assert.equal(converted.invoice.items[0].discountValue, 0);
  assert.equal(calculateDocumentMoney(converted.invoice).total, 238);
}));

test('Steuerfreie Bildungsträger: 0-%-Rechnungen und umgewandelte Angebote gelten als steuerfrei, nicht als Reverse Charge', () => inWorkspace(async () => {
  const items = [{ ...item, taxRate: 0 }];
  assert.equal((await createInvoice(draft({ items }))).vatTreatment, null);
  const setStatus = vatStatus => query(`INSERT INTO tax_profiles (year,profile,params_version) VALUES
      (2099,jsonb_build_object('vatStatus',$1::text),'2026'),(EXTRACT(YEAR FROM NOW())::int,jsonb_build_object('vatStatus',$1::text),'2026')
    ON CONFLICT (workspace_id,year) DO UPDATE SET profile=EXCLUDED.profile`, [vatStatus]);
  await setStatus('education_exempt');
  try {
    assert.equal((await createInvoice(draft({ items }))).vatTreatment, 'exempt');
    assert.equal((await createInvoice(draft({ items, vatTreatment: 'zero_rate' }))).vatTreatment, 'zero_rate');
    assert.equal((await createInvoice(draft())).vatTreatment, null);
    const quote = await createQuote(draft({ items, validUntil: '2099-03-01' }));
    await updateQuote(quote.id, { status: 'accepted' });
    assert.equal((await convertQuoteToInvoice(quote.id)).invoice.vatTreatment, 'exempt');
  } finally {
    await query('DELETE FROM tax_profiles');
  }
}));

test('UStVA enthält Gutschriften aus dem Jahr ihrer Ausstellung, auch für Leistungen des Vorjahres', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ issueDate: '2031-12-10', serviceDate: '2031-12-05', dueDate: '2031-12-24', status: 'sent' }));
  await createInvoice(draft({ documentType: 'credit_note', referenceInvoiceId: invoice.id, creditNoteReason: 'Storno',
    issueDate: '2032-02-10', serviceDate: '2031-12-05', dueDate: '2032-02-10', status: 'sent' }));
  await query("INSERT INTO tax_profiles (year,profile,params_version) VALUES (2032,'{\"vatStatus\":\"regular\",\"vatAccounting\":\"accrual\",\"vatPeriod\":\"quarterly\"}','2026')");
  try {
    const result = await computeVatForYear(2032, { now: new Date('2033-01-05T12:00:00Z') });
    assert.equal(result.annual.kennzahlen.kz81, -200);
  } finally {
    await query('DELETE FROM tax_profiles');
  }
}));

test('Teilzahlungen einer rabattierten Rechnung behalten den Steuersatz und schließen centgenau ab', () => inWorkspace(async () => {
  const invoice = await createInvoice(draft({ status: 'sent', globalDiscountType: 'percentage', globalDiscountValue: 10 }));
  assert.equal(invoice.total, 214.2);
  for (const invalidAmount of [0.001, 0.006, true, 214.21]) {
    assert.equal((await recordPayment(invoice.id, invalidAmount)).statusCode, 400);
  }
  const first = await recordPayment(invoice.id, 107.1);
  assert.equal(first.statusCode, 201);
  assert.equal(first.payload.payment.taxRate, 19);
  assert.equal(first.payload.invoice.status, 'sent');
  assert.equal(first.payload.invoice.outstandingAmount, 107.1);
  const second = await recordPayment(invoice.id, 107.1);
  assert.equal(second.statusCode, 201);
  assert.equal(second.payload.invoice.status, 'paid');
  assert.equal(second.payload.invoice.outstandingAmount, 0);
  assert.deepEqual(second.payload.invoice.documentSnapshot, invoice.documentSnapshot);
  assert.equal((await recordPayment(invoice.id, 0.01)).statusCode, 409);
}));

test('Angebot und Umwandlung verwenden berechnete Beträge und gespeicherte Dokumentdaten', () => inWorkspace(async () => {
  const quote = await createQuote(draft({ validUntil: '2099-03-01', globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 199 }));
  assert.equal(quote.total, 214.2);
  assert.equal((await updateQuote(quote.id, { total: 1 })).total, 214.2);
  assert.equal((await updateQuote(quote.id, { globalDiscountType: null })).total, 238);
  await updateQuote(quote.id, { status: 'accepted' });
  const result = await convertQuoteToInvoice(quote.id);
  assert.equal(result.invoice.total, 238);
  assert.equal(result.invoice.documentSnapshot.company.name, 'Originalfirma');
  assert.equal(result.invoice.sourceQuoteId, quote.id);
  assert.equal((await convertQuoteToInvoice(quote.id)).status, 400);
}));

test('ein Angebot mit Auftrag wird ausschließlich über den Auftrag abgerechnet', () => inWorkspace(async () => {
  const quote = await createQuote(draft({ status: 'accepted' }));
  const { job } = await convertQuoteToJob(quote.id);
  const alreadyLinked = error => error.statusCode === 409 && /Auftrag/.test(error.message);
  await assert.rejects(convertQuoteToInvoice(quote.id), alreadyLinked);
  await assert.rejects(createInvoice(draft({ sourceQuoteId: quote.id })), alreadyLinked);
  assert.equal((await query('SELECT 1 FROM invoices WHERE source_quote_id = $1', [quote.id])).rowCount, 0);

  await query("UPDATE job_entries SET status = 'completed' WHERE id = $1", [job.id]);
  const invoice = await createInvoice(draft({ sourceJobIds: [job.id] }));
  const result = await query('SELECT converted_to_invoice_id, status FROM quotes WHERE id = $1', [quote.id]);
  assert.deepEqual(result.rows[0], { converted_to_invoice_id: invoice.id, status: 'billed' });
  assert.equal((await convertQuoteToInvoice(quote.id)).status, 400);
}));

test('ein bereits direkt abgerechnetes Angebot verhindert eine zweite Rechnung über einen alten Auftrag', () => inWorkspace(async () => {
  const quote = await createQuote(draft({ status: 'accepted' }));
  const { job } = await convertQuoteToJob(quote.id);
  const invoice = await createInvoice(draft());
  await query("UPDATE job_entries SET status = 'completed' WHERE id = $1", [job.id]);
  await query("UPDATE quotes SET converted_to_invoice_id = $1, status = 'billed' WHERE id = $2", [invoice.id, quote.id]);
  await assert.rejects(createInvoice(draft({ sourceJobIds: [job.id] })), error => error.statusCode === 409 && /bereits abgerechnet/.test(error.message));
  assert.equal((await query('SELECT status FROM job_entries WHERE id = $1', [job.id])).rows[0].status, 'completed');
}));

test('Fälligkeit folgt dem Zahlungsziel ab Rechnungsdatum, das Angebot gilt ab Angebotsdatum', () => inWorkspace(async () => {
  try {
    await query('UPDATE company SET default_payment_days=0');
    const quote = await createQuote(draft({ issueDate: '2027-03-01', status: 'accepted' }));
    assert.equal(assertDateOnly(quote.validUntil), '2027-03-31');
    const { invoice } = await convertQuoteToInvoice(quote.id);
    assert.equal(assertDateOnly(invoice.dueDate), assertDateOnly(invoice.issueDate));
    await query('UPDATE company SET default_payment_days=14');
    const other = await createInvoice(draft({ issueDate: '2027-12-23', dueDate: undefined }));
    assert.equal(assertDateOnly(other.dueDate), '2028-01-06');
    const manual = await createInvoice(draft({ issueDate: '2027-12-23', dueDate: '2028-01-07' }));
    assert.equal(assertDateOnly(manual.dueDate), '2028-01-07');
  } finally {
    await query('UPDATE company SET default_payment_days=30');
  }
}));

test('Restore und bestätigte Workspace-Löschung berücksichtigen Dokumentzyklus, Zahlungen und SMTP-Konfiguration', () => inWorkspace(async () => {
  const quote = await createQuote(draft({ validUntil: '2099-03-01', status: 'accepted' }));
  const { invoice } = await convertQuoteToInvoice(quote.id);
  await updateInvoice(invoice.id, { status: 'sent' });
  for (const clear of [clearWorkspaceData, deleteWorkspaceData]) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.audit_disabled','true',true), set_config('app.allow_history_purge','true',true)");
      await clear(client, workspaceId);
      assert.equal(Number((await client.query('SELECT COUNT(*) FROM invoices')).rows[0].count), 0);
      assert.equal(Number((await client.query('SELECT COUNT(*) FROM quotes')).rows[0].count), 0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  assert.equal((await findInvoiceById(invoice.id)).status, 'sent');
}));
