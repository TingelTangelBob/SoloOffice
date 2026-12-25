import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTENSION_CATALOG, createExtensionCatalog, extensionAccess, getExtensionDefinition, workspaceExtension } from '../shared/extensions.js';
import { isExtensionEnabled, requireExtension } from '../middleware/extensions.js';
import { createExtensionAccessService } from '../services/extensionAccess.js';
import { parseGrantArguments } from '../scripts/grantExtension.js';
import { billingConfiguration } from '../utils/billingConfig.js';
import { STRIPE_TEST_ENV } from './helpers/stripeDouble.js';

const base = { id: 'basis', name: 'Basis', description: 'Test' };
const addon = { id: 'kurse', name: 'Kurse', description: 'Test', billing: 'addon', priceCents: 1000 };
const catalog = createExtensionCatalog([base, addon]);
const kurse = getExtensionDefinition('kurse', catalog);
const respond = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } });

test('Katalog enthält Legacy-Module ohne zusätzliche Speicherfelder', () => {
  assert.deepEqual(EXTENSION_CATALOG.filter(item => item.legacyCompanyField).map(item => item.id), ['jobTracking', 'quotes', 'reporting']);
  assert.equal(getExtensionDefinition('taxes').legacyCompanyField, undefined);
  assert.equal(getExtensionDefinition('unbekannt'), null);
});

test('Katalog weist fehlerhafte Definitionen beim Start ab', () => {
  for (const [definitions, message] of [
    [[base, base], /doppelt/],
    [[{ ...base, id: 'Mit Leerzeichen' }], /ungültige ID/],
    [[{ ...base, description: '' }], /fehlt/],
    [[{ ...addon, priceCents: null }], /ohne Preis/],
    [[{ ...base, priceCents: 100 }], /nur für Zusatzfunktionen/],
    [[{ ...base, billing: 'gratis' }], /Abrechnungsart/],
    [[{ ...base, requires: ['fehlt'] }], /unbekannte Abhängigkeit/],
    [[{ ...base, requires: ['kurse'] }, { ...addon, requires: ['basis'] }], /im Kreis/],
  ]) assert.throws(() => createExtensionCatalog(definitions), message);
});

test('Zugang: enthalten und Selbsthosting immer, gehostet nur kostenlose Zeit, Buchung oder Freischaltung', () => {
  const now = new Date('2027-06-10');
  const reason = context => { const { allowed, reason: why } = extensionAccess(kurse, context, now); return [allowed, why]; };
  const entry = (source, endsAt = null, extensionId = 'kurse') => ({ hosted: true, billingEnabled: true, entitlements: [{ extensionId, source, endsAt }] });
  assert.equal(extensionAccess(getExtensionDefinition('basis', catalog), { hosted: true }).allowed, true);
  assert.deepEqual(reason({ hosted: false }), [true, 'selfhosted']);
  assert.deepEqual(reason({ hosted: true, billingEnabled: false }), [true, 'trial']);
  assert.deepEqual(reason({ hosted: true, billingEnabled: true, free: true }), [true, 'trial']);
  assert.deepEqual(reason({ hosted: true, billingEnabled: true, free: false }), [false, 'booking_required']);
  assert.deepEqual(reason(entry('stripe')), [true, 'booked']);
  assert.deepEqual(reason(entry('stripe', '2027-06-11')), [true, 'booked'], 'gekündigt, noch bezahlt');
  assert.deepEqual(reason(entry('stripe', '2027-06-10')), [false, 'booking_required']);
  assert.deepEqual(reason(entry('grant')), [true, 'granted']);
  assert.deepEqual(reason(entry('stripe', null, 'andere')), [false, 'booking_required']);
  assert.deepEqual(reason({}), [false, 'booking_required'], 'ohne Kontext keine Freigabe');
  assert.equal(extensionAccess(null).allowed, false);
});

test('API-Ansicht: Preis und Lesemodus nur bei Zusatzfunktionen', () => {
  const taxes = workspaceExtension(getExtensionDefinition('taxes'), { enabled: true, accepted_at: '2026-10-09T00:00:00Z' });
  assert.deepEqual([taxes.enabled, taxes.available, taxes.readOnly, taxes.price, taxes.requiresConsent, taxes.acceptedAt], [true, true, false, null, true, '2026-10-09T00:00:00Z']);
  const expired = workspaceExtension(kurse, { enabled: true }, extensionAccess(kurse, { hosted: true, billingEnabled: true }), { bookable: true, discountPercent: 30 });
  assert.deepEqual([expired.available, expired.readOnly, expired.bookable, expired.price], [false, true, true, { cents: 1000, currency: 'EUR', interval: 'month', discountPercent: 30 }]);
  assert.equal(workspaceExtension(kurse, {}, extensionAccess(kurse, { hosted: false })).price, null, 'Selbsthoster sehen keinen Preis');
});

test('Extension-Status fragt ausschließlich den jeweiligen Workspace ab', async () => {
  const calls = [];
  const queryFn = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [{ enabled: true }] };
  };
  assert.equal(await isExtensionEnabled('workspace-1', 'taxes', queryFn), true);
  assert.match(calls[0].sql, /workspace_id = \$1 AND extension_id = \$2/);
  assert.deepEqual(calls[0].params, ['workspace-1', 'taxes']);
  assert.equal(await isExtensionEnabled('workspace-1', 'missing', queryFn), false);
});

test('requireExtension antwortet bei ausgeschaltetem Modul mit dem vereinbarten 403-Code', async () => {
  const response = respond();
  await requireExtension('taxes', async () => ({ rows: [{ enabled: false }] }))({ auth: { workspaceId: 'w1' }, method: 'GET' }, response, error => { throw error; });
  assert.deepEqual([response.statusCode, response.payload.code], [403, 'EXTENSION_DISABLED']);
  assert.throws(() => requireExtension('taxse'), /Unbekannte Erweiterung/);
});

test('Nicht mehr gebucht: Lesen geht weiter, Schreiben nicht', async () => {
  let allowed = false;
  const middleware = requireExtension('kurse', async () => ({ rows: [{ enabled: true }] }), { service: { catalog, access: async () => ({ allowed }) } });
  const call = async method => {
    const response = respond();
    let passed = false;
    await middleware({ auth: { workspaceId: 'w1' }, method }, response, error => { if (error) throw error; passed = true; });
    return passed || response.payload.code;
  };
  assert.equal(await call('GET'), true);
  assert.equal(await call('POST'), 'EXTENSION_BOOKING_REQUIRED');
  allowed = true;
  assert.equal(await call('POST'), true);
});

test('Selbsthosting und Kataloge ohne Zusatzfunktion brauchen weder Datenbank noch Stripe', async () => {
  const fail = () => { throw new Error('unerwartete Abfrage'); };
  const options = { db: { query: fail }, billing: { addonState: fail } };
  const own = await createExtensionAccessService({ ...options, env: { SIGNUP_ENABLED: 'false' }, catalog }).overview('w1');
  assert.equal(own.get('kurse').access.reason, 'selfhosted');
  const hosted = await createExtensionAccessService({ ...options, env: { SOLOOFFICE_HOSTED: 'true' }, catalog: createExtensionCatalog([base]) }).overview('w1');
  assert.equal(hosted.get('basis').access.allowed, true);
});

test('Buchbar ist nur eine Zusatzfunktion mit hinterlegtem Stripe-Preis', () => {
  assert.deepEqual(billingConfiguration(STRIPE_TEST_ENV, catalog).addons, []);
  const { addons } = billingConfiguration({ ...STRIPE_TEST_ENV, STRIPE_ADDON_PRICES: ' kurse=price_kurse, basis=price_x,kaputt' }, catalog);
  assert.deepEqual(addons, [{ id: 'kurse', name: 'Kurse', priceCents: 1000, stripePriceId: 'price_kurse' }]);
});

test('Freischaltung per Skript: letzter Tag zählt mit, nur Zusatzfunktionen', () => {
  assert.equal(parseGrantArguments(['muster', 'kurse'], catalog).endsAt, null);
  assert.equal(parseGrantArguments(['muster', 'kurse', '--until', '2027-03-28'], catalog).endsAt.toISOString(), '2027-03-28T22:00:00.000Z');
  assert.equal(parseGrantArguments(['muster', 'kurse', '--revoke'], catalog).revoke, true);
  for (const args of [[], ['muster', 'basis'], ['muster', 'fehlt'], ['muster', 'kurse', '--until', '2027-02-30'], ['muster', 'kurse', '--until']]) assert.throws(() => parseGrantArguments(args, catalog));
});
