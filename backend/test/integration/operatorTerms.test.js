import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool } from '../../database.js';
import { createBillingService } from '../../services/billing.js';
import { createOperatorService } from '../../services/bpOperator.js';
import { createStripeClient } from '../../services/stripeClient.js';
import { getExtensionDefinition } from '../../shared/extensions.js';
import { STRIPE_TEST_ENV, createStripeDouble } from '../helpers/stripeDouble.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Konditionentests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const PROFILE = { legalName: 'Muster', contactName: '', billingEmail: 'rechnung@example.invalid', vatId: '', addressLine1: 'Weg 1', addressLine2: '', postalCode: '50667', city: 'Köln', countryCode: 'DE', purchaseOrderRef: '' };
const userId = randomUUID();
const created = [];
let stripe;
let clock;
let mails;

const services = (env = { HOSTED_START_AT: '2026-10-01' }) => {
  const options = { env: { ...STRIPE_TEST_ENV, ...env }, db: pool };
  const billing = createBillingService({ ...options, now: () => clock, send: async mail => { mails.push(mail); },
    client: createStripeClient({ secretKey: 'sk_test_doppel', fetchImpl: stripe.fetch }) });
  return { billing, operator: createOperatorService({ ...options, billing }) };
};
const row = async id => (await pool.query('SELECT * FROM workspace_billing WHERE workspace_id = $1', [id])).rows[0];
const suspendedAt = async id => (await pool.query('SELECT suspended_at FROM workspaces WHERE id = $1', [id])).rows[0].suspended_at;
const set = (operator, workspaceId, extra) => operator.konditionen({ workspaceId, kostenlos: false, kostenlosBis: null, rabattProzent: 0, notiz: null, akteur: 'test', ...extra });

async function workspace({ createdAt = '2026-10-02' } = {}) {
  const id = randomUUID();
  created.push(id);
  await pool.query('INSERT INTO workspaces (id, name, slug, created_at) VALUES ($1, $2, $3, $4)', [id, 'Konditionen', `terms-${id}`, createdAt]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [id, userId]);
  return id;
}

before(() => pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'x')", [userId, `terms-${userId}@example.invalid`]));
beforeEach(() => { clock = new Date(); mails = []; stripe = createStripeDouble({ now: () => Math.floor(clock.getTime() / 1000) }); });
after(async () => {
  await pool.query('DELETE FROM control_plane_audit_events WHERE workspace_id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  await pool.end();
});

test('Kostenlos hebt die Sperre nach der Testphase auf, ohne Zusatzfunktionen mitzuschenken', async () => {
  const { billing, operator } = services();
  const id = await workspace();
  await billing.overview(id);
  assert.ok(await suspendedAt(id));

  const view = await set(operator, id, { kostenlos: true });
  assert.equal(await suspendedAt(id), null);
  assert.equal(view.abrechnung.tarifName, 'Kostenlos freigeschaltet');
  assert.equal(view.konditionen.kostenlos, true);
  assert.equal(view.erweiterungen.find(entry => entry.id === 'courses').nutzbar, false);
  assert.equal((await billing.overview(id)).subscription.freeKind, 'operator');
  await assert.rejects(billing.checkout(id, 'solo'), error => error.code === 'BILLING_PROFILE_REQUIRED' || error.code === 'FREE_BY_OPERATOR');

  await set(operator, id, {});
  assert.ok(await suspendedAt(id));
});

test('Rabatt ohne Abo gilt beim nächsten Buchen', async () => {
  const { billing, operator } = services();
  const id = await workspace({ createdAt: new Date().toISOString() });
  await set(operator, id, { rabattProzent: 50 });
  assert.equal((await billing.overview(id)).ownDiscountPercent, 50);
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  assert.equal(subscription.discount.coupon.percent_off, 50);
});

test('Laufendes Abo: Rabatt und Kostenlos wirken bei Stripe, Zurücksetzen nimmt den Gutschein weg', async () => {
  const { billing, operator } = services();
  const id = await workspace({ createdAt: new Date().toISOString() });
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'team');
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);

  assert.equal((await set(operator, id, { rabattProzent: 25 })).abrechnung.rabattProzent, 25);
  assert.equal(subscription.discount.coupon.id, 'so-rabatt-25');
  await set(operator, id, { kostenlos: true });
  // Nur der Tarif ist kostenlos, nicht das ganze Abo mit seinen Zusatzfunktionen.
  assert.equal(subscription.discount, null);
  assert.equal(subscription.items.data[0].discounts[0].coupon.percent_off, 100);
  assert.equal((await billing.overview(id)).ownDiscountPercent, 100);
  assert.equal((await operator.kunde(id)).abrechnung.rabattProzent, 100);
  await assert.rejects(set(operator, id, { kostenlos: true, kostenlosBis: '2099-01-01' }), error => error.status === 409);
  await set(operator, id, {});
  assert.equal(subscription.discount, null);
  assert.deepEqual(subscription.items.data[0].discounts, []);
  assert.equal((await row(id)).discount_percent, 0);
  assert.equal((await billing.overview(id)).ownDiscountPercent, 0);
});

test('Kostenloser Tarif lässt den Beta-Rabatt für Zusatzfunktionen stehen', async () => {
  const { billing, operator } = services({ HOSTED_START_AT: '', STRIPE_ADDON_PRICES: 'courses=price_courses' });
  stripe.state.prices.price_courses = { ...stripe.state.prices.price_solo, id: 'price_courses', unit_amount: getExtensionDefinition('courses').priceCents };
  const id = await workspace();
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  await set(operator, id, { kostenlos: true });
  await billing.bookAddon(id, 'courses');
  assert.equal(subscription.discount.coupon.id, STRIPE_TEST_ENV.STRIPE_BETA_COUPON);
  const [free, paid] = ['price_solo', 'price_courses'].map(price => subscription.items.data.find(item => item.price.id === price));
  assert.equal(free.discounts[0].coupon.percent_off, 100);
  assert.equal(paid.discounts?.length || 0, 0);
  assert.equal((await billing.addonState(id)).discountPercent, 30);
  await billing.changePlan(id, 'team');
  assert.equal(subscription.items.data.find(item => item.price.id === 'price_team').discounts[0].coupon.percent_off, 100);
  await set(operator, id, {});
  assert.equal((await billing.overview(id)).beta.eligible, true);
});

test('Beta-Kunde mit eigenem Rabatt behält beim Zurücksetzen seinen Beta-Rabatt', async () => {
  const { billing, operator } = services({ HOSTED_START_AT: '' });
  const id = await workspace();
  await set(operator, id, { rabattProzent: 50 });
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  assert.equal(subscription.discount.coupon.percent_off, 50);
  await set(operator, id, {});
  assert.equal(subscription.discount.coupon.id, STRIPE_TEST_ENV.STRIPE_BETA_COUPON);
  // Ein kleinerer eigener Rabatt verdrängt den Beta-Rabatt nicht.
  await set(operator, id, { rabattProzent: 10 });
  assert.equal(subscription.discount.coupon.id, STRIPE_TEST_ENV.STRIPE_BETA_COUPON);
  assert.equal((await billing.overview(id)).beta.eligible, true);
});

test('Beta-Rabatt aus einem beendeten Abo lebt im neuen Abo nicht wieder auf', async () => {
  const { billing, operator } = services({ HOSTED_START_AT: '' });
  const id = await workspace();
  await set(operator, id, { rabattProzent: 50 });
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const first = stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);
  stripe.cancel(first);
  await billing.syncWorkspace(id);
  await billing.checkout(id, 'solo');
  const second = stripe.pay((await row(id)).checkout_session_id);
  await set(operator, id, {});
  assert.equal(second.discount, null);
});

test('Eigener Rabatt über 30 % heißt nicht Beta-Rabatt', async () => {
  const { billing, operator } = services();
  const id = await workspace();
  await set(operator, id, { rabattProzent: 30 });
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);
  const view = await billing.overview(id);
  assert.equal(view.ownDiscountPercent, 30);
  assert.equal(view.beta.eligible, false);
});

test('Befristet kostenlos: Erinnerung vor dem Ende, danach Lesemodus mit passender Mail', async () => {
  const { billing, operator } = services();
  const id = await workspace();
  await billing.overview(id);
  mails = [];
  const lastDay = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  await set(operator, id, { kostenlos: true, kostenlosBis: lastDay });
  assert.equal(await suspendedAt(id), null);
  assert.equal(mails.length, 0);

  clock = new Date(Date.now() + 36 * 86_400_000);
  await billing.maintain({ workspaceIds: [id] });
  await billing.maintain({ workspaceIds: [id] });
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Kostenlos freigeschaltet bis/);
  assert.match(mails[0].text, new RegExp(lastDay.split('-').reverse().join('\\.')));

  clock = new Date(Date.now() + 42 * 86_400_000);
  await billing.maintain({ workspaceIds: [id] });
  assert.ok(await suspendedAt(id));
  assert.match(mails[1].text, /kostenlose Freischaltung/);
  assert.equal((await billing.overview(id)).subscription.freeKind, 'operator');
});

test('Eine Befristung verkürzt die Testphase nicht', async () => {
  const { billing, operator } = services();
  const id = await workspace({ createdAt: new Date().toISOString() });
  await set(operator, id, { kostenlos: true, kostenlosBis: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) });
  const { subscription } = await billing.overview(id);
  assert.equal(subscription.freeKind, 'trial');
  assert.ok(new Date(subscription.freeUntil) > new Date(Date.now() + 25 * 86_400_000));
});

test('Zurücknehmen nennt in der Mail die Freischaltung, nicht die Testphase', async () => {
  const { operator } = services();
  const id = await workspace();
  await set(operator, id, { kostenlos: true });
  mails = [];
  await set(operator, id, {});
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /kostenlose Freischaltung/);
});

test('Stripe nicht erreichbar: verständliche Meldung, nichts gespeichert', async () => {
  const { billing, operator } = services();
  const id = await workspace({ createdAt: new Date().toISOString() });
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);
  stripe.state.offline = true;
  await assert.rejects(set(operator, id, { rabattProzent: 20 }), error => error.status === 503 && /Stripe/.test(error.message));
  assert.equal((await pool.query('SELECT 1 FROM workspace_operator_terms WHERE workspace_id = $1', [id])).rows.length, 0);
});

test('Freischalten und Entziehen einer Zusatzfunktion', async () => {
  const { operator } = services();
  const id = await workspace();
  const entry = view => view.erweiterungen.find(item => item.id === 'courses');
  const granted = entry(await operator.freischaltung({ workspaceId: id, extensionId: 'courses', freigeschaltet: true, bis: '2099-12-31', akteur: 'test' }));
  assert.equal(granted.grund, 'granted');
  assert.ok(granted.freischaltung.bis);
  assert.equal(entry(await operator.freischaltung({ workspaceId: id, extensionId: 'courses', freigeschaltet: false, bis: null, akteur: 'test' })).freischaltung, null);
  await assert.rejects(operator.freischaltung({ workspaceId: id, extensionId: 'quotes', freigeschaltet: true, bis: null, akteur: 'test' }), error => error.status === 404);
  assert.equal((await operator.erweiterungen()).erweiterungen.length, 6);
});
