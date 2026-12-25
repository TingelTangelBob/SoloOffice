import test from 'node:test';
import assert from 'node:assert/strict';
import { runDataRetention } from '../services/dataRetention.js';

function fakeDb(rowCount = 0) {
  const calls = [];
  return { calls, connect: async () => ({ query: async (sql, values) => { calls.push({ sql, values }); return { rows: [], rowCount: /DELETE/.test(sql) ? rowCount : 0 }; }, release() {} }) };
}
const deletes = db => db.calls.filter(call => /^DELETE/.test(call.sql.trim()));

test('Selbstbetrieb: der Löschlauf fasst die Datenbank nicht an', async () => {
  const db = fakeDb();
  assert.equal(await runDataRetention({ db, env: {} }), null);
  assert.equal(db.calls.length, 0);
});

test('Ohne Startdatum bleiben Beta-Anfragen stehen, der Rest läuft in einer Transaktion', async () => {
  const db = fakeDb(2);
  const deleted = await runDataRetention({ db, env: { SIGNUP_ENABLED: 'true' } });
  assert.deepEqual(deleted, { unconfirmedRegistrations: 2, registrationsWithoutAccount: 2, supportTickets: 2, betaRequests: 0 });
  assert.equal(deletes(db).length, 3);
  assert.equal(db.calls.at(-1).sql, 'COMMIT');
});

test('Mit Startdatum gehört die Regel für Beta-Anfragen dazu', async () => {
  const db = fakeDb();
  await runDataRetention({ db, env: { SIGNUP_ENABLED: 'true', HOSTED_START_AT: '2027-02-01' } });
  assert.equal(deletes(db).at(-1).values[1].toISOString(), '2027-01-31T23:00:00.000Z');
});
