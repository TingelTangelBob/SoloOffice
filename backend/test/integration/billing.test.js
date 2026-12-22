import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import express from 'express';

import { pool } from '../../database.js';
import { createStripeWebhookRouter } from '../../routes/stripeWebhook.js';
import { BILLING_LOCK_REASON, createBillingService } from '../../services/billing.js';
import { createStripeClient } from '../../services/stripeClient.js';
import { STRIPE_TEST_ENV, createStripeDouble } from '../helpers/stripeDouble.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Abrechnungstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const PROFILE = { legalName: 'Muster', contactName: '', billingEmail: 'rechnung@example.invalid', vatId: '', addressLine1: 'Weg 1', addressLine2: '', postalCode: '50667', city: 'Köln', countryCode: 'DE', purchaseOrderRef: '' };
const userId = randomUUID();
const created = [];
let stripe;
let clock;
let mails;

const service = (env = {}) => createBillingService({
  env: { ...STRIPE_TEST_ENV, ...env }, db: pool, now: () => clock, send: async mail => { mails.push(mail); },
  client: createStripeClient({ secretKey: 'sk_test_doppel', fetchImpl: stripe.fetch }),
});
const row = async id => (await pool.query('SELECT * FROM workspace_billing WHERE workspace_id = $1', [id])).rows[0];
const suspension = async id => (await pool.query('SELECT suspended_at, suspended_reason FROM workspaces WHERE id = $1', [id])).rows[0];
const rejects = (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; });

async function workspace({ createdAt = '2026-12-01' } = {}) {
  const id = randomUUID();
  created.push(id);
  await pool.query('INSERT INTO workspaces (id, name, slug, created_at) VALUES ($1, $2, $3, $4)', [id, 'Abrechnung', `billing-${id}`, createdAt]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [id, userId]);
  return id;
}
async function booked(billing, planId = 'solo', options) {
  const id = await workspace(options);
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, planId);
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);
  return { id, subscription };
}

before(() => pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'x')", [userId, `billing-${userId}@example.invalid`]));
beforeEach(() => { clock = new Date(); mails = []; stripe = createStripeDouble({ now: () => Math.floor(clock.getTime() / 1000) }); });
after(async () => {
  await pool.query('DELETE FROM beta_requests WHERE email IN (SELECT email FROM signup_registrations WHERE workspace_id = ANY($1::uuid[]))', [created]);
  await pool.query('DELETE FROM signup_registrations WHERE workspace_id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM control_plane_audit_events WHERE workspace_id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [created]);
  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  await pool.end();
});
const later = days => { clock = new Date(clock.getTime() + days * 86_400_000); };

test('Buchen: Beta-Teilnehmer zahlt mit dauerhaft 30 %, Spätere zum vollen Preis', async () => {
  const billing = service({ HOSTED_START_AT: '2026-12-05' });
  clock = new Date('2026-12-20');
  const beta = await booked(billing);
  assert.equal(beta.subscription.discount.coupon.percent_off, 30);
  assert.equal((await billing.history(beta.id)).payments[0].amountCents, Math.round(420 * 1.19));
  assert.deepEqual((await billing.overview(beta.id)).beta, { eligible: true, discountPercent: 30 });
  const late = await booked(billing, 'team', { createdAt: '2026-12-10' });
  assert.equal(late.subscription.discount, null);
  assert.deepEqual((await billing.overview(late.id)).beta, { eligible: false, discountPercent: 0 });
  const session = Object.values(stripe.state.sessions)[0].params;
  assert.deepEqual([session.mode, session.line_items[0].tax_rates[0], session.success_url], ['subscription', 'txr_19', 'https://app.example.test/#settings/billing?checkout=success']);
});

test('Ohne Buchung bleibt der Beta-Zugang kostenlos und unbegrenzt', async () => {
  const billing = service();
  const id = await workspace();
  const overview = await billing.overview(id);
  assert.deepEqual([overview.subscription.planName, overview.beta.eligible, overview.limits], ['Beta-Zugang', true, null]);
  await billing.assertMemberSlot(pool, id);
  assert.equal(stripe.state.requests.length, 0);
});

test('Start in Berlin: angenommene Anfragen und Warteliste zählen, eine Ablehnung allein nicht', async () => {
  const billing = service({ HOSTED_START_AT: '2027-02-01' });
  clock = new Date('2027-02-01T00:15:00Z');
  const id = await workspace({ createdAt: '2027-01-31T23:00:00Z' });
  const email = `test-${id}@example.invalid`;
  await pool.query("INSERT INTO signup_registrations (workspace_id, email, name) VALUES ($1, $2, 'Probe')", [id, email]);
  const request = (kind, status) => pool.query("INSERT INTO beta_requests (email, kind, status, created_at) VALUES ($1, $2, $3, '2027-01-29')", [email, kind, status]);
  await request('einladung', 'abgelehnt');
  await request('einladung', 'offen');
  await request('warteliste', 'abgelehnt');
  const regular = await billing.overview(id);
  assert.equal(regular.beta.eligible, false);
  assert.equal(regular.subscription.freeKind, 'trial');
  await request('einladung', 'angenommen');
  assert.equal((await billing.overview(id)).beta.eligible, true);
  await pool.query("DELETE FROM beta_requests WHERE email = $1 AND status = 'angenommen'", [email]);
  await request('warteliste', 'offen');
  assert.equal((await billing.overview(id)).beta.eligible, true);
  const laterSignup = await workspace({ createdAt: '2027-05-10T12:15:00Z' });
  await pool.query('UPDATE signup_registrations SET workspace_id = $1 WHERE email = $2', [laterSignup, email]);
  clock = new Date('2027-05-11');
  const trial = await billing.overview(laterSignup);
  assert.equal(trial.beta.eligible, false);
  assert.equal(trial.subscription.freeKind, 'trial');
  assert.equal(trial.subscription.freeUntil.toISOString(), '2027-06-09T12:15:00.000Z');
  assert.equal((await suspension(laterSignup)).suspended_at, null);
});

test('Buchen wird verhindert: ohne Anschrift, Ausland, falscher Preis, falscher Gutschein, zweites Abo', async () => {
  const billing = service();
  const id = await workspace();
  await rejects(billing.checkout(id, 'solo'), 'BILLING_PROFILE_REQUIRED');
  await billing.saveProfile(id, { ...PROFILE, countryCode: 'AT' });
  await rejects(billing.checkout(id, 'solo'), 'COUNTRY_NOT_SUPPORTED');
  await billing.saveProfile(id, PROFILE);
  stripe.state.prices.price_solo.unit_amount = 900;
  await rejects(billing.checkout(id, 'solo'), 'PLAN_UNAVAILABLE');
  stripe.state.prices.price_solo.unit_amount = 600;
  stripe.state.coupons['solooffice-beta-30'].percent_off = 50;
  await rejects(billing.checkout(id, 'solo'), 'BETA_DISCOUNT_UNAVAILABLE');
  stripe.state.coupons['solooffice-beta-30'].percent_off = 30;
  await billing.checkout(id, 'solo');
  const first = (await row(id)).checkout_session_id;
  await billing.checkout(id, 'team');
  assert.equal(stripe.state.sessions[first].status, 'expired', 'nur ein offener Bezahlvorgang');
  assert.equal(Object.keys(stripe.state.customers).length, 1);
  stripe.pay((await row(id)).checkout_session_id);
  await rejects(billing.checkout(id, 'solo'), 'SUBSCRIPTION_EXISTS');
  assert.equal((await row(id)).plan_id, 'team', 'Abgleich bleibt trotz Ablehnung erhalten');
});

test('Auch ohne Webhook und Rückkehr holt der stündliche Lauf die erste Buchung nach und entsperrt', async () => {
  const billing = service({ HOSTED_START_AT: '2027-02-01' });
  clock = new Date('2027-05-02');
  const id = await workspace();
  const only = { workspaceIds: [id] };
  await billing.maintain(only);
  assert.equal((await suspension(id)).suspended_reason, BILLING_LOCK_REASON);
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const sessionId = (await row(id)).checkout_session_id;
  await billing.maintain(only);
  assert.equal((await row(id)).checkout_session_id, sessionId);
  const subscription = stripe.pay(sessionId);
  await rejects(billing.assertDeletable(pool, id), 'CHECKOUT_PENDING');
  stripe.state.offline = true;
  assert.equal((await billing.maintain(only)).failed, 1);
  assert.equal((await row(id)).checkout_session_id, sessionId);
  stripe.state.offline = false;
  assert.deepEqual(await billing.maintain(only), { checked: 1, failed: 0 });
  const paid = await row(id);
  assert.deepEqual([paid.stripe_subscription_id, paid.status, paid.checkout_session_id], [subscription.id, 'active', null]);
  assert.equal((await suspension(id)).suspended_at, null);
  await rejects(billing.assertDeletable(pool, id), 'SUBSCRIPTION_RUNNING');
});

test('Unbestätigte Zahlungen sperren den zweiten Checkout, abgelaufene Vorgänge erlauben eine Neubuchung', async () => {
  const billing = service();
  const id = await workspace();
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const subscription = stripe.pay((await row(id)).checkout_session_id);
  subscription.status = 'incomplete';
  await rejects(billing.checkout(id, 'team'), 'CHECKOUT_PENDING');
  assert.equal(Object.keys(stripe.state.sessions).length, 1);
  subscription.status = 'incomplete_expired';
  await billing.checkout(id, 'team');
  const next = stripe.state.sessions[(await row(id)).checkout_session_id];
  assert.equal(next.status, 'open');
  await billing.assertDeletable(pool, id);
  assert.equal(next.status, 'expired', 'der alte Link darf nach dem Löschen kein Abo mehr auslösen');
  await billing.maintain({ workspaceIds: [id] });
  assert.equal((await row(id)).checkout_session_id, null);
});

test('Zahlungsausfall: Mail, 14 Tage Frist, Lesemodus, nach Zahlung wieder frei', async () => {
  const billing = service();
  const { id, subscription } = await booked(billing);
  stripe.fail(subscription);
  await billing.syncWorkspace(id);
  await billing.syncWorkspace(id);
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Zahlung hat nicht geklappt/);
  assert.equal(mails[0].to, PROFILE.billingEmail);
  assert.equal((await billing.overview(id)).subscription.access, 'grace');
  later(13);
  await billing.maintain();
  assert.equal((await suspension(id)).suspended_at, null, 'Tag 13 noch frei');
  later(1.1);
  await billing.maintain();
  assert.equal((await suspension(id)).suspended_reason, BILLING_LOCK_REASON);
  assert.equal((await billing.overview(id)).subscription.access, 'suspended');
  await billing.maintain();
  assert.equal(mails.length, 2);
  stripe.settle(subscription);
  await billing.handleEvent({ livemode: false, type: 'invoice.paid', data: { object: { customer: subscription.customer } } });
  assert.equal((await suspension(id)).suspended_at, null);
  assert.equal((await row(id)).grace_until, null);
  const audit = await pool.query('SELECT operation FROM control_plane_audit_events WHERE workspace_id = $1 ORDER BY created_at', [id]);
  assert.deepEqual(audit.rows.map(entry => entry.operation), ['suspend', 'unsuspend']);
});

test('Sperren des Betreibers bleiben, und eine Freigabe von Hand wird nicht zurückgenommen', async () => {
  const billing = service();
  const { id, subscription } = await booked(billing);
  await pool.query("UPDATE workspaces SET suspended_at = NOW(), suspended_reason = 'Missbrauch' WHERE id = $1", [id]);
  stripe.fail(subscription, { daysAgo: 20 });
  await billing.syncWorkspace(id);
  stripe.settle(subscription);
  await billing.syncWorkspace(id);
  assert.equal((await suspension(id)).suspended_reason, 'Missbrauch');
  await pool.query('UPDATE workspaces SET suspended_at = NULL, suspended_reason = NULL WHERE id = $1', [id]);
  stripe.fail(subscription, { daysAgo: 20 });
  await billing.syncWorkspace(id);
  assert.ok((await suspension(id)).suspended_at);
  await pool.query('UPDATE workspaces SET suspended_at = NULL, suspended_reason = NULL WHERE id = $1', [id]);
  await billing.syncWorkspace(id);
  assert.equal((await suspension(id)).suspended_at, null);
});

test('Kündigung: in der Beta weiter frei, nach Ende der kostenlosen Zeit Lesemodus, Rabatt verfällt, Neubuchung gibt frei', async () => {
  const beta = service();
  const first = await booked(beta);
  stripe.cancel(first.subscription);
  await beta.syncWorkspace(first.id);
  assert.equal((await suspension(first.id)).suspended_at, null);
  assert.equal((await beta.overview(first.id)).beta.eligible, false);

  clock = new Date('2027-01-20');
  const started = service({ HOSTED_START_AT: '2026-12-05' });
  const early = await booked(started);
  stripe.cancel(early.subscription);
  await started.syncWorkspace(early.id);
  assert.equal((await suspension(early.id)).suspended_at, null, 'Beta-Teilnehmer: frei bis drei Monate nach dem Start');
  assert.equal((await started.overview(early.id)).subscription.freeKind, 'beta');

  const { id, subscription } = await booked(started, 'solo', { createdAt: '2026-12-10' });
  stripe.cancel(subscription);
  await started.syncWorkspace(id);
  assert.ok((await suspension(id)).suspended_at, 'nach dem Start angelegt, Testphase vorbei');
  assert.equal((await started.overview(id)).subscription.access, 'ended');
  await started.checkout(id, 'solo');
  const again = stripe.pay((await row(id)).checkout_session_id);
  assert.equal(again.discount, null);
  await started.overview(id);
  assert.equal((await suspension(id)).suspended_at, null, 'auch ohne Webhook wieder frei');
});

test('Testphase: 30 Tage frei, zwei Erinnerungen, danach Lesemodus, nach Buchung wieder frei', async () => {
  const billing = service({ HOSTED_START_AT: '2027-02-01' });
  clock = new Date('2027-02-15T10:00:00Z');
  const id = await workspace({ createdAt: '2027-02-10T00:00:00Z' });
  const only = { workspaceIds: [id] };
  let overview = await billing.overview(id);
  assert.deepEqual([overview.subscription.planName, overview.subscription.free, overview.subscription.freeKind, overview.subscription.access], ['Testphase', true, 'trial', 'active']);
  assert.equal(new Date(overview.subscription.freeUntil).toISOString(), '2027-03-12T00:00:00.000Z');
  assert.equal(overview.beta.eligible, false);
  assert.equal(mails.length, 0);

  clock = new Date('2027-03-06T00:00:00Z');
  await billing.maintain(only);
  await billing.maintain(only);
  assert.equal(mails.length, 1, 'eine Erinnerung sieben Tage vorher');
  assert.match(mails[0].subject, /Testphase endet am 12\.03\.2027/);
  clock = new Date('2027-03-11T12:00:00Z');
  await billing.maintain(only);
  assert.equal(mails.length, 2, 'zweite Erinnerung am Vortag');

  clock = new Date('2027-03-12T01:00:00Z');
  await billing.maintain(only);
  assert.equal((await suspension(id)).suspended_reason, BILLING_LOCK_REASON);
  assert.equal(mails.length, 3);
  assert.match(mails[2].text, /Testphase bei SoloOffice ist abgelaufen/);
  overview = await billing.overview(id);
  assert.deepEqual([overview.subscription.access, overview.subscription.status, overview.subscription.free], ['ended', 'canceled', true]);
  await billing.maintain(only);
  assert.equal(mails.length, 3, 'keine zweite Sperrmail');

  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  stripe.pay((await row(id)).checkout_session_id);
  await billing.syncWorkspace(id);
  assert.equal((await suspension(id)).suspended_at, null);
  overview = await billing.overview(id);
  assert.deepEqual([overview.subscription.planId, overview.subscription.free], ['solo', undefined]);
});

test('Beta-Konto: kostenlos bis drei Monate nach dem Start, Erinnerung nennt den Rabatt', async () => {
  const billing = service({ HOSTED_START_AT: '2027-02-01' });
  const id = await workspace({ createdAt: '2026-12-01' });
  clock = new Date('2027-01-05T00:00:00Z');
  assert.equal((await billing.overview(id)).subscription.freeKind, 'beta');
  assert.equal(mails.length, 0, 'vor dem Start keine Erinnerung');
  clock = new Date('2027-04-12T00:00:00Z');
  const overview = await billing.overview(id);
  assert.deepEqual([overview.subscription.planName, overview.beta.eligible], ['Beta-Zugang', true]);
  assert.equal(new Date(overview.subscription.freeUntil).toISOString(), '2027-04-30T22:00:00.000Z');
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Beta-Zeit bis 30\.04\.2027/);
  assert.match(mails[0].text, /dauerhaft 30 % Rabatt/);
  clock = new Date('2027-04-30T22:00:00Z');
  await billing.maintain({ workspaceIds: [id] });
  assert.equal((await suspension(id)).suspended_reason, BILLING_LOCK_REASON);
  assert.match(mails.at(-1).text, /Beta-Zeit bei SoloOffice ist abgelaufen/);
});

test('Tarifwechsel: hoch sofort anteilig, runter ohne Erstattung und nur bei passender Nutzerzahl', async () => {
  const billing = service();
  const { id } = await booked(billing);
  await rejects(billing.assertMemberSlot(pool, id), 'MEMBER_LIMIT_REACHED');
  stripe.state.failUpgrade = true;
  await rejects(billing.changePlan(id, 'team'), 'PLAN_CHANGE_UNPAID');
  assert.equal((await row(id)).plan_id, 'solo');
  stripe.state.failUpgrade = false;
  await billing.changePlan(id, 'team');
  assert.deepEqual([(await row(id)).plan_id, (await row(id)).discount_percent], ['team', 30]);
  await billing.assertMemberSlot(pool, id);
  await pool.query("INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, 'x@example.invalid', 'member', $2, $3, NOW() + INTERVAL '1 day')", [id, randomUUID().replace(/-/g, '').repeat(2), userId]);
  await rejects(billing.changePlan(id, 'solo'), 'PLAN_TOO_SMALL');
  await pool.query('DELETE FROM workspace_invitations WHERE workspace_id = $1', [id]);
  await billing.changePlan(id, 'solo');
  assert.equal(stripe.state.requests.filter(entry => entry.method === 'POST' && entry.path.startsWith('/v1/subscriptions/')).at(-1).params.proration_behavior, 'none');
});

test('Wechsel nach unten erst zum nächsten Zeitraum, bis dahin zurücknehmbar (AGB 4.4)', async () => {
  const billing = service();
  const { id, subscription } = await booked(billing, 'team');
  const lastUpdate = () => stripe.state.requests.filter(entry => entry.method === 'POST' && entry.path.startsWith('/v1/subscriptions/')).at(-1).params;
  const periodEnd = new Date(subscription.current_period_end * 1000);

  const result = await billing.changePlan(id, 'solo');
  assert.equal(result.effectiveAt.getTime(), periodEnd.getTime());
  assert.deepEqual([lastUpdate().items[0].price, lastUpdate().proration_behavior], ['price_solo', 'none']);
  let view = await billing.overview(id);
  assert.deepEqual([view.subscription.planId, view.subscription.planName, view.limits.maxMembers], ['team', 'Team', 5], 'Team gilt bis zum Periodenende');
  assert.deepEqual([view.subscription.scheduledPlanId, view.subscription.scheduledPlanAt.getTime()], ['solo', periodEnd.getTime()]);
  assert.equal(view.planChange, true);
  await rejects(billing.assertMemberSlot(pool, id), 'MEMBER_LIMIT_SCHEDULED');
  await billing.syncWorkspace(id);
  assert.equal((await row(id)).downgrade_from_plan_id, 'team', 'Abgleich behält den vorgemerkten Wechsel');

  // Zurücknehmen: nichts nachberechnen, Team läuft weiter.
  const invoices = Object.keys(stripe.state.invoices).length;
  await billing.changePlan(id, 'team');
  assert.deepEqual([lastUpdate().items[0].price, lastUpdate().proration_behavior], ['price_team', 'none']);
  assert.equal(Object.keys(stripe.state.invoices).length, invoices);
  view = await billing.overview(id);
  assert.equal(view.subscription.scheduledPlanId, undefined);
  await billing.assertMemberSlot(pool, id);

  // Erneut vormerken, Zeitraum endet: ab jetzt Solo zum Solo-Preis mit Rabatt.
  await billing.changePlan(id, 'solo');
  later(31);
  const invoice = stripe.renew(subscription);
  await billing.syncWorkspace(id);
  view = await billing.overview(id);
  assert.deepEqual([view.subscription.planId, view.subscription.scheduledPlanId, view.limits.maxMembers], ['solo', undefined, 1]);
  assert.equal(invoice.total, Math.round(420 * 1.19));
  assert.equal((await row(id)).downgrade_from_plan_id, null);
  await rejects(billing.assertMemberSlot(pool, id), 'MEMBER_LIMIT_REACHED');
});

test('Löschen erst nach Kündigung; Wechsel in den Livebetrieb beginnt ohne Testabo', async () => {
  const billing = service();
  const { id, subscription } = await booked(billing);
  await rejects(billing.assertDeletable(pool, id), 'SUBSCRIPTION_RUNNING');
  subscription.cancel_at_period_end = true;
  await billing.syncWorkspace(id);
  await billing.assertDeletable(pool, id);
  subscription.cancel_at_period_end = false;
  await rejects(billing.assertDeletable(pool, id), 'SUBSCRIPTION_RUNNING');
  const live = service({ STRIPE_SECRET_KEY: 'sk_live_doppel', STRIPE_LIVE_ENABLED: 'true' });
  assert.deepEqual((await live.history(id)).payments, []);
  assert.equal((await live.overview(id)).subscription.planName, 'Beta-Zugang');
  assert.equal((await row(id)).stripe_customer_id, null);
  const paid = await booked(live);
  await rejects(billing.overview(paid.id), 'BILLING_MODE_MISMATCH');
  await rejects(billing.assertDeletable(pool, paid.id), 'BILLING_MODE_MISMATCH');
  await rejects(service({ STRIPE_SECRET_KEY: '' }).assertDeletable(pool, paid.id), 'BILLING_MODE_MISMATCH');
  assert.equal((await row(paid.id)).stripe_subscription_id, paid.subscription.id);
});

test('Webhook: Signatur nötig, fremde Kunden egal, Ausfall von Stripe führt zur Wiederholung', async () => {
  const billing = service();
  const { id, subscription } = await booked(billing);
  const app = express().use('/hook', createStripeWebhookRouter({ service: billing }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = async ({ body, signature }) => (await fetch(`http://127.0.0.1:${server.address().port}/hook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature } })).status;
  try {
    stripe.fail(subscription);
    assert.equal(await post(stripe.event('invoice.payment_failed', { customer: subscription.customer }, { secret: 'falsch' })), 400);
    assert.equal((await row(id)).status, 'active');
    assert.equal(await post(stripe.event('invoice.payment_failed', { customer: 'cus_roomverse' })), 200);
    assert.equal(await post(stripe.event('invoice.payment_failed', { customer: subscription.customer }, { livemode: true })), 200);
    assert.equal((await row(id)).status, 'active');
    stripe.state.offline = true;
    assert.equal(await post(stripe.event('invoice.payment_failed', { customer: subscription.customer })), 500);
    stripe.state.offline = false;
    assert.equal(await post(stripe.event('invoice.payment_failed', { customer: subscription.customer })), 200);
    assert.equal((await row(id)).status, 'past_due');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
