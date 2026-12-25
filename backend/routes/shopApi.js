import express from 'express';
import { persistentRateLimit } from '../middleware/rateLimit.js';
import { fromShopify, fromWooCommerce } from '../shared/shop/index.js';
import { renderStoredInvoicePdf } from '../services/invoicePdfService.js';
import { authenticateHook, authenticateKey, noteEvent, shopAccess } from '../services/shopConnections.js';
import { kickMails } from '../services/shopMail.js';
import { findOrder, listOrders, receiveOrder, receiveRefund } from '../services/shopOrders.js';
import logger from '../utils/logger.js';

/**
 * Öffentliche Schnittstelle für Shops (SO-113), beschrieben in docs/shop-schnittstelle.md.
 * Sie liegt vor CORS, CSRF und JSON-Parser: keine Sitzung, keine Cookies, dafür je
 * Verbindung ein Schlüssel oder eine Signatur über den unveränderten Rohtext.
 */
const router = express.Router();
const LIMIT = '1mb';
const failure = (status, code, message) => Object.assign(new Error(message), { statusCode: status, code });

const byAddress = persistentRateLimit({ name: 'shop-ip', windowMs: 60_000, max: Number(process.env.SHOP_API_IP_LIMIT || 600), keyGenerator: req => req.ip });
const byConnection = persistentRateLimit({ name: 'shop-connection', windowMs: 60_000, max: Number(process.env.SHOP_API_LIMIT || 300), keyGenerator: req => req.shop.connection.id });
const limited = (req, res) => new Promise((resolve, reject) => {
  // Bei zu vielen Anfragen antwortet die Bremse selbst und ruft next() nicht auf.
  res.once('finish', () => resolve(false));
  byConnection(req, res, error => error ? reject(error) : resolve(true));
});

/** Führt die Anfrage im Workspace der Verbindung aus und übersetzt Fehler in Antworten. */
const handler = (authenticate, work) => async (req, res) => {
  try {
    await authenticate(req, async shop => {
      req.shop = shop;
      if (!await limited(req, res)) return;
      const result = await work(req, res);
      if (!res.headersSent) res.json(result);
    });
  } catch (error) {
    if (res.headersSent) return;
    const known = error.statusCode >= 400 && error.statusCode < 500;
    if (!known) logger.error('Shop-Schnittstelle: Anfrage fehlgeschlagen', { path: req.route?.path, error: error.message });
    res.status(known ? error.statusCode : 500).json({ error: { code: error.code || (known ? 'BAD_REQUEST' : 'INTERNAL'), message: known ? error.message : 'Verarbeitung fehlgeschlagen. Bitte später erneut senden.' } });
  }
};
const api = work => handler((req, run) => authenticateKey(req.get('authorization'), run), work);

const publicView = order => ({
  externalId: order.externalId, orderNumber: order.orderNumber, state: order.state, totalCents: order.totalCents, problem: order.problem ? { code: order.problem.code, message: order.problem.message } : null,
  invoice: order.invoiceId ? { number: order.invoiceNumber, issuedOn: order.invoicedOn, pdf: `/api/shop/v1/orders/${encodeURIComponent(order.externalId)}/invoice.pdf` } : null,
  refunds: order.refunds.map(refund => ({
    externalId: refund.externalId, state: refund.state, totalCents: refund.totalCents, problem: refund.problem,
    creditNote: refund.creditNoteId ? { number: refund.creditNoteNumber, pdf: `/api/shop/v1/orders/${encodeURIComponent(order.externalId)}/refunds/${encodeURIComponent(refund.externalId)}/credit-note.pdf` } : null,
  })),
});
const known = async req => await findOrder(req.shop.connection.id, req.params.externalId) || (() => { throw failure(404, 'ORDER_NOT_FOUND', 'Diese Bestellung kennt SoloOffice nicht.'); })();
async function requireAccess(req) {
  const access = await shopAccess(req.shop.workspaceId);
  if (!access.allowed) throw failure(403, access.suspended ? 'WORKSPACE_SUSPENDED' : 'EXTENSION_REQUIRED', access.message);
}
const sendPdf = async (res, documentId) => {
  const pdf = await renderStoredInvoicePdf(documentId);
  res.set({ 'Content-Type': pdf.contentType, 'Content-Disposition': `attachment; filename="${pdf.fileName.replace(/[^\w.-]/g, '_')}"`, 'Cache-Control': 'no-store' });
  res.send(pdf.bytes);
};

router.use(byAddress);

router.post('/hooks/:workspaceId/:connectionId', express.raw({ type: () => true, limit: LIMIT }), handler((req, run) => {
  req.rawText = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  return authenticateHook({ ...req.params, body: req.rawText, signature: req.get('x-wc-webhook-signature') || req.get('x-shopify-hmac-sha256') }, run);
}, async req => {
  const { connection, workspaceId, ping } = req.shop;
  // WooCommerce prüft die Adresse beim Speichern mit einer Anfrage ohne Signatur.
  if (ping) return { received: true };
  let payload;
  try { payload = JSON.parse(req.rawText.toString('utf8')); } catch { throw failure(400, 'PAYLOAD_INVALID', 'Der Inhalt ist kein JSON.'); }
  const shopify = connection.kind === 'shopify';
  if (shopify && req.get('x-shopify-test') === 'true') { await noteEvent(connection.id); return { received: true, test: true }; }
  const message = (shopify ? fromShopify : fromWooCommerce)(payload, { topic: req.get(shopify ? 'x-shopify-topic' : 'x-wc-webhook-topic') || '' });
  if (message.ignored) { await noteEvent(connection.id); return { received: true, ignored: message.ignored }; }

  const access = await shopAccess(workspaceId);
  if (access.suspended) throw failure(403, 'WORKSPACE_SUSPENDED', access.message);
  let note = null;
  if (message.order && access.allowed) await receiveOrder(connection, message.order);
  for (const refund of message.refunds || []) {
    try { await receiveRefund(connection, message.orderExternalId || message.order.externalId, refund, { mayInvoice: access.allowed }); } catch (error) {
      if (!error.statusCode) throw error;
      note = `Erstattung nicht übernommen: ${error.message}`;
    }
  }
  if (!access.allowed && message.order) { await noteEvent(connection.id, access.message); throw failure(403, 'EXTENSION_REQUIRED', access.message); }
  await noteEvent(connection.id, note);
  kickMails(workspaceId);
  return { received: true };
}));

router.get('/connection', api(async req => ({ name: req.shop.connection.name, trigger: req.shop.connection.status === 'active' ? req.shop.connection.invoice_trigger : 'manual', active: req.shop.connection.status === 'active', access: (await shopAccess(req.shop.workspaceId)).allowed })));

const json = express.json({ limit: LIMIT, type: () => true });
const receive = api(async req => {
  await requireAccess(req);
  if (req.params.externalId && req.body?.externalId && String(req.body.externalId) !== req.params.externalId) throw failure(422, 'PAYLOAD_INVALID', 'externalId in Adresse und Inhalt sind verschieden.');
  const order = await receiveOrder(req.shop.connection, { ...req.body, ...(req.params.externalId ? { externalId: req.params.externalId } : {}) }, { strict: true });
  await noteEvent(req.shop.connection.id);
  kickMails(req.shop.workspaceId);
  return publicView(order);
});
router.post('/orders', json, receive);
router.put('/orders/:externalId', json, receive);
router.get('/orders/:externalId', api(async req => publicView(await known(req))));
router.get('/orders', api(async req => {
  const { orders, more } = await listOrders({ page: req.query.page, view: req.query.view, connectionId: req.shop.connection.id });
  return { orders: orders.map(publicView), more };
}));
router.post('/orders/:externalId/refunds', json, api(async req => {
  const access = await shopAccess(req.shop.workspaceId);
  if (access.suspended) throw failure(403, 'WORKSPACE_SUSPENDED', access.message);
  const order = await receiveRefund(req.shop.connection, req.params.externalId, req.body, { mayInvoice: access.allowed });
  await noteEvent(req.shop.connection.id);
  kickMails(req.shop.workspaceId);
  return publicView(order);
}));
router.get('/orders/:externalId/invoice.pdf', api(async (req, res) => {
  const order = await known(req);
  if (!order.invoiceId) throw failure(404, 'INVOICE_NOT_FOUND', 'Zu dieser Bestellung gibt es noch keine Rechnung.');
  await sendPdf(res, order.invoiceId);
}));
router.get('/orders/:externalId/refunds/:refundId/credit-note.pdf', api(async (req, res) => {
  const refund = (await known(req)).refunds.find(entry => entry.externalId === req.params.refundId);
  if (!refund?.creditNoteId) throw failure(404, 'CREDIT_NOTE_NOT_FOUND', 'Zu dieser Erstattung gibt es noch keine Gutschrift.');
  await sendPdf(res, refund.creditNoteId);
}));

router.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Diese Adresse gibt es nicht.' } }));
router.use((error, req, res, next) => {
  const status = error.statusCode || error.status || 500;
  res.status(status < 500 ? status : 500).json({ error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'PAYLOAD_INVALID', message: status === 413 ? 'Der Inhalt ist zu groß.' : 'Der Inhalt ist kein gültiges JSON.' } });
});

export default router;
