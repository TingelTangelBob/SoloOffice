import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool } from '../../database.js';
import { createExtensionsRouter } from '../../routes/extensions.js';
import { grantExtension } from '../../scripts/grantExtension.js';
import { createBillingService } from '../../services/billing.js';
import { createExtensionAccessService } from '../../services/extensionAccess.js';
import { createStripeClient } from '../../services/stripeClient.js';
import { createExtensionCatalog } from '../../shared/extensions.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { STRIPE_TEST_ENV, createStripeDouble } from '../helpers/stripeDouble.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Tests zu Zusatzfunktionen dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const PROFILE = { legalName: 'Muster', contactName: '', billingEmail: 'rechnung@example.invalid', vatId: '', addressLine1: 'Weg 1', addressLine2: '', postalCode: '50667', city: 'Köln', countryCode: 'DE', purchaseOrderRef: '' };
const catalog = createExtensionCatalog([
  { id: 'basis', name: 'Basis', description: 'Test' },
  { id: 'kurse', name: 'Kurse', description: 'Test', billing: 'addon', priceCents: 1000, requires: ['basis'] },
]);
const env = { ...STRIPE_TEST_ENV, STRIPE_ADDON_PRICES: 'kurse=price_kurse', HOSTED_START_AT: '2027-02-01' };
const userId = randomUUID();
const created = [];
let stripe;
let clock;
let billing;
let access;

const rejects = (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; });
const kurse = async id => (await access.overview(id)).get('kurse');
const subscriptionPosts = () => stripe.state.requests.filter(entry => entry.method === 'POST' && entry.path.startsWith('/v1/subscriptions/')).map(entry => entry.params);

async function workspace() {
  const id = randomUUID();
  created.push(id);
  await pool.query("INSERT INTO workspaces (id, name, slug, created_at) VALUES ($1, 'Zusatz', $2, '2027-05-20')", [id, `addon-${id}`]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [id, userId]);
  return id;
}
async function booked() {
  const id = await workspace();
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const session = (await pool.query('SELECT checkout_session_id FROM workspace_billing WHERE workspace_id = $1', [id])).rows[0].checkout_session_id;
  const subscription = stripe.pay(session);
  await billing.syncWorkspace(id);
  return { id, subscription };
}
async function put(workspaceId, extensionId, enabled) {
  const handler = createExtensionsRouter({ service: access }).stack.find(layer => layer.route?.path === '/:id').route.stack.at(-1).handle;
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await runWithRequestContext({ workspaceId }, () => handler({ auth: { workspaceId, role: 'owner' }, params: { id: extensionId }, body: { enabled } }, response, error => { throw error; }));
  return response;
}

before(() => pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'x')", [userId, `addon-${userId}@example.invalid`]));
beforeEach(() => {
  clock = new Date('2027-06-01T10:00:00Z');
  stripe = createStripeDouble({ now: () => Math.floor(clock.getTime() / 1000) });
  billing = createBillingService({ env, db: pool, catalog, now: () => clock, send: async () => {}, client: createStripeClient({ secretKey: 'sk_test_doppel', fetchImpl: stripe.fetch }) });
  access = createExtensionAccessService({ env, db: pool, catalog, billing, now: () => clock });
});
after(async () => {
  await pool.query('DELETE FROM control_plane_audit_events WHERE workspace_id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  await pool.end();
});

test('Testphase frei, danach nur mit Buchung', async () => {
  const id = await workspace();
  let view = await kurse(id);
  assert.deepEqual([view.access.reason, view.offer.bookable], ['trial', false]);
  await rejects(billing.bookAddon(id, 'kurse'), 'ADDON_NEEDS_PLAN');
  clock = new Date('2027-07-01');
  view = await kurse(id);
  assert.deepEqual([view.access.allowed, view.access.reason], [false, 'booking_required']);
  assert.deepEqual([(await put(id, 'kurse', true)).payload.code], ['EXTENSION_BOOKING_REQUIRED']);
});

test('Buchen: anteilig mit Steuersatz, sofort frei; fehlgeschlagene Zahlung bucht nichts', async () => {
  const { id, subscription } = await booked();
  assert.deepEqual([(await kurse(id)).access.allowed, (await kurse(id)).offer.bookable], [false, true]);
  stripe.state.failUpgrade = true;
  await rejects(billing.bookAddon(id, 'kurse'), 'ADDON_UNPAID');
  assert.equal((await kurse(id)).access.allowed, false);
  stripe.state.failUpgrade = false;
  await billing.bookAddon(id, 'kurse');
  assert.equal((await kurse(id)).access.reason, 'booked');
  assert.deepEqual(subscription.default_tax_rates, [{ id: 'txr_19' }]);
  assert.deepEqual([subscriptionPosts().at(-1).proration_behavior, subscriptionPosts().at(-1).payment_behavior], ['always_invoice', 'pending_if_incomplete']);

  const invoices = Object.keys(stripe.state.invoices).length;
  await billing.bookAddon(id, 'kurse');
  assert.equal(Object.keys(stripe.state.invoices).length, invoices, 'doppeltes Buchen berechnet nichts');
  assert.equal((await billing.overview(id)).subscription.planId, 'solo');

  await billing.changePlan(id, 'team');
  assert.deepEqual(subscription.items.data.map(item => item.price.id).sort(), ['price_kurse', 'price_team'], 'Tarifwechsel lässt die Zusatzfunktion stehen');
  await rejects(billing.bookAddon(id, 'basis'), 'ADDON_UNAVAILABLE');
});

test('Kündigen: bis zum Periodenende nutzbar, vorher ohne Zahlung zurücknehmbar', async () => {
  const { id, subscription } = await booked();
  await rejects(billing.cancelAddon(id, 'kurse'), 'ADDON_NOT_BOOKED');
  await billing.bookAddon(id, 'kurse');
  const end = new Date(subscription.current_period_end * 1000);
  assert.equal(new Date((await billing.cancelAddon(id, 'kurse')).endsAt).getTime(), end.getTime());
  assert.equal(subscription.items.data.length, 1);
  assert.deepEqual([(await kurse(id)).access.allowed, new Date((await kurse(id)).access.until).getTime()], [true, end.getTime()]);

  await billing.bookAddon(id, 'kurse');
  assert.equal(subscriptionPosts().at(-1).proration_behavior, 'none', 'der laufende Monat ist schon bezahlt');
  assert.equal((await kurse(id)).access.until, null);

  await billing.cancelAddon(id, 'kurse');
  clock = new Date(end.getTime() + 60_000);
  stripe.renew(subscription);
  await billing.syncWorkspace(id);
  assert.equal((await kurse(id)).access.allowed, false, 'neuer Zeitraum verlängert die gekündigte Buchung nicht');
});

test('Mit dem Abo endet auch die Zusatzfunktion', async () => {
  const { id, subscription } = await booked();
  await billing.bookAddon(id, 'kurse');
  clock = new Date('2027-08-01');
  stripe.cancel(subscription);
  await billing.syncWorkspace(id);
  assert.equal((await kurse(id)).access.allowed, false);
});

test('Freischaltung durch den Betreiber und Abhängigkeiten beim Schalten', async () => {
  const id = await workspace();
  clock = new Date('2027-08-01');
  await grantExtension(pool, { workspace: id, extensionId: 'kurse', revoke: false, endsAt: null });
  assert.equal((await kurse(id)).access.reason, 'granted');
  assert.equal((await put(id, 'kurse', true)).payload.code, 'EXTENSION_DEPENDENCY');
  assert.equal((await put(id, 'basis', true)).statusCode, 200);
  assert.equal((await put(id, 'kurse', true)).payload.enabled, true);
  assert.equal((await put(id, 'basis', false)).payload.code, 'EXTENSION_DEPENDENCY');
  await grantExtension(pool, { workspace: `addon-${id}`, extensionId: 'kurse', revoke: true });
  assert.equal((await kurse(id)).access.allowed, false);
  assert.equal((await put(id, 'kurse', false)).payload.enabled, false, 'Ausschalten geht auch ohne Buchung');
});
