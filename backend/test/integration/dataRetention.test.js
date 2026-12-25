import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool } from '../../database.js';
import { runDataRetention } from '../../services/dataRetention.js';
import { withOperatorScope } from '../../services/supportTickets.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Löschlauf-Integrationstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const workspace = randomUUID();
const suffix = randomUUID().slice(0, 8);
const mail = name => `${name}-${suffix}@example.invalid`;
const ENV = { SIGNUP_ENABLED: 'true', HOSTED_START_AT: '2027-02-01' };
// Andere Tests legen Zeilen mit der echten Uhrzeit an. Damit sie unberührt bleiben,
// liegen alle Daten hier weit in der Vergangenheit und der Lauf ebenso.
const NOW = new Date('2020-06-15T12:00:00Z');
const run = (now = NOW, env = ENV) => runDataRetention({ env, now });

const register = (name, { created, sent = created, verified = null, state = 'pending', workspaceId = null }) => pool.query(`
  INSERT INTO signup_registrations (email, name, created_at, updated_at, verification_sent_at, verified_at, provisioning_state, workspace_id)
  VALUES ($1, 'Kim', $2, $2, $3, $4, $5, $6)`, [mail(name), created, sent, verified, state, workspaceId]);
const remaining = async table => (await pool.query(`SELECT email FROM ${table} WHERE email LIKE $1 ORDER BY email`, [`%-${suffix}@example.invalid`])).rows.map(row => row.email.split(`-${suffix}`)[0]);

before(() => pool.query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [workspace, 'Fristen', `fristen-${suffix}`]));
after(async () => {
  try {
    for (const table of ['signup_registrations', 'beta_requests', 'users']) await pool.query(`DELETE FROM ${table} WHERE email LIKE $1`, [`%-${suffix}@example.invalid`]);
  } finally { await cleanupFinanceWorkspaces([workspace]); }
});

test('Registrierungen: nur unbestätigte nach 30 Tagen und Reste gelöschter Konten', async () => {
  await register('alt', { created: '2020-05-10T12:00:00Z' });
  await register('frisch', { created: '2020-05-20T12:00:00Z' });
  await register('erneut', { created: '2020-04-01T12:00:00Z', sent: '2020-06-01T12:00:00Z' });
  await register('kunde', { created: '2020-01-01T12:00:00Z', verified: '2020-01-01T13:00:00Z', state: 'created', workspaceId: workspace });
  await register('wartet', { created: '2020-01-01T12:00:00Z', verified: '2020-01-01T13:00:00Z', state: 'failed' });
  await register('weg', { created: '2020-01-01T12:00:00Z', verified: '2020-01-01T13:00:00Z', state: 'created' });
  await register('konto', { created: '2020-01-01T12:00:00Z', verified: '2020-01-01T13:00:00Z', state: 'created' });
  await pool.query("INSERT INTO users (email, password_hash) VALUES ($1, 'x')", [mail('konto')]);
  await run();
  assert.deepEqual(await remaining('signup_registrations'), ['erneut', 'frisch', 'konto', 'kunde', 'wartet']);
});

test('Support: zwölf Monate nach Abschluss samt Nachrichten, offene nie', async () => {
  const ticket = (subject, status, resolved, closed) => withOperatorScope(async client => {
    const { id } = (await client.query(`INSERT INTO support_tickets (workspace_id, subject, status, resolved_at, closed_at, created_at)
      VALUES ($1, $2, $3, $4, $5, '2018-01-01') RETURNING id`, [workspace, subject, status, resolved, closed])).rows[0];
    await client.query("INSERT INTO support_messages (ticket_id, workspace_id, author_type, body) VALUES ($1, $2, 'customer', 'Hallo')", [id, workspace]);
  });
  await ticket('gelöst alt', 'resolved', '2019-06-14T12:00:00Z', null);
  await ticket('geschlossen alt', 'closed', null, '2019-06-14T12:00:00Z');
  await ticket('gelöst neu', 'resolved', '2019-06-16T12:00:00Z', null);
  await ticket('offen alt', 'open', null, null);
  await run();
  const rows = await withOperatorScope(async client => (await client.query(`SELECT t.subject, COUNT(m.id)::int AS messages FROM support_tickets t
    JOIN support_messages m ON m.workspace_id = t.workspace_id AND m.ticket_id = t.id WHERE t.workspace_id = $1 GROUP BY t.subject ORDER BY t.subject`, [workspace])).rows);
  assert.deepEqual(rows, [{ subject: 'gelöst neu', messages: 1 }, { subject: 'offen alt', messages: 1 }]);
});

test('Beta-Anfragen: bis zwölf Monate nach dem Start bleibt alles, danach nur Neueres', async () => {
  const env = { ...ENV, HOSTED_START_AT: '2019-02-01' };
  const request = (name, created) => pool.query("INSERT INTO beta_requests (kind, email, created_at) VALUES ('warteliste', $1, $2)", [mail(name), created]);
  await request('vorher', '2018-12-01T12:00:00Z');
  await request('imjahr', '2020-01-10T12:00:00Z');
  await request('spaeter', '2020-02-10T12:00:00Z');
  await run(new Date('2020-01-31T12:00:00Z'), env);
  assert.equal((await remaining('beta_requests')).length, 3);
  await run(new Date('2020-02-01T12:00:00Z'), env);
  assert.deepEqual(await remaining('beta_requests'), ['spaeter']);
  await run(NOW, { SIGNUP_ENABLED: 'true' });
  assert.deepEqual(await remaining('beta_requests'), ['spaeter']);
});
