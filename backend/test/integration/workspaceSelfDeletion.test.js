import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';

import { pool } from '../../database.js';
import { requireAuth } from '../../middleware/auth.js';
import { workspaceSuspensionGuard } from '../../middleware/workspaceSuspension.js';
import workspacesRouter from '../../routes/workspaces.js';
import { deleteWorkspaceData } from '../../services/workspaceDeletion.js';
import { hashOpaqueToken, hashPassword } from '../../utils/auth.js';
import { BILLING_LOCK_REASON } from '../../utils/billingConfig.js';
import { runWithRequestContext } from '../../utils/requestContext.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Tests zur Selbstlöschung dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const PASSWORD = 'ein-langes-Passwort';
const workspaces = [];
const users = [];
const environment = {};
let passwordHash;
let server;

before(async () => {
  for (const key of ['SOLOOFFICE_HOSTED', 'WORKSPACE_SELF_SERVICE']) environment[key] = process.env[key];
  passwordHash = await hashPassword(PASSWORD);
  const app = express();
  app.use('/api', express.json(), requireAuth, workspaceSuspensionGuard);
  app.use('/api/workspaces', workspacesRouter);
  server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
});
beforeEach(() => { process.env.SOLOOFFICE_HOSTED = 'true'; delete process.env.WORKSPACE_SELF_SERVICE; });
after(async () => {
  for (const [key, value] of Object.entries(environment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await new Promise(resolve => server.close(resolve));
  const client = await pool.connect();
  try {
    for (const id of workspaces) await runWithRequestContext({ workspaceId: id }, () => deleteWorkspaceData(client, id));
    await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
  } finally { client.release(); await pool.end(); }
});

async function user() {
  const id = randomUUID();
  users.push(id);
  await pool.query('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)', [id, `selbst-${id}@example.invalid`, passwordHash]);
  return id;
}
async function workspace(owner, { reason = null, name = 'Meine Firma' } = {}) {
  const id = randomUUID();
  workspaces.push(id);
  await pool.query('INSERT INTO workspaces (id, name, slug, suspended_at, suspended_reason) VALUES ($1, $2, $3, $4, $5)', [id, name, `selbst-${id}`, reason ? new Date() : null, reason]);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [id, owner]);
  await runWithRequestContext({ workspaceId: id }, () => pool.query("INSERT INTO customers (name, customer_number, address, city, postal_code, country, workspace_id) VALUES ('Muster', $2, 'Weg 1', 'Köln', '50667', 'Deutschland', $1)", [id, `S-${id.slice(0, 8)}`]));
  return id;
}
async function remove(workspaceId, userId, body = {}) {
  const token = randomUUID();
  await pool.query("INSERT INTO sessions (id, user_id, workspace_id, token_hash, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 hour')", [randomUUID(), userId, workspaceId, hashOpaqueToken(token)]);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/workspaces/${workspaceId}`, {
    method: 'DELETE', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: PASSWORD, workspaceName: 'Meine Firma', deleteAccount: true, ...body }),
  });
  return { status: response.status, body: await response.json() };
}
const exists = async (table, id) => (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length === 1;

for (const reason of [null, BILLING_LOCK_REASON]) {
  test(`Letzter Workspace gehostet${reason ? ' im Lesemodus' : ''}: löscht Daten und Konto nach Bestätigung`, async () => {
    const owner = await user();
    const id = await workspace(owner, { reason });
    // Eine Einladung in einen fremden Workspace darf das Löschen des Kontos nicht aufhalten.
    const foreign = await workspace(await user());
    await pool.query("INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at) VALUES ($1, $2, 'x@example.invalid', 'member', $3, $4, NOW(), NOW())", [randomUUID(), foreign, randomUUID(), owner]);

    const unconfirmed = await remove(id, owner, { deleteAccount: undefined });
    assert.deepEqual([unconfirmed.status, unconfirmed.body.code], [409, 'LAST_WORKSPACE_DELETES_ACCOUNT']);
    assert.equal((await remove(id, owner, { currentPassword: 'falsch-falsch' })).status, 400);
    assert.equal((await remove(id, owner, { workspaceName: 'Andere' })).status, 400);
    assert.deepEqual([await exists('workspaces', id), await exists('users', owner)], [true, true]);

    const done = await remove(id, owner);
    assert.deepEqual([done.status, done.body], [200, { signedOut: true, workspace: null, workspaces: [] }]);
    assert.deepEqual([await exists('workspaces', id), await exists('users', owner), await exists('workspaces', foreign)], [false, false, true]);
    const customers = await runWithRequestContext({ workspaceId: id }, () => pool.query('SELECT 1 FROM customers WHERE workspace_id = $1', [id]));
    assert.equal(customers.rows.length, 0);
  });
}

test('Mit weiterem Workspace bleibt das Konto bestehen', async () => {
  const owner = await user();
  const id = await workspace(owner);
  const other = await workspace(owner, { name: 'Zweite Firma' });
  const done = await remove(id, owner);
  assert.deepEqual([done.status, done.body.signedOut, done.body.workspace.id], [200, false, other]);
  assert.deepEqual([await exists('workspaces', id), await exists('users', owner)], [false, true]);
});

test('Betreibersperre, laufendes Abo, weitere Mitglieder und eigener Server verhindern das Löschen', async () => {
  const locked = await user();
  const lockedWorkspace = await workspace(locked, { reason: 'Missbrauch' });
  assert.equal((await remove(lockedWorkspace, locked)).status, 403);

  const paying = await user();
  const paidWorkspace = await workspace(paying, { reason: BILLING_LOCK_REASON });
  await pool.query("INSERT INTO workspace_billing (workspace_id, livemode, stripe_customer_id, stripe_subscription_id, status) VALUES ($1, TRUE, $2, $3, 'past_due')", [paidWorkspace, `cus_${paidWorkspace}`, `sub_${paidWorkspace}`]);
  assert.equal((await remove(paidWorkspace, paying)).status, 503);

  const leader = await user();
  const team = await workspace(leader);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')", [team, await user()]);
  assert.equal((await remove(team, leader)).body.code, 'WORKSPACE_HAS_MEMBERS');

  process.env.SOLOOFFICE_HOSTED = 'false';
  const selfHoster = await user();
  const own = await workspace(selfHoster);
  assert.equal((await remove(own, selfHoster)).body.code, 'LAST_WORKSPACE');

  for (const [id, owner] of [[lockedWorkspace, locked], [paidWorkspace, paying], [team, leader], [own, selfHoster]]) {
    assert.deepEqual([await exists('workspaces', id), await exists('users', owner)], [true, true]);
  }
});
