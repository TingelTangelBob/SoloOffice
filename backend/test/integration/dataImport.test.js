import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool, query } from '../../database.js';
import importsRouter from '../../routes/imports.js';
import euerEntriesRouter from '../../routes/euerEntries.js';
import { findInvoiceById } from '../../queries/invoiceQueries.js';
import { runWithRequestContext } from '../../utils/requestContext.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Integrationstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

// Prüft den vollständigen Datenbankpfad der Datenübernahme: Planung und
// Schreiben, übernommene Rechnungen samt Zahlungen, Originaldokumente und das
// Rückgängigmachen in umgekehrter Reihenfolge einschließlich Trigger-Ausnahme.
const workspaceId = randomUUID();
const foreignWorkspaceId = randomUUID();
const originalsWorkspaceId = randomUUID();
const suffix = randomUUID().slice(0, 8);
const auth = { role: 'owner', workspaceId };
const originalsAuth = { role: 'owner', workspaceId: originalsWorkspaceId };
const inWorkspace = callback => runWithRequestContext({ workspaceId, userId: randomUUID() }, callback);
const inForeignWorkspace = callback => runWithRequestContext({ workspaceId: foreignWorkspaceId, userId: randomUUID() }, callback);
const inOriginalsWorkspace = callback => runWithRequestContext({ workspaceId: originalsWorkspaceId, userId: randomUUID() }, callback);

function handler(path, method) {
  const layer = importsRouter.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.equal(typeof layer?.route?.stack?.[0]?.handle, 'function', `${method.toUpperCase()} ${path} fehlt`);
  return layer.route.stack[0].handle;
}

function invoke(path, method, req) {
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ statusCode: this.statusCode, payload }); },
    };
    Promise.resolve(handler(path, method)({ auth, params: {}, body: {}, ...req }, response, reject)).catch(reject);
  });
}

const importRows = (resource, rows, extra = {}) => inWorkspace(() => invoke('/:resource', 'post', {
  params: { resource },
  body: { rows, dryRun: false, ...extra },
}));
const revert = runId => inWorkspace(() => invoke('/runs/:id/revert', 'post', { params: { id: runId } }));

before(async () => {
  await query('INSERT INTO workspaces (id, name, slug) VALUES ($1, $2, $3)', [workspaceId, 'Datenübernahme', `data-import-${suffix}`]);
  await query('INSERT INTO workspaces (id, name, slug) VALUES ($1, $2, $3)', [foreignWorkspaceId, 'Fremder Workspace', `data-import-other-${suffix}`]);
  await query('INSERT INTO workspaces (id, name, slug) VALUES ($1, $2, $3)', [originalsWorkspaceId, 'Originaldokumente', `data-import-originals-${suffix}`]);
  await inWorkspace(() => query(`INSERT INTO company (name, address, city, postal_code, country, phone, email, tax_id)
    VALUES ('Nachhilfe Test', 'Weg 1', 'Köln', '50667', 'Deutschland', '02211234567', 'test@example.invalid', 'DE123456789')`));
  await inOriginalsWorkspace(() => query(`INSERT INTO company (name, address, city, postal_code, country, phone, email, tax_id)
    VALUES ('Originale Test', 'Weg 2', 'Bonn', '53111', 'Deutschland', '02281234567', 'originale@example.invalid', 'DE987654321')`));
});

after(async () => {
  try {
    const cleanupWorkspace = workspaceContext => workspaceContext(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.audit_disabled','true',true), set_config('app.allow_history_purge','true',true)");
        for (const table of ['import_run_items', 'import_runs', 'migration_categories', 'migration_sessions', 'invoice_original_documents', 'euer_entry_history', 'euer_entries', 'invoice_history', 'invoices', 'job_entries', 'customers', 'company']) {
          await client.query(`DELETE FROM ${table}`);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
    await cleanupWorkspace(inWorkspace);
    await cleanupWorkspace(inOriginalsWorkspace);
    await query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
    await query('DELETE FROM workspaces WHERE id = $1', [foreignWorkspaceId]);
    await query('DELETE FROM workspaces WHERE id = $1', [originalsWorkspaceId]);
  } finally {
    await pool.end();
  }
});

const lessons = [
  ['2021-09-15', 5], ['2021-10-10', 10], ['2021-10-21', 10], ['2021-10-31', 10], ['2021-11-11', 10],
].map(([entryDate, unitPrice], index) => ({
  _rowNumber: index + 2, entryDate, customerName: 'Anna', quantity: 1, unitPrice, entryType: 'income', taxRate: 0, description: 'Unterricht',
}));

let lessonRun;
let invoiceRun;
let moneyRun;

test('Unterrichtsstunden werden als Einnahmen mit neuem Schüler übernommen und protokolliert', async () => {
  const preview = await inWorkspace(() => invoke('/:resource', 'post', { params: { resource: 'euerEntries' }, body: { rows: lessons, createMissingCustomers: true } }));
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.payload.dryRun, true);
  assert.equal(preview.payload.totals.income, 45);
  assert.equal(preview.payload.rows[0].values.date, '2021-09-15');
  assert.equal(preview.payload.rows[0].values.amount, 5);
  assert.equal(preview.payload.rows[0].values.description, 'Unterricht');
  assert.equal((await inWorkspace(() => query('SELECT COUNT(*)::int AS count FROM euer_entries'))).rows[0].count, 0, 'die Vorschau schreibt nichts');

  const result = await importRows('euerEntries', lessons, { createMissingCustomers: true, file: { name: 'Unterricht 2021.xlsx', headers: ['Datum', 'Schüler'] } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.summary.imported, 5);
  lessonRun = result.payload.runId;
  assert.ok(lessonRun);

  const customers = (await inWorkspace(() => query('SELECT id, customer_number, name FROM customers'))).rows;
  assert.deepEqual(customers.map(row => [row.customer_number, row.name]), [['0001', 'Anna']]);
  const entries = (await inWorkspace(() => query("SELECT amount, customer_id, notes FROM euer_entries WHERE status = 'active' ORDER BY entry_date"))).rows;
  assert.equal(entries.length, 5);
  assert.ok(entries.every(row => row.customer_id === customers[0].id));
  assert.match(entries[0].notes, /Datenübernahme: Unterricht 2021\.xlsx, Zeile 2/);

  const again = await importRows('euerEntries', lessons, { createMissingCustomers: true });
  assert.equal(again.statusCode, 400, 'eine erneut importierte Datei enthält nur Duplikate');
});

test('übernommene Rechnungen werden ausgestellt, bezahlt bzw. offen angelegt und Einnahmen zugeordnet', async () => {
  const result = await importRows('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-2024-017', issueDate: '2024-03-01', customerName: 'Anna', total: 119, taxRate: 19, paidDate: '2024-03-10' },
    { _rowNumber: 3, invoiceNumber: 'ALT-2024-018', issueDate: '2024-03-02', customerName: 'Anna', total: 50, taxRate: 0 },
  ], { file: { name: 'Rechnungen.csv', headers: [] } });
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  invoiceRun = result.payload.runId;

  const invoices = (await inWorkspace(() => query("SELECT id, invoice_number, status, origin, total FROM invoices ORDER BY invoice_number"))).rows;
  assert.deepEqual(invoices.map(row => [row.invoice_number, row.status, row.origin, Number(row.total)]), [
    ['ALT-2024-017', 'paid', 'imported', 119],
    ['ALT-2024-018', 'overdue', 'imported', 50],
  ]);
  const paid = await inWorkspace(() => findInvoiceById(invoices[0].id));
  assert.equal(paid.paidAmount, 119);
  assert.equal(paid.origin, 'imported');
  assert.equal(paid.hasOriginalDocument, false);

  await assert.rejects(
    inWorkspace(() => query("UPDATE invoices SET notes = 'geändert' WHERE id = $1", [invoices[0].id])),
    /unveränderbar/,
    'übernommene Rechnungen sind wie ausgestellte Rechnungen geschützt',
  );

  const pdf = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
  const upload = await inWorkspace(() => invoke('/original-documents/:invoiceId', 'put', {
    params: { invoiceId: invoices[0].id },
    body: { name: 'ALT-2024-017.pdf', contentType: 'application/pdf', content: pdf },
  }));
  assert.equal(upload.statusCode, 200, JSON.stringify(upload.payload));
  assert.equal((await inWorkspace(() => findInvoiceById(invoices[0].id))).hasOriginalDocument, true);

  const money = await importRows('euerEntries', [
    { _rowNumber: 2, entryDate: '2024-03-15', entryType: 'income', customerName: 'Anna', amount: 50, description: 'Überweisung' },
  ], { file: { name: 'Kasse.csv', headers: [] } });
  assert.equal(money.statusCode, 200);
  moneyRun = money.payload.runId;
  assert.match(money.payload.rows[0].message, /Zahlung zu Rechnung ALT-2024-018/);
  const status = (await inWorkspace(() => query("SELECT status FROM invoices WHERE invoice_number = 'ALT-2024-018'"))).rows[0].status;
  assert.equal(status, 'paid');
});

test('Originale lassen sich bei offener Umzugssitzung ersetzen und entfernen, nach Abschluss nicht mehr; Workspace-Zugriff bleibt isoliert', async () => {
  const importOriginals = (resource, rows, extra = {}) => inOriginalsWorkspace(() => invoke('/:resource', 'post', {
    auth: originalsAuth,
    params: { resource },
    body: { rows, dryRun: false, ...extra },
  }));
  const invokeOriginals = (path, method, req) => inOriginalsWorkspace(() => invoke(path, method, { auth: originalsAuth, ...req }));
  const invokeForeign = (path, method, req) => inForeignWorkspace(() => invoke(path, method, {
    auth: { role: 'owner', workspaceId: foreignWorkspaceId }, ...req,
  }));
  const imported = await importOriginals('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-2024-077', issueDate: '2024-03-03', customerName: 'Anna', total: 25, taxRate: 0 },
  ], { createMissingCustomers: true });
  assert.equal(imported.statusCode, 200);
  const invoiceId = (await inOriginalsWorkspace(() => query("SELECT id FROM invoices WHERE invoice_number = 'ALT-2024-077'"))).rows[0].id;
  assert.equal((await invokeOriginals('/runs/:id/confirm', 'post', { params: { id: imported.payload.runId } })).statusCode, 200);
  const sessionId = (await inOriginalsWorkspace(() => query(
    'INSERT INTO migration_sessions (workspace_id, started_by) VALUES ($1, $2) RETURNING id', [originalsWorkspaceId, null],
  ))).rows[0].id;
  const firstPdf = Buffer.from('%PDF-1.4\nOriginal A\n%%EOF').toString('base64');
  const secondPdf = Buffer.from('%PDF-1.4\nOriginal B\n%%EOF').toString('base64');
  const upload = data => invokeOriginals('/original-documents/:invoiceId', 'put', {
    params: { invoiceId }, body: { name: 'original.pdf', contentType: 'application/pdf', content: data },
  });
  const remove = () => invokeOriginals('/original-documents/:invoiceId', 'delete', { params: { invoiceId } });

  assert.equal((await upload(firstPdf)).statusCode, 200);
  assert.equal((await upload(secondPdf)).statusCode, 200, 'offene Sitzung erlaubt Ersetzen auch nach Bestätigung des Importlaufs');
  const foreignRead = await invokeForeign('/original-documents/:invoiceId', 'get', { params: { invoiceId } });
  assert.equal(foreignRead.statusCode, 404, 'fremder Workspace sieht das Original nicht');
  const foreignDelete = await invokeForeign('/original-documents/:invoiceId', 'delete', { params: { invoiceId } });
  assert.equal(foreignDelete.statusCode, 404, 'fremder Workspace kann das Original nicht ändern');
  assert.equal((await remove()).statusCode, 200);
  assert.equal((await upload(secondPdf)).statusCode, 200);

  await inOriginalsWorkspace(() => query("UPDATE migration_sessions SET status = 'completed', completed_at = NOW() WHERE id = $1", [sessionId]));
  assert.equal((await inOriginalsWorkspace(() => findInvoiceById(invoiceId))).canReplaceOriginal, false);
  assert.equal((await upload(firstPdf)).statusCode, 409, 'vorhandenes Original bleibt nach Abschluss gesperrt');
  assert.equal((await remove()).statusCode, 409, 'Entfernen bleibt nach Abschluss gesperrt');
});

test('Rückgängigmachen ist blockiert, solange spätere Importe darauf aufbauen, und funktioniert rückwärts', async () => {
  const blocked = await revert(invoiceRun);
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.payload.error, /ALT-2024-018/);

  assert.equal((await revert(moneyRun)).statusCode, 200);
  assert.equal((await inWorkspace(() => query("SELECT status FROM invoices WHERE invoice_number = 'ALT-2024-018'"))).rows[0].status, 'overdue');

  const invoiceRevert = await revert(invoiceRun);
  assert.equal(invoiceRevert.statusCode, 200, JSON.stringify(invoiceRevert.payload));
  assert.equal((await inWorkspace(() => query('SELECT COUNT(*)::int AS count FROM invoices'))).rows[0].count, 0);
  assert.equal((await inWorkspace(() => query('SELECT COUNT(*)::int AS count FROM invoice_original_documents'))).rows[0].count, 0);
  const history = (await inWorkspace(() => query("SELECT COUNT(*)::int AS count FROM invoice_history WHERE action = 'deleted' AND record_type = 'invoice'"))).rows[0].count;
  assert.equal(history, 2, 'das Entfernen bleibt in der Rechnungshistorie nachvollziehbar');

  assert.equal((await revert(lessonRun)).statusCode, 200);
  assert.equal((await inWorkspace(() => query('SELECT COUNT(*)::int AS count FROM customers'))).rows[0].count, 0);
  const voided = (await inWorkspace(() => query("SELECT COUNT(*)::int AS count FROM euer_entries WHERE status = 'voided' AND correction_reason = 'Import rückgängig gemacht'"))).rows[0].count;
  assert.equal(voided, 7, '5 Unterrichtsstunden und 2 Rechnungszahlungen');

  const again = await revert(lessonRun);
  assert.equal(again.statusCode, 409, 'ein Lauf wird nur einmal rückgängig gemacht');
});

test('ohne ausdrückliche Freigabe löscht niemand eine übernommene Rechnung', async () => {
  const result = await importRows('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-2024-099', issueDate: '2024-04-01', customerName: 'Berta', total: 10, taxRate: 0 },
  ], { createMissingCustomers: true });
  assert.equal(result.statusCode, 200);
  await assert.rejects(
    inWorkspace(() => query("DELETE FROM invoices WHERE invoice_number = 'ALT-2024-099'")),
    /können nicht gelöscht werden/,
  );
  const confirm = await inWorkspace(() => invoke('/runs/:id/confirm', 'post', { params: { id: result.payload.runId } }));
  assert.equal(confirm.statusCode, 200);
  const late = await revert(result.payload.runId);
  assert.equal(late.statusCode, 409);
  assert.match(late.payload.error, /abgeschlossen/);
});

test('Zahlungsdienstleister: Vorschau, getrennte Buchungen, sichere Wiederholung und Änderung', async () => {
  const row = { id: 'py_testABC123', 'Created date (UTC)': '2026-04-04 23:30:00', Amount: '7,00', 'Amount Refunded': '0,00', Currency: 'eur', Captured: 'true', 'Converted Amount': '7,00', 'Converted Amount Refunded': '0,00', 'Converted Currency': 'eur', Fee: '0,71', 'Refunded date (UTC)': '', Status: 'Paid', 'Taxes On Fee': '0,00' };
  const body = { provider: 'stripe', rows: [row], accountKey: 'Stripe Geschäftskonto', incomeTaxRate: 19, feeTaxRate: 0 };
  const call = (extra = {}) => inWorkspace(() => invoke('/payment-providers', 'post', { body: { ...body, ...extra } }));
  const forbidden = await inWorkspace(() => invoke('/payment-providers', 'post', { auth: { role: 'viewer', workspaceId }, body }));
  assert.equal(forbidden.statusCode, 403);
  const preview = await call();
  assert.equal(preview.statusCode, 200, JSON.stringify(preview.payload));
  assert.equal(preview.payload.rows[0].date, '2026-04-05');
  assert.equal(preview.payload.summary.valid, 1);
  const stale = await call({ dryRun: false, previewDigest: 'veraltet' });
  assert.equal(stale.statusCode, 409);
  const result = await call({ dryRun: false, previewDigest: preview.payload.previewDigest });
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  const entries = (await inWorkspace(() => query("SELECT id, entry_type, amount, external_reference FROM euer_entries WHERE external_reference LIKE 'psp:v1:stripe:py_testABC123:%' ORDER BY entry_type"))).rows;
  assert.deepEqual(entries.map(item => [item.entry_type, Number(item.amount)]), [['expense', 0.71], ['income', 7]]);
  const editHandler = euerEntriesRouter.stack.find(layer => layer.route?.path === '/:id' && layer.route.methods.put).route.stack[0].handle;
  const edit = await inWorkspace(() => new Promise((resolve, reject) => {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { resolve({ statusCode: this.statusCode, payload }); } };
    Promise.resolve(editHandler({ auth, params: { id: entries[0].id }, body: { externalReference: null } }, response, reject)).catch(reject);
  }));
  assert.equal(edit.statusCode, 409);
  const foreign = await inForeignWorkspace(() => invoke('/payment-providers', 'post', { auth: { role: 'owner', workspaceId: foreignWorkspaceId }, body }));
  assert.equal(foreign.payload.summary.valid, 1, 'fremde Workspaces sehen die Referenz nicht');
  const repeat = await call({ accountKey: 'Andere Bezeichnung' });
  assert.equal(repeat.payload.summary.duplicate, 1);
  const changed = await call({ rows: [{ ...row, Fee: '0,72' }] });
  assert.equal(changed.payload.summary.errors, 1);
  const declined = await call({ rows: [{ ...row, Status: 'Failed' }] });
  assert.equal(declined.payload.summary.errors, 1);
  const failedImport = await call({ rows: [{ ...row, Fee: '0,72' }], dryRun: false, previewDigest: changed.payload.previewDigest });
  assert.equal(failedImport.statusCode, 400);

  // Nach „Rückgängig“ lässt sich dieselbe Zahlung erneut (z. B. mit korrigiertem Steuersatz) importieren.
  assert.equal((await revert(result.payload.runId)).statusCode, 200);
  const corrected = await call({ incomeTaxRate: 7 });
  assert.equal(corrected.payload.summary.valid, 1, JSON.stringify(corrected.payload.rows));
  const reimport = await call({ incomeTaxRate: 7, dryRun: false, previewDigest: corrected.payload.previewDigest });
  assert.equal(reimport.statusCode, 200, JSON.stringify(reimport.payload));
  const states = (await inWorkspace(() => query("SELECT entry_type, status, tax_rate FROM euer_entries WHERE external_reference = 'psp:v1:stripe:py_testABC123:income' ORDER BY status"))).rows;
  assert.deepEqual(states.map(item => [item.status, Number(item.tax_rate)]), [['active', 7], ['voided', 19]]);
});
