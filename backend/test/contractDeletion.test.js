import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { BP_DASHBOARD_BASIS, createBpDashboardApp } from '../bpDashboardListener.js';
import { listeLoeschungen, loescheWorkspace } from '../services/contractDeletion.js';
import { createBillingService } from '../services/billing.js';
import { systemMails } from '../services/emailTemplates.js';
import { assembleKennzahlen } from '../services/bpKennzahlen.js';

const LESEN = 'a'.repeat(64);
const ADMIN = 'b'.repeat(64);
const hash = token => createHash('sha256').update(token).digest();
const WS = '11111111-1111-4111-8111-111111111111';
const VORGANG = '22222222-2222-4222-8222-222222222222';

test('Löschliste: nur mit Admin-Schlüssel, Löschen nur mit vollständigen Angaben', async () => {
  const calls = [];
  const dienst = {
    listeLoeschungen: async () => ({ abrechnungAktiv: true, eintraege: [] }),
    loescheWorkspace: async args => {
      calls.push(args);
      if (args.name === 'Läuft') throw Object.assign(new Error('läuft'), { status: 409 });
      return { geloescht: true, vorgangId: args.vorgangId, workspaceId: args.workspaceId };
    },
  };
  const server = createBpDashboardApp({ leseHash: hash(LESEN), adminHash: hash(ADMIN), dienst }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}${BP_DASHBOARD_BASIS}/loeschungen`;
  const get = token => fetch(base, { headers: { authorization: `Bearer ${token}` } });
  const post = (body, id = WS, token = ADMIN) => fetch(`${base}/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const body = { vorgangId: VORGANG, name: ' Muster ', akteur: 'steffen' };
  try {
    assert.equal((await get(LESEN)).status, 401);
    assert.equal((await get(ADMIN)).status, 200);
    assert.equal((await post(body, WS, LESEN)).status, 401);
    for (const wrong of [{ ...body, name: '' }, { ...body, name: undefined }, { ...body, vorgangId: 'x' }, { ...body, akteur: '' }, { ...body, sofort: true }]) assert.equal((await post(wrong)).status, 400);
    assert.equal((await post(body, 'x')).status, 400);
    assert.equal(calls.length, 0);
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(calls, [{ workspaceId: WS, vorgangId: VORGANG, name: 'Muster', akteur: 'steffen' }]);
    assert.equal((await post({ ...body, name: 'Läuft' })).status, 409);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Ohne eingerichtete Abrechnung: leere Liste, nichts löschbar', async () => {
  const sql = [];
  const client = { query: async text => { sql.push(text); return { rows: /INSERT INTO bp_/.test(text) ? [{ vorgang_id: VORGANG }] : /SELECT name/.test(text) ? [{ name: 'Muster' }] : [] }; }, release() {} };
  const db = { connect: async () => client, query: client.query };
  const billing = createBillingService({ env: {}, db });
  assert.deepEqual(await listeLoeschungen({ billing }), { abrechnungAktiv: false, eintraege: [] });
  let files = 0;
  await assert.rejects(loescheWorkspace({ workspaceId: WS, vorgangId: VORGANG, name: 'Muster', akteur: 'steffen' }, { db, billing, removeFiles: async () => { files += 1; } }), error => error.status === 409);
  assert.equal(sql.at(-1), 'ROLLBACK');
  assert.ok(!sql.some(text => /^\s*DELETE/.test(text)));
  assert.equal(files, 0);
});

test('Mail zum Lesemodus nennt das Löschdatum nur bei beendetem Abo', () => {
  const deletableFrom = new Date('2027-06-30T22:30:00Z');
  const input = { email: 'a@example.invalid', link: 'https://app.example.test' };
  for (const beta of [false, true]) {
    const { text, html } = systemMails.freePeriodEnded({ ...input, beta, deletableFrom });
    assert.match(text, /bleiben Ihre Daten im Lesemodus gespeichert, bis der Vertrag gekündigt wird/);
    for (const body of [text, html]) assert.doesNotMatch(body, /löschen wir|01\.07\.2027/);
  }
  assert.match(systemMails.billingLocked({ ...input, ended: true, deletableFrom }).text, /Ab dem 01\.07\.2027 löschen wir/);
  assert.doesNotMatch(systemMails.billingLocked(input).text, /löschen/);
});

test('Kennzahlen warnen bei fälligen Löschungen', () => {
  const result = assembleKennzahlen({ data: { loeschungen: { faellig: 2, faellig_seit: new Date('2027-01-01') } }, failed: new Set(), umgebung: 'prod', version: 'x', now: new Date('2027-01-02') });
  assert.deepEqual(result.warnungen.map(entry => [entry.id, entry.text]), [['loeschung_faellig', '2 Arbeitsbereiche sind nach Vertragsende zu löschen.']]);
});
