import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { query } from '../database.js';
import { isExtensionEnabled } from '../middleware/extensions.js';
import { getExtensionDefinition } from '../shared/extensions.js';
import { SHOP_ID, validateShopConnection } from '../shared/shop/index.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import { getRequestContext, runWithRequestContext } from '../utils/requestContext.js';
import { decryptSecret, encryptSecret, isEncryptionConfigured } from '../utils/secretBox.js';
import { extensionAccessService } from './extensionAccess.js';

const fail = (message, statusCode = 400, code) => { throw Object.assign(invoiceError(message, statusCode), code ? { code } : {}); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const sameText = (a, b) => { const left = Buffer.from(a); const right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); };
const compact = id => id.replaceAll('-', '');
const expand = hex => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

const SELECT = `SELECT id, name, kind, system, status, key_hint AS "keyHint", invoice_trigger AS trigger, payment_source AS "paymentSource", send_mail AS "sendMail",
  number_series_id AS "numberSeriesId", last_event_at AS "lastEventAt", last_error AS "lastError", last_error_at AS "lastErrorAt", created_at AS "createdAt",
  (SELECT COUNT(*)::int FROM shop_orders o WHERE o.connection_id = shop_connections.id) AS "orderCount" FROM shop_connections`;

/** Pfad für den Webhook. Die Adresse davor kennt nur der Browser des Nutzers. */
const hookPath = id => `/api/shop/v1/hooks/${getRequestContext().workspaceId}/${id}`;
const view = row => ({ ...row, hookPath: row.kind === 'api' ? null : hookPath(row.id) });

export async function listConnections() {
  return (await query(`${SELECT} ORDER BY lower(name)`)).rows.map(view);
}
async function one(id) {
  const row = SHOP_ID.test(String(id)) ? (await query(`${SELECT} WHERE id = $1`, [id])).rows[0] : null;
  return row ? view(row) : fail('Die Verbindung wurde nicht gefunden.', 404);
}
const needEncryption = () => { if (!isEncryptionConfigured()) fail('Auf diesem Server fehlt der ENCRYPTION_KEY. Ohne ihn lassen sich Schlüssel nicht sicher speichern.', 409); };
async function checkSeries(id) {
  if (id && !(await query('SELECT 1 FROM number_series WHERE id = $1', [id])).rows.length) fail('Der Nummernkreis wurde nicht gefunden.');
}

/** Neuer Zugang. Der Klartext verlässt den Server genau einmal, in dieser Antwort. */
async function issueKey(connection) {
  if (connection.kind === 'shopify') fail('Bei Shopify kommt der Schlüssel aus dem Shop.');
  const secret = randomBytes(32).toString('base64url');
  if (connection.kind === 'woocommerce') {
    needEncryption();
    await query("UPDATE shop_connections SET secret_encrypted = $2, key_hint = $3, status = 'active', last_error = NULL WHERE id = $1", [connection.id, encryptSecret(secret), secret.slice(-4)]);
    return secret;
  }
  const key = `soshop_${compact(getRequestContext().workspaceId)}_${compact(connection.id)}_${secret}`;
  await query("UPDATE shop_connections SET key_hash = $2, key_hint = $3, status = 'active', last_error = NULL WHERE id = $1", [connection.id, sha256(key), key.slice(-4)]);
  return key;
}

export async function createConnection(input) {
  const { data, error } = validateShopConnection(input, { create: true });
  if (error) fail(error);
  if (data.kind !== 'api') needEncryption();
  await checkSeries(data.numberSeriesId);
  const { rows } = await query(`INSERT INTO shop_connections (name, kind, system, status, invoice_trigger, payment_source, send_mail, number_series_id)
    VALUES ($1, $2, $3, 'setup', $4, $5, $6, $7) RETURNING id, kind`, [data.name, data.kind, data.system, data.trigger, data.paymentSource, data.sendMail, data.numberSeriesId]);
  const key = data.kind === 'shopify' ? null : await issueKey(rows[0]);
  return { connection: await one(rows[0].id), key };
}

export async function updateConnection(id, input) {
  await one(id);
  const { data, error } = validateShopConnection(input);
  if (error) fail(error);
  await checkSeries(data.numberSeriesId);
  await query('UPDATE shop_connections SET name = $2, invoice_trigger = $3, payment_source = $4, send_mail = $5, number_series_id = $6 WHERE id = $1',
    [id, data.name, data.trigger, data.paymentSource, data.sendMail, data.numberSeriesId]);
  return one(id);
}

export async function renewKey(id) {
  const connection = await one(id);
  const key = await issueKey(connection);
  return { connection: await one(id), key };
}

/** Signaturschlüssel, den Shopify selbst vergibt. */
export async function saveShopSecret(id, secret) {
  const connection = await one(id);
  if (connection.kind !== 'shopify') fail('Diesen Schlüssel vergibt SoloOffice selbst.');
  const value = typeof secret === 'string' ? secret.trim() : '';
  if (value.length < 16 || value.length > 200 || /\s/.test(value)) fail('Das ist kein Signaturschlüssel. Shopify zeigt ihn unter der Liste der Webhooks.');
  needEncryption();
  await query("UPDATE shop_connections SET secret_encrypted = $2, key_hint = $3, status = 'active', last_error = NULL WHERE id = $1", [id, encryptSecret(value), value.slice(-4)]);
  return one(id);
}

export async function setPaused(id, paused) {
  const connection = await one(id);
  if (!['active', 'paused'].includes(connection.status)) fail('Bitte zuerst einen Schlüssel vergeben.', 409);
  await query('UPDATE shop_connections SET status = $2 WHERE id = $1', [id, paused ? 'paused' : 'active']);
  return one(id);
}

export async function deleteConnection(id) {
  const connection = await one(id);
  if (connection.orderCount) fail('Zu dieser Verbindung gibt es Bestellungen. Sie lässt sich nur anhalten.', 409);
  await query('DELETE FROM shop_connections WHERE id = $1', [id]);
}

/** Darf der Workspace gerade neue Bestellungen annehmen? */
export async function shopAccess(workspaceId, service = extensionAccessService) {
  const workspace = (await query('SELECT suspended_at FROM workspaces WHERE id = $1', [workspaceId])).rows[0];
  if (!workspace || workspace.suspended_at) return { allowed: false, suspended: true, message: 'Dieser Arbeitsbereich ist gesperrt.' };
  if (!await isExtensionEnabled(workspaceId, 'shop')) return { allowed: false, message: 'Die Shop-Anbindung ist ausgeschaltet.' };
  const access = await service.access(workspaceId, getExtensionDefinition('shop'));
  return access.allowed ? { allowed: true } : { allowed: false, message: 'Die Shop-Anbindung ist nicht gebucht.' };
}

const DENIED = () => fail('Der Schlüssel ist ungültig oder gesperrt.', 401, 'KEY_INVALID');

async function secretsOf(id) {
  return (await query('SELECT id, kind, system, name, status, key_hash, secret_encrypted, invoice_trigger, payment_source, send_mail, number_series_id FROM shop_connections WHERE id = $1', [id])).rows[0];
}

/** Zugang der offenen Schnittstelle: „Authorization: Bearer soshop_…“. */
export async function authenticateKey(header, work) {
  const match = /^Bearer (soshop_([0-9a-f]{32})_([0-9a-f]{32})_[A-Za-z0-9_-]{43})$/.exec(String(header || ''));
  if (!match) return DENIED();
  const workspaceId = expand(match[2]);
  return runWithRequestContext({ workspaceId, userId: null }, async () => {
    const connection = await secretsOf(expand(match[3]));
    if (!connection?.key_hash || connection.kind !== 'api' || !sameText(connection.key_hash, sha256(match[1])) || !['active', 'paused'].includes(connection.status)) return DENIED();
    return work({ workspaceId, connection });
  });
}

/** Webhook aus WooCommerce oder Shopify: beide signieren den Rohtext mit HMAC-SHA256 in Base64. */
export async function authenticateHook({ workspaceId, connectionId, body, signature }, work) {
  if (!SHOP_ID.test(workspaceId) || !SHOP_ID.test(connectionId)) return DENIED();
  return runWithRequestContext({ workspaceId, userId: null }, async () => {
    const connection = await secretsOf(connectionId);
    if (!connection || connection.kind === 'api') return DENIED();
    if (connection.kind === 'woocommerce' && !signature && /^webhook_id=\d+$/.test(body.toString('utf8'))) return work({ workspaceId, connection, ping: true });
    if (!connection.secret_encrypted || !['active', 'paused'].includes(connection.status)) return DENIED();
    const expected = createHmac('sha256', decryptSecret(connection.secret_encrypted)).update(body).digest('base64');
    if (!sameText(expected, String(signature || ''))) return DENIED();
    return work({ workspaceId, connection });
  });
}

export async function noteEvent(connectionId, error = null) {
  await query(error
    ? 'UPDATE shop_connections SET last_error = $2, last_error_at = NOW() WHERE id = $1'
    : 'UPDATE shop_connections SET last_event_at = NOW(), last_error = NULL, last_error_at = NULL WHERE id = $1', error ? [connectionId, error.slice(0, 300)] : [connectionId]);
}
