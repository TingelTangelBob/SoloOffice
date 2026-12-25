import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import express from 'express';

import { query } from '../../database.js';
import shopApiRouter from '../../routes/shopApi.js';
import { createInvoice } from '../../services/invoiceService.js';
import { deleteNumberSeries, listNumberSeries, saveNumberSeries } from '../../services/numberSeries.js';
import { createConnection, deleteConnection, listConnections, renewKey, saveShopSecret, setPaused } from '../../services/shopConnections.js';
import { deliverPendingMails, runShopMaintenance, sendAgain } from '../../services/shopMail.js';
import { creditRest, dismiss, findOrder, invoiceNow, listOrders, receiveOrder, receiveRefund, reopen } from '../../services/shopOrders.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Shop-Tests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}
process.env.ENCRYPTION_KEY ||= randomBytes(32).toString('hex');

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const inA = work => runWithRequestContext({ workspaceId: workspaceA, userId: null }, work);
const inB = work => runWithRequestContext({ workspaceId: workspaceB, userId: null }, work);
const status = code => error => { assert.equal(error.statusCode, code, error.message); return true; };
const customer = (extra = {}) => ({ externalId: 'k-1', name: 'Erika Berger', email: 'erika@example.invalid', address: 'Weg 1', postalCode: '50667', city: 'Köln', country: 'DE', ...extra });
const order = (externalId, extra = {}) => ({
  externalId, orderNumber: `#${externalId}`, orderedOn: '2026-12-01', paidOn: '2026-12-01', customer: customer(),
  lines: [{ description: 'Lampe', quantity: 2, totalCents: 4990, taxRate: 19 }, { description: 'Versand', quantity: 1, totalCents: 490, taxRate: 19 }], totalCents: 5480, ...extra,
});
const invoiceOf = async id => (await query('SELECT * FROM invoices WHERE id = $1', [id])).rows[0];
const rowOf = async id => (await query('SELECT id, kind, name, status, invoice_trigger, payment_source, send_mail, number_series_id FROM shop_connections WHERE id = $1', [id])).rows[0];

let series;
let api;
let direct;
let woo;
let server;
let base;

before(async () => {
  for (const id of [workspaceA, workspaceB]) {
    await query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [id, `Shop ${id}`, `shop-${id}`]);
    await runWithRequestContext({ workspaceId: id }, async () => {
      await query(`INSERT INTO company (name,address,city,postal_code,country,phone,email,tax_id,bank_account)
        VALUES ('Werkstatt Übermut','Weg 2','Köln','50667','Deutschland','0123','test@example.invalid','DE123456789','DE02120300000000202051')`);
      await query("INSERT INTO workspace_extensions (workspace_id, extension_id, enabled) VALUES ($1, 'shop', TRUE)", [id]);
    });
  }
  await inA(async () => {
    series = await saveNumberSeries({ name: 'Shop', invoicePattern: 'SHOP-{YYYY}-{NNN}', creditNotePattern: 'SHOPGS-{YYYY}-{NNN}' });
    api = await createConnection({ name: 'Medusa', kind: 'api', system: 'medusa', numberSeriesId: series.id, sendMail: true });
    direct = await createConnection({ name: 'Direkt', kind: 'api', trigger: 'paid', paymentSource: 'shop' });
    woo = await createConnection({ name: 'Woo', kind: 'woocommerce', trigger: 'shipped' });
  });
  const app = express();
  app.use('/api/shop/v1', shopApiRouter);
  server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await cleanupFinanceWorkspaces([workspaceA, workspaceB]); });

const call = async (path, { key, method = 'GET', body, headers = {} } = {}) => {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};

test('Nummernkreise: eigene Zählung, keine doppelten Muster, benutzte bleiben', () => inA(async () => {
  await assert.rejects(saveNumberSeries({ name: 'Zwei', invoicePattern: 'RE-{YYYY}-{NNNN}', creditNotePattern: 'X-{NNN}' }), status(409));
  await assert.rejects(saveNumberSeries({ name: 'Zwei', invoicePattern: 'shop-{YYYY}-{NNN}', creditNotePattern: 'X-{NNN}' }), status(409));
  await assert.rejects(deleteNumberSeries(series.id), status(409));
  assert.equal((await listNumberSeries()).length, 1);
}));

test('Versand löst genau eine Rechnung aus, auch bei gleichzeitigen Meldungen', () => inA(async () => {
  const connection = await rowOf(api.connection.id);
  const waiting = await receiveOrder(connection, order('1'));
  assert.equal(waiting.state, 'open');
  assert.equal(waiting.invoiceId, null);
  await Promise.all([1, 2, 3].map(() => receiveOrder(connection, order('1', { shippedOn: '2026-12-03' }))));
  const done = await findOrder(connection.id, '1');
  assert.equal(done.state, 'invoiced');
  const { rows } = await query("SELECT id FROM invoices WHERE notes LIKE '%Bestellung #1 %'");
  assert.equal(rows.length, 1);
  const invoice = await invoiceOf(done.invoiceId);
  assert.match(invoice.invoice_number, /^SHOP-\d{4}-001$/);
  assert.equal(Math.round(Number(invoice.total) * 100), 5480);
  assert.equal(invoice.service_date.toISOString().slice(0, 10), '2026-12-03');
  assert.equal(invoice.prepaid_on.toISOString().slice(0, 10), '2026-12-01');
  // Zahlungen kommen aus dem Import: bezahlt, aber keine Buchung.
  assert.equal(invoice.status, 'paid');
  assert.equal((await query('SELECT 1 FROM euer_entries WHERE source_id = $1', [invoice.id])).rows.length, 0);
  const second = await receiveOrder(connection, order('2', { shippedOn: '2026-12-03' }));
  assert.match(second.invoiceNumber, /-002$/);
  assert.equal(second.customerId, done.customerId, 'Derselbe Shop-Kunde bleibt ein Kunde.');
  const guest = await receiveOrder(connection, order('3', { shippedOn: '2026-12-03', customer: customer({ externalId: null }) }));
  assert.notEqual(guest.customerId, done.customerId, 'Gäste werden nie über die E-Mail zugeordnet.');
}));

test('Zahlung direkt aus dem Shop wird einmal in der EÜR gebucht', () => inA(async () => {
  const connection = await rowOf(direct.connection.id);
  const done = await receiveOrder(connection, order('d1'));
  await receiveOrder(connection, order('d1', { shippedOn: '2026-12-05' }));
  assert.match(done.invoiceNumber, /^RE-/);
  const { rows } = await query("SELECT amount, entry_date::text AS day FROM euer_entries WHERE source_id = $1 AND status = 'active'", [done.invoiceId]);
  assert.deepEqual(rows.map(row => [Number(row.amount), row.day]), [[54.8, '2026-12-01']]);
  assert.equal((await invoiceOf(done.invoiceId)).status, 'paid');
}));

test('Kauf auf Rechnung: erst offen, später bezahlt', () => inA(async () => {
  const connection = await rowOf(api.connection.id);
  const open = await receiveOrder(connection, order('rk', { paidOn: null, shippedOn: '2026-12-03' }));
  assert.equal((await invoiceOf(open.invoiceId)).status, 'sent');
  await receiveOrder(connection, order('rk', { shippedOn: '2026-12-03', paidOn: '2026-12-20' }));
  assert.equal((await invoiceOf(open.invoiceId)).status, 'paid');
}));

test('Erstattung: Gutschrift, keine doppelte, nie mehr als die Rechnung', () => inA(async () => {
  const connection = await rowOf(api.connection.id);
  const refund = { externalId: 'r1', totalCents: 1000, refundedOn: '2026-12-10', reason: 'Kratzer' };
  const first = await receiveRefund(connection, '1', refund);
  await receiveRefund(connection, '1', refund);
  assert.equal(first.refunds[0].state, 'credited');
  const note = await invoiceOf(first.refunds[0].creditNoteId);
  assert.equal(note.document_type, 'credit_note');
  assert.equal(note.reference_invoice_id, first.invoiceId);
  assert.match(note.invoice_number, /^SHOPGS-/);
  assert.equal(Math.round(Number(note.total) * 100), -1000);
  await assert.rejects(receiveRefund(connection, '1', { ...refund, totalCents: 900 }), status(409));
  const tooMuch = await receiveRefund(connection, '1', { externalId: 'r2', totalCents: 5000 });
  assert.equal(tooMuch.refunds.find(item => item.externalId === 'r2').problem.code, 'refund_exceeds');
  const rest = await creditRest(tooMuch.id, { reason: 'Storno' });
  assert.equal(rest.refunds.filter(item => item.state === 'credited').reduce((sum, item) => sum + item.totalCents, 0), 5480);
  await assert.rejects(creditRest(tooMuch.id), status(409));
}));

test('Probleme bleiben sichtbar und lassen sich lösen', () => inA(async () => {
  const connection = await rowOf(api.connection.id);
  const abroad = await receiveOrder(connection, order('at', { shippedOn: '2026-12-03', customer: customer({ externalId: 'k-at', country: 'AT' }) }));
  assert.equal(abroad.problem.code, 'foreign_country');
  assert.equal((await invoiceNow(abroad.id, { confirmed: true })).state, 'invoiced');
  const free = await receiveOrder(connection, order('frei', { lines: [{ description: 'Muster', totalCents: 0, taxRate: 19 }], totalCents: 0 }));
  assert.equal(free.problem.code, 'zero_total');
  assert.equal((await dismiss(free.id)).state, 'dismissed');
  assert.equal((await reopen(free.id)).state, 'open');
  const cancelled = await receiveOrder(connection, order('storno', { cancelled: true }));
  assert.equal(cancelled.state, 'cancelled');
  await assert.rejects(receiveOrder(connection, order('2', { totalCents: 100, lines: [{ description: 'Anders', totalCents: 100, taxRate: 19 }] }), { strict: true }), status(409));
  const late = await receiveOrder(connection, order('2', { shippedOn: '2026-12-03', cancelled: true }));
  assert.equal(late.problem.code, 'cancelled_after_invoice');
  assert.equal((await dismiss(late.id)).problem, null);
  assert.equal((await receiveOrder(connection, order('2', { shippedOn: '2026-12-03', cancelled: true }))).problem, null, 'Abgehakte Hinweise kommen nicht wieder.');
  const unreadable = await receiveOrder(connection, order('kaputt', { totalCents: 1 }));
  assert.equal(unreadable.problem.code, 'unreadable');
  const list = await listOrders({ view: 'attention' });
  assert.ok(list.orders.some(item => item.externalId === 'kaputt'));
  assert.equal(list.counts.all, list.counts.attention + list.counts.waiting + (await listOrders({ view: 'done' })).orders.filter(item => !list.orders.some(other => other.id === item.id)).length);
}));

test('Mails: einmal, nie von selbst wiederholt, Fehler bleiben stehen', () => inA(async () => {
  const sent = [];
  const render = async () => ({ bytes: Buffer.from('%PDF') });
  await deliverPendingMails({ render, send: async (to, pdf, document) => { if (document.invoiceNumber.endsWith('-002')) throw new Error('Postfach voll'); sent.push(document.invoiceNumber); } });
  assert.ok(sent.length > 2);
  assert.equal(new Set(sent).size, sent.length);
  await deliverPendingMails({ render, send: async () => assert.fail('Nichts darf doppelt gehen.') });
  const failed = (await listOrders({ view: 'attention' })).orders.find(item => item.mailState === 'failed');
  assert.equal(failed.mailError, 'Postfach voll');
  await assert.rejects(sendAgain(failed.refunds[0]?.id || randomUUID()), status(404));
}));

test('Schnittstelle: Schlüssel, Idempotenz, Fehler und fremde Arbeitsbereiche', async () => {
  const { key } = api;
  assert.equal((await call('/api/shop/v1/connection', { key })).body.name, 'Medusa');
  assert.equal((await call('/api/shop/v1/connection')).status, 401);
  assert.equal((await call('/api/shop/v1/connection', { key: `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}` })).status, 401);
  // Ein Schlüssel gilt nur für seinen eigenen Arbeitsbereich.
  assert.equal((await call('/api/shop/v1/connection', { key: key.replace(workspaceA.replaceAll('-', ''), workspaceB.replaceAll('-', '')) })).status, 401);
  const put = body => call('/api/shop/v1/orders/api-1', { key, method: 'PUT', body });
  const body = order('api-1', { shippedOn: '2026-12-03' });
  const first = await put(body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.state, 'invoiced');
  assert.deepEqual((await put(body)).body, first.body);
  assert.equal((await put({ ...body, totalCents: 1 })).status, 422);
  assert.equal((await put({ ...body, totalCents: 5490, lines: [{ description: 'X', totalCents: 5490, taxRate: 19 }] })).body.error.code, 'ORDER_ALREADY_INVOICED');
  assert.equal((await put('{kaputt')).body.error.code, 'PAYLOAD_INVALID');
  assert.equal((await call('/api/shop/v1/orders/nie', { key })).status, 404);
  assert.equal((await call('/api/shop/v1/gibtsnicht', { key })).status, 404);
  const pdf = await call(first.body.invoice.pdf, { key });
  assert.equal(pdf.status, 200);
  assert.match(pdf.body, /^%PDF/);
  // Andere Verbindungen im selben Arbeitsbereich sehen die Bestellung nicht.
  assert.equal((await call('/api/shop/v1/orders/api-1', { key: direct.key })).status, 404);
  assert.ok((await call('/api/shop/v1/orders', { key: direct.key })).body.orders.every(item => item.externalId === 'd1'));
  const renewed = await inA(() => renewKey(api.connection.id));
  assert.equal((await call('/api/shop/v1/connection', { key })).status, 401);
  api.key = renewed.key;
});

test('Webhooks: Signatur, Testaufruf und ausgeschaltete Erweiterung', async () => {
  const path = `/api/shop/v1/hooks/${workspaceA}/${woo.connection.id}`;
  const payload = JSON.stringify({
    id: 55, number: '55', status: 'completed', currency: 'EUR', date_created: '2026-12-01T10:00:00', date_paid: '2026-12-01T10:00:00', date_completed: '2026-12-02T10:00:00', total: '11.90', customer_id: 0,
    billing: { first_name: 'Paul', last_name: 'Sommer', address_1: 'Weg 3', city: 'Köln', postcode: '50667', country: 'DE' }, line_items: [{ name: 'Haken', quantity: 1, total: '10.00', total_tax: '1.90', taxes: [] }],
  });
  const send = (body, signature, topic = 'order.updated') => call(path, { method: 'POST', body, headers: { 'x-wc-webhook-topic': topic, ...(signature ? { 'x-wc-webhook-signature': signature } : {}) } });
  const sign = (body, secret = woo.key) => createHmac('sha256', secret).update(body).digest('base64');
  assert.equal((await call(path, { method: 'POST', body: 'webhook_id=7', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 200);
  assert.equal((await send(payload)).status, 401);
  assert.equal((await send(payload, sign(payload, 'falsch'))).status, 401);
  const accepted = await send(payload, sign(payload));
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal((await inA(() => findOrder(woo.connection.id, '55'))).state, 'invoiced');
  await inA(() => query("UPDATE workspace_extensions SET enabled = FALSE WHERE extension_id = 'shop'"));
  try {
    const next = payload.replace('"id":55', '"id":56');
    assert.equal((await send(next, sign(next))).status, 403);
    // Für eine vorhandene Rechnung muss die Gutschrift trotzdem möglich bleiben.
    const refund = await call('/api/shop/v1/orders/api-1/refunds', { key: api.key, method: 'POST', body: { externalId: 'spät', totalCents: 500 } });
    assert.equal(refund.body.refunds[0].state, 'credited', JSON.stringify(refund.body));
  } finally { await inA(() => query("UPDATE workspace_extensions SET enabled = TRUE WHERE extension_id = 'shop'")); }
});

test('Shopify: eigener Signaturschlüssel, Test wird nicht gespeichert', async () => {
  const { connection, key } = await inA(() => createConnection({ name: 'Shopify', kind: 'shopify' }));
  assert.equal(key, null);
  assert.equal(connection.status, 'setup');
  const secret = randomBytes(32).toString('hex');
  await inA(() => assert.rejects(saveShopSecret(connection.id, 'kurz'), status(400)));
  await inA(() => saveShopSecret(connection.id, secret));
  const body = JSON.stringify({ id: 1, line_items: [], total_price: '0.00' });
  const response = await call(connection.hookPath, { method: 'POST', body, headers: { 'x-shopify-topic': 'orders/paid', 'x-shopify-test': 'true', 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(body).digest('base64') } });
  assert.deepEqual([response.status, response.body.test], [200, true]);
  const listed = (await inA(() => listConnections())).find(item => item.id === connection.id);
  assert.ok(listed.lastEventAt);
  assert.ok(!JSON.stringify(listed).includes(secret));
  await inA(() => deleteConnection(connection.id));
  await inA(() => assert.rejects(deleteConnection(woo.connection.id), status(409)));
});

test('Angehalten heißt: annehmen, aber nichts von selbst berechnen', () => inA(async () => {
  await setPaused(api.connection.id, true);
  const waiting = await receiveOrder(await rowOf(api.connection.id), order('pause', { shippedOn: '2026-12-03' }));
  assert.equal(waiting.state, 'open');
  await setPaused(api.connection.id, false);
  await runShopMaintenance();
  assert.equal((await findOrder(api.connection.id, 'pause')).state, 'invoiced');
}));

test('Nach 90 Tagen verschwinden Kundendaten aus erledigten Bestellungen', () => inA(async () => {
  await query("UPDATE shop_orders SET updated_at = NOW() - INTERVAL '91 days' WHERE external_id = '3'");
  await runShopMaintenance();
  const old = await findOrder(api.connection.id, '3');
  assert.equal(old.customer.name, '');
  assert.equal(old.customer.email, undefined);
  assert.ok(old.invoiceNumber);
}));

test('Arbeitsbereiche sehen nichts voneinander', () => inB(async () => {
  assert.equal((await listConnections()).length, 0);
  assert.equal((await listOrders()).counts.all, 0);
  assert.equal((await listNumberSeries()).length, 0);
}));

test('Normale Rechnungen zählen in ihrem eigenen Kreis weiter', () => inA(async () => {
  const { rows } = await query("INSERT INTO customers (customer_number,name,address,city,postal_code,country) VALUES ('H-1','Hand','Weg 1','Köln','50667','Deutschland') RETURNING id");
  const data = { customerId: rows[0].id, issueDate: '2026-12-20', dueDate: '2026-12-30', items: [{ description: 'Arbeit', quantity: 1, unitPrice: 10, taxRate: 19, order: 1 }] };
  assert.match((await createInvoice(data)).invoiceNumber, /^RE-2026-/);
  assert.match((await createInvoice({ ...data, numberSeriesId: series.id })).invoiceNumber, /^SHOP-2026-/);
}));
