import test from 'node:test';
import assert from 'node:assert/strict';
import { accessFor, betaDiscountOpen, freeReminderStage, freeUntil, isBetaCoupon, pendingDowngrade, pickSubscription, subscriptionState } from '../services/billingRules.js';
import { readEnv, setupStripe, writeEnv } from '../scripts/stripeSetup.js';
import { encodeForm, verifyStripeSignature } from '../services/stripeClient.js';
import { billingConfiguration, hostedStart } from '../utils/billingConfig.js';
import { createExtensionCatalog, EXTENSION_CATALOG } from '../shared/extensions.js';
import { STRIPE_TEST_ENV, createStripeDouble } from './helpers/stripeDouble.js';

const plans = billingConfiguration(STRIPE_TEST_ENV).plans;

test('Vorgemerkter Wechsel nach unten gilt bis zum Ende des bezahlten Zeitraums (AGB 4.4)', () => {
  const now = new Date('2027-03-01T12:00:00Z');
  const base = { downgradeFromPlanId: 'team', downgradeEffectiveAt: '2027-03-10T23:48:00Z', planId: 'solo', status: 'active' };
  assert.deepEqual(pendingDowngrade(base, plans, now), { fromPlanId: 'team', toPlanId: 'solo', effectiveAt: new Date('2027-03-10T23:48:00Z') });
  assert.equal(pendingDowngrade(base, plans, new Date('2027-03-10T23:48:00Z')), null, 'ab dem Stichtag gilt Solo');
  assert.equal(pendingDowngrade({ ...base, status: 'past_due' }, plans, now)?.fromPlanId, 'team', 'Frist ändert nichts am bezahlten Tarif');
  assert.equal(pendingDowngrade({ ...base, status: 'canceled' }, plans, now), null);
  assert.equal(pendingDowngrade({ ...base, planId: 'team' }, plans, now), null, 'zurückgenommen');
  assert.equal(pendingDowngrade({ ...base, downgradeFromPlanId: 'solo', planId: 'team' }, plans, now), null, 'nur nach unten');
  assert.equal(pendingDowngrade({ ...base, downgradeFromPlanId: null }, plans, now), null);
});

test('Konfiguration: aus ohne Angaben, im Self-Hosting, bei Lücken und mit Live-Schlüssel ohne Freigabe', () => {
  assert.equal(billingConfiguration({}).enabled, false);
  assert.equal(billingConfiguration({ ...STRIPE_TEST_ENV, SOLOOFFICE_HOSTED: '', SIGNUP_ENABLED: 'false' }).enabled, false);
  assert.deepEqual(billingConfiguration({ ...STRIPE_TEST_ENV, STRIPE_TAX_RATE: '' }).missing, ['STRIPE_TAX_RATE']);
  const live = { ...STRIPE_TEST_ENV, STRIPE_SECRET_KEY: 'sk_live_abc' };
  assert.equal(billingConfiguration(live).reason, 'live_not_enabled');
  assert.equal(billingConfiguration({ ...live, STRIPE_LIVE_ENABLED: 'ja' }).enabled, false);
  assert.equal(billingConfiguration({ ...live, STRIPE_LIVE_ENABLED: 'true', STRIPE_API_BASE: 'http://boese.test' }).apiBase, 'https://api.stripe.com');
  assert.equal(billingConfiguration({ ...STRIPE_TEST_ENV, STRIPE_SECRET_KEY: 'pk_test_abc' }).reason, 'key_invalid');
  assert.deepEqual(plans.map(plan => [plan.id, plan.priceCents, plan.maxMembers]), [['solo', 600, 1], ['team', 1200, 5]]);
});

test('Start und Rabattende richten sich unabhängig von der Serverzeitzone nach dem Berliner Kalender', () => {
  const start = day => hostedStart({ HOSTED_START_AT: day });
  const end = day => freeUntil({ joinedBeforeStart: true, startsAt: start(day) });
  assert.equal(start('2027-02-01').toISOString(), '2027-01-31T23:00:00.000Z');
  assert.equal(end('2027-02-01').toISOString(), '2027-04-30T22:00:00.000Z');
  assert.equal(start('2027-08-31').toISOString(), '2027-08-30T22:00:00.000Z');
  assert.equal(end('2027-08-31').toISOString(), '2027-11-29T23:00:00.000Z');
  for (const invalid of ['', '2027-02-29', '2027-02-31', '2027-13-01', '2027-01-01x']) assert.equal(start(invalid), null);
});

test('Beta-Rabatt: vor dem Start dabei, Buchung bis drei Monate danach, verfallen nach Vertragsende', () => {
  const startsAt = hostedStart({ HOSTED_START_AT: '2027-02-01' });
  const open = (changes, now) => betaDiscountOpen({ joinedBeforeStart: true, forfeited: false, startsAt, ...changes }, new Date(now));
  assert.equal(open({}, '2027-01-01'), true);
  assert.equal(open({}, '2027-04-30'), true);
  assert.equal(open({}, '2027-04-30T21:59:59.999Z'), true);
  assert.equal(open({}, '2027-04-30T22:00:00Z'), false);
  assert.equal(open({}, '2027-05-01'), false);
  assert.equal(open({ joinedBeforeStart: false }, '2027-02-02'), false);
  assert.equal(open({ forfeited: true }, '2027-02-02'), false);
  assert.equal(open({ startsAt: null }, '2030-01-01'), true);
});

test('Gutschein: nur dauerhaft und genau 30 %', () => {
  const coupon = createStripeDouble().state.coupons['solooffice-beta-30'];
  assert.equal(isBetaCoupon(coupon, coupon.id), true);
  for (const changes of [{ percent_off: 50 }, { duration: 'once' }, { valid: false }, { max_redemptions: 10 }, { redeem_by: 1 }, { id: 'anderer' }, { applies_to: { products: ['prod_1'] } }]) {
    assert.equal(isBetaCoupon({ ...coupon, ...changes }, 'solooffice-beta-30'), false, JSON.stringify(changes));
  }
});

test('Zugang: Frist, Lesemodus, Vertragsende und kostenlose Zeit', () => {
  const now = new Date('2027-03-10');
  const startsAt = new Date('2027-02-01');
  const access = (row, options = {}) => accessFor(row, { startsAt, now, ...options });
  assert.equal(access({ status: null }, { startsAt: null }), 'active', 'vor dem Start unbegrenzt');
  assert.equal(access({ status: null }, { freeUntil: '2027-03-11' }), 'active');
  assert.equal(access({ status: null }, { freeUntil: '2027-03-10' }), 'ended', 'kostenlose Zeit abgelaufen');
  assert.equal(access({ status: null }), 'ended', 'nach dem Start ohne kostenlose Zeit');
  assert.equal(access({ status: 'active' }), 'active');
  assert.equal(access({ status: 'past_due', graceUntil: '2027-03-11' }), 'grace');
  assert.equal(access({ status: 'past_due', graceUntil: '2027-03-10' }), 'suspended');
  assert.equal(access({ status: 'unpaid', graceUntil: null }), 'suspended');
  assert.equal(access({ status: 'canceled', endedAt: '2027-03-01' }), 'ended');
  assert.equal(access({ status: 'canceled', endedAt: '2027-03-01' }, { freeUntil: '2027-05-01' }), 'active', 'gekündigt, Beta-Zeit läuft noch');
  assert.equal(access({ status: 'canceled', endedUnpaid: true, endedAt: '2027-01-15' }, { freeUntil: '2027-05-01' }), 'ended', 'unbezahlt beendet hat keine kostenlose Zeit');
  assert.equal(access({ status: 'canceled', endedAt: '2027-03-01' }, { startsAt: null }), 'active');
});

test('Kostenlose Zeit: Beta bis drei Monate nach dem Start, sonst 30 Tage ab Anlage', () => {
  const startsAt = new Date('2027-02-01T00:00:00Z');
  assert.equal(freeUntil({ joinedBeforeStart: true, createdAt: '2026-11-01', startsAt: null }), null);
  assert.equal(freeUntil({ joinedBeforeStart: true, createdAt: '2026-11-01', startsAt }).toISOString(), '2027-04-30T22:00:00.000Z');
  assert.equal(freeUntil({ joinedBeforeStart: true, createdAt: '2027-04-12T10:00:00Z', startsAt }).toISOString(), '2027-05-12T10:00:00.000Z');
  assert.equal(freeUntil({ joinedBeforeStart: false, createdAt: '2027-02-10T00:00:00Z', startsAt }).toISOString(), '2027-03-12T00:00:00.000Z');
  assert.equal(freeUntil({ joinedBeforeStart: false, createdAt: '2027-01-20T00:00:00Z', startsAt }).toISOString(), '2027-03-03T00:00:00.000Z', 'frühestens ab dem Start');
});

test('Erinnerungen: Beta 21 und 7 Tage, Testphase 7 und 1 Tag vorher', () => {
  const until = new Date('2027-05-01T00:00:00Z');
  const stage = (beta, iso) => freeReminderStage({ until, beta }, new Date(iso));
  assert.deepEqual(['2027-04-09', '2027-04-10', '2027-04-24', '2027-04-30T12:00Z', '2027-05-02'].map(day => stage(true, day)), [0, 1, 2, 2, 0]);
  assert.deepEqual(['2027-04-23', '2027-04-24', '2027-04-30', '2027-04-30T12:00Z'].map(day => stage(false, day)), [0, 1, 2, 2]);
  assert.equal(freeReminderStage({ until: null, beta: true }, new Date()), 0);
});

test('Maßgebliches Abo: laufend vor beendet, fremde Preise und unbezahlte Versuche zählen nicht', () => {
  const subscription = (id, status, created, price = 'price_solo') => ({ id, status, created, items: { data: [{ price: { id: price } }] } });
  assert.equal(pickSubscription([subscription('a', 'canceled', 9), subscription('b', 'past_due', 1)], plans).id, 'b');
  assert.equal(pickSubscription([subscription('a', 'canceled', 1), subscription('b', 'canceled', 2)], plans).id, 'b');
  assert.equal(pickSubscription([subscription('a', 'incomplete', 3), subscription('b', 'active', 2, 'price_roomverse')], plans), null);
  assert.equal(subscriptionState({ ...subscription('a', 'active', 1, 'price_team'), current_period_end: 1_800_000_000 }, plans).planId, 'team');
  const withAddon = { ...subscription('a', 'active', 1), items: { data: [{ price: { id: 'price_kurse' } }, { price: { id: 'price_team' } }] } };
  assert.equal(pickSubscription([withAddon], plans)?.id, 'a', 'Zusatzfunktion darf vor dem Tarif stehen');
  assert.equal(subscriptionState({ ...withAddon, current_period_end: 1_800_000_000 }, plans).planId, 'team');
});

test('Signatur: gültig, gefälscht, abgelaufen, Schlüsselwechsel', () => {
  const double = createStripeDouble();
  const { body, signature } = double.event('invoice.paid', {});
  const valid = value => verifyStripeSignature(Buffer.from(body), value, 'whsec_doppel');
  assert.equal(valid(signature), true);
  assert.equal(valid(signature.replace('v1=', `v1=${'0'.repeat(64)},v1=`)), true);
  assert.equal(verifyStripeSignature(Buffer.from(`${body} `), signature, 'whsec_doppel'), false);
  assert.equal(verifyStripeSignature(Buffer.from(body), signature, 'anderes'), false);
  assert.equal(valid(double.event('x', {}, { timestamp: 1 }).signature), false);
  assert.equal(valid('t=abc,v1=zz'), false);
  assert.equal(valid(undefined), false);
  assert.equal(encodeForm({ items: [{ price: 'p' }], a: { b: true }, leer: null }), 'items%5B0%5D%5Bprice%5D=p&a%5Bb%5D=true');
});

test('Einrichtung: legt Fehlendes einmal an, erkennt falsche Preise und hält Geheimnisse aus dem Protokoll', async () => {
  const store = { prices: [], coupons: [], tax_rates: [], 'billing_portal/configurations': [], webhook_endpoints: [] };
  const stripe = {
    get: async path => {
      const [, resource, id] = path.match(/^\/(billing_portal\/configurations|[a-z_]+)(?:\/(.+))?$/);
      if (!id) return { data: resource === 'prices' ? store.prices.slice(store.lookup ??= 0, (store.lookup += 1)) : store[resource] };
      const found = store[resource].find(entry => entry.id === id);
      if (!found) throw Object.assign(new Error('fehlt'), { code: 'resource_missing' });
      return found;
    },
    post: async (path, params) => {
      const resource = path.slice(1);
      const entry = { id: `${resource}_${store[resource].length}`, active: true, valid: true, secret: 'whsec_geheim', ...params };
      store[resource].push(entry);
      return entry;
    },
  };
  const first = await setupStripe(stripe, {}, { webhookUrl: 'https://app.example/api/stripe/webhook' });
  // Zwei Tarife und jede Zusatzfunktion im Katalog.
  const addons = EXTENSION_CATALOG.filter(item => item.billing === 'addon').length;
  assert.deepEqual(Object.values(store).slice(0, 5).map(list => list.length), [2 + addons, 1, 1, 1, 1]);
  assert.equal(first.result.STRIPE_WEBHOOK_SECRET, 'whsec_geheim');
  assert.doesNotMatch(first.log.join(), /whsec/);
  const second = await setupStripe(stripe, first.result, { webhookUrl: 'https://app.example/api/stripe/webhook' });
  assert.deepEqual(second.log, []);
  const withAddon = await setupStripe(stripe, first.result, { catalog: createExtensionCatalog([{ id: 'kurse', name: 'Kurse', description: 'Test', billing: 'addon', priceCents: 1000 }]) });
  assert.match(withAddon.result.STRIPE_ADDON_PRICES, /(?:^|,)kurse=prices_\d+$/);
  assert.equal(store.prices.at(-1).lookup_key, 'solooffice_addon_kurse_monat');
  store.prices[0].unit_amount = 900;
  await assert.rejects(setupStripe(stripe, first.result), /6 € netto/);
  const text = writeEnv('# Test\nSTRIPE_SECRET_KEY="sk_test_a"\nSTRIPE_PRICE_SOLO=\n', { STRIPE_PRICE_SOLO: 'price_$&1', STRIPE_TAX_RATE: 'txr' });
  assert.deepEqual(readEnv(text), { STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_PRICE_SOLO: 'price_$&1', STRIPE_TAX_RATE: 'txr' });
});
