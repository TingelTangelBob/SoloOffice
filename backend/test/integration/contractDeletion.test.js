import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool } from '../../database.js';
import { createBillingService } from '../../services/billing.js';
import { leseKennzahlen } from '../../services/bpKennzahlen.js';
import { listeLoeschungen, loescheWorkspace } from '../../services/contractDeletion.js';
import { createStripeClient } from '../../services/stripeClient.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { STRIPE_TEST_ENV, createStripeDouble } from '../helpers/stripeDouble.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Löschlisten-Tests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const DAY = 86_400_000;
const PROFILE = { legalName: 'Muster', contactName: '', billingEmail: 'rechnung@example.invalid', vatId: '', addressLine1: 'Weg 1', addressLine2: '', postalCode: '50667', city: 'Köln', countryCode: 'DE', purchaseOrderRef: '' };
const workspaces = [];
const users = [];
const operations = [];
let clock;
let stripe;
let mails;
let removed;

// Der Start liegt fünf Monate zurück: Beta-Zeit und Testphase sind für alte Workspaces vorbei.
const HOSTED_START_AT = new Date(Date.now() - 150 * DAY).toISOString().slice(0, 10);
const service = (env = {}) => createBillingService({
  env: { ...STRIPE_TEST_ENV, HOSTED_START_AT, ...env }, db: pool, now: () => clock, send: async mail => { mails.push(mail); },
  client: createStripeClient({ secretKey: 'sk_test_doppel', fetchImpl: stripe.fetch }),
});
const later = days => { clock = new Date(clock.getTime() + days * DAY); };
const exists = async (table, id) => (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length === 1;

async function user() {
  const id = randomUUID();
  users.push(id);
  await pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'x')", [id, `loeschliste-${id}@example.invalid`]);
  return id;
}
async function workspace(name, { ageDays = 60, members } = {}) {
  const id = randomUUID();
  workspaces.push(id);
  await pool.query('INSERT INTO workspaces (id, name, slug, created_at) VALUES ($1, $2, $3, $4)', [id, name, `loeschliste-${id}`, new Date(Date.now() - ageDays * DAY)]);
  for (const [index, member] of (members || [await user()]).entries()) {
    await pool.query('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)', [id, member, index ? 'member' : 'owner']);
  }
  await runWithRequestContext({ workspaceId: id }, () => pool.query("INSERT INTO customers (name, customer_number, address, city, postal_code, country, workspace_id) VALUES ('Muster', $2, 'Weg 1', 'Köln', '50667', 'Deutschland', $1)", [id, `L-${id.slice(0, 8)}`]));
  return id;
}
async function book(billing, id) {
  await billing.saveProfile(id, PROFILE);
  await billing.checkout(id, 'solo');
  const subscription = stripe.pay((await pool.query('SELECT checkout_session_id FROM workspace_billing WHERE workspace_id = $1', [id])).rows[0].checkout_session_id);
  await billing.syncWorkspace(id);
  return subscription;
}
const entry = async (billing, id) => (await listeLoeschungen({ billing })).eintraege.find(item => item.id === id);
function remove(billing, workspaceId, name, vorgangId = randomUUID()) {
  operations.push(vorgangId);
  return loescheWorkspace({ workspaceId, vorgangId, name, akteur: 'steffen' }, { db: pool, billing, removeFiles: async id => { removed.push(id); } });
}
const refused = (promise, status) => assert.rejects(promise, error => { assert.equal(error.status, status, error.stack); return true; });

beforeEach(() => { clock = new Date(); mails = []; removed = []; stripe = createStripeDouble({ now: () => Math.floor(clock.getTime() / 1000) }); });
after(async () => {
  try {
    for (const id of workspaces) await runWithRequestContext({ workspaceId: id }, () => pool.query('DELETE FROM customers WHERE workspace_id = $1', [id]));
    await pool.query('DELETE FROM control_plane_audit_events WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await pool.query('DELETE FROM bp_dashboard_operations WHERE vorgang_id = ANY($1::uuid[])', [operations]);
    await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [workspaces]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
  } finally { await pool.end(); }
});

for (const [name, ageDays] of [['Testphase', 60], ['Beta', 200]]) {
  test(`${name} vorbei: Lesemodus ohne Löschung, auch nach langer Zeit`, async () => {
    const billing = service();
    const id = await workspace('Probiert', { ageDays });
    const due = async () => (await leseKennzahlen({ now: new Date(clock.getTime() + 400 * DAY) })).warnungen.filter(item => item.id === 'loeschung_faellig');
    const before = await due();
    await billing.maintain({ workspaceIds: [id] });
    assert.equal((await pool.query('SELECT suspended_at FROM workspaces WHERE id = $1', [id])).rows[0].suspended_at instanceof Date, true);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, name === 'Beta' ? /Beta-Zeit/ : /Testphase/);
    assert.doesNotMatch(mails[0].text, /löschen wir/);
    assert.deepEqual(await due(), before);
    later(400);
    assert.equal(await entry(billing, id), undefined);
    await refused(remove(billing, id, 'Probiert'), 409);
    assert.equal(await exists('workspaces', id), true);

    // Wer danach bucht und kündigt, hat ein beendetes Abo wie jeder andere.
    const subscription = await book(billing, id);
    stripe.cancel(subscription);
    await billing.syncWorkspace(id);
    assert.equal((await entry(billing, id)).grund, 'gekuendigt');
    later(31);
    assert.equal((await entry(billing, id)).faellig, true);
  });
}

test('Abo gekündigt: 30 Tage Lesemodus, dann löschbar, aber nur mit richtigem Namen', async () => {
  const billing = service();
  const [owner, shared] = [await user(), await user()];
  const id = await workspace('Alte Firma', { members: [owner] });
  const other = await workspace('Andere Firma', { ageDays: 1, members: [shared] });
  stripe.cancel(await book(billing, id));
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')", [id, shared]);
  mails = [];
  await billing.maintain({ workspaceIds: [id, other] });
  await billing.syncWorkspace(id);
  assert.match(mails[0].text, /löschen wir den Arbeitsbereich endgültig/);

  const listed = await entry(billing, id);
  assert.deepEqual([listed.grund, listed.faellig, listed.name], ['gekuendigt', false, 'Alte Firma']);
  assert.equal(new Date(listed.loeschenBis) - new Date(listed.loeschbarAb), 30 * DAY);
  assert.equal(await entry(billing, other), undefined, 'laufende Testphase steht nicht in der Liste');
  later(29.9);
  await refused(remove(billing, id, 'Alte Firma'), 409);
  later(0.2);
  assert.equal((await entry(billing, id)).faellig, true);
  const warnings = (await leseKennzahlen({ now: clock })).warnungen.map(item => item.id);
  assert.ok(warnings.includes('loeschung_faellig'));
  await refused(remove(billing, id, 'Alte'), 400);
  assert.equal(await exists('workspaces', id), true);

  const vorgang = randomUUID();
  await remove(billing, id, 'Alte Firma', vorgang);
  assert.deepEqual([await exists('workspaces', id), await exists('workspaces', other)], [false, true]);
  assert.deepEqual([await exists('users', owner), await exists('users', shared)], [false, true], 'Konto mit weiterem Workspace bleibt');
  assert.equal((await pool.query('SELECT 1 FROM workspace_billing WHERE workspace_id = $1', [id])).rows.length, 0);
  const customers = await runWithRequestContext({ workspaceId: id }, () => pool.query('SELECT 1 FROM customers WHERE workspace_id = $1', [id]));
  assert.equal(customers.rows.length, 0);
  assert.deepEqual(removed, [id]);
  const audit = (await pool.query("SELECT next_state, reason FROM control_plane_audit_events WHERE workspace_id = $1 AND operation = 'delete'", [id])).rows;
  assert.equal(audit.length, 1);
  assert.doesNotMatch(audit[0].reason, /Firma|@/);

  assert.equal((await remove(billing, id, 'Alte Firma', vorgang)).geloescht, true, 'Wiederholung derselben Anfrage');
  await refused(remove(billing, other, 'Andere Firma', vorgang), 409);
  await refused(remove(billing, id, 'Alte Firma'), 404);
});

test('Laufende, wieder gebuchte und von Hand entsperrte Workspaces lassen sich nicht löschen', async () => {
  const billing = service();
  const paying = await workspace('Zahlt');
  await book(billing, paying);
  const returning = await workspace('Kommt zurück');
  const subscription = await book(billing, returning);
  stripe.cancel(subscription);
  await billing.syncWorkspace(returning);
  assert.equal((await entry(billing, returning)).grund, 'gekuendigt');
  const kept = await workspace('Kulanz');
  await billing.maintain({ workspaceIds: [kept] });
  await pool.query('UPDATE workspaces SET suspended_at = NULL, suspended_reason = NULL WHERE id = $1', [kept]);
  later(40);

  await refused(remove(billing, paying, 'Zahlt'), 409);
  await refused(remove(billing, kept, 'Kulanz'), 409);
  assert.equal(await entry(billing, kept), undefined);

  // Offener Bezahlvorgang, danach eine Zahlung, von der die App noch nichts weiß.
  await billing.checkout(returning, 'solo');
  await refused(remove(billing, returning, 'Kommt zurück'), 409);
  stripe.pay((await pool.query('SELECT checkout_session_id FROM workspace_billing WHERE workspace_id = $1', [returning])).rows[0].checkout_session_id);
  await refused(remove(billing, returning, 'Kommt zurück'), 409);
  for (const id of [paying, returning, kept]) assert.equal(await exists('workspaces', id), true);
  assert.deepEqual(removed, []);
});

test('Ist Stripe nicht erreichbar, wird nicht gelöscht; danach geht es', async () => {
  const billing = service();
  const id = await workspace('Gekündigt');
  stripe.cancel(await book(billing, id));
  await billing.syncWorkspace(id);
  later(31);
  stripe.state.offline = true;
  await assert.rejects(remove(billing, id, 'Gekündigt'));
  assert.equal(await exists('workspaces', id), true);
  stripe.state.offline = false;
  await remove(billing, id, 'Gekündigt');
  assert.equal(await exists('workspaces', id), false);
});

test('Zahlungsausfall: solange die Zahlung nur offen ist, steht nichts in der Liste', async () => {
  const billing = service();
  const id = await workspace('Offen');
  stripe.fail(await book(billing, id), { daysAgo: 20 });
  await billing.syncWorkspace(id);
  later(60);
  assert.equal(await entry(billing, id), undefined);
  await refused(remove(billing, id, 'Offen'), 409);
});
