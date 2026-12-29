import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { ANFRAGEN_PRO_MINUTE, BP_DASHBOARD_BASIS, createBpDashboardApp } from '../bpDashboardListener.js';
import { listeKunden, setzeWorkspaceStatus, statusAnfrageHash } from '../services/bpDashboard.js';
import { ControlPlaneOperationError } from '../services/controlPlaneWorkspaces.js';
import { leseBpDashboardKonfiguration } from '../utils/bpDashboardConfig.js';

const LESEN = 'a'.repeat(64);
const ADMIN = 'b'.repeat(64);
const hash = token => createHash('sha256').update(token).digest();
const hex = token => hash(token).toString('hex');
const WS = '11111111-1111-4111-8111-111111111111';
const VORGANG = '22222222-2222-4222-8222-222222222222';

function dienstAttrappe(overrides = {}) {
  const aufrufe = [];
  return {
    aufrufe,
    listeKunden: async args => { aufrufe.push(['kunden', args]); return { verfuegbar: true, kunden: [], nextCursor: null }; },
    listeWorkspaces: async () => ({ workspaces: [{ id: WS, name: 'Muster', status: 'active' }] }),
    setzeWorkspaceStatus: async args => {
      aufrufe.push(['status', args]);
      return { verfuegbar: true, vorgangId: args.vorgangId, workspace: { id: args.workspaceId, status: args.status } };
    },
    ...overrides,
  };
}

async function mitServer(optionen, ablauf) {
  const app = createBpDashboardApp({ leseHash: hash(LESEN), adminHash: hash(ADMIN), ...optionen });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const basis = `http://127.0.0.1:${server.address().port}`;
  try {
    await ablauf((pfad, { token, ...init } = {}) => fetch(`${basis}${pfad}`, {
      ...init,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) },
    }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const statusBody = (extra = {}) => JSON.stringify({ vorgangId: VORGANG, reason: 'Zahlung offen', status: 'suspended', akteur: 'steffen', ...extra });

test('Konfiguration: ohne Variablen bleibt der Listener aus', () => {
  assert.equal(leseBpDashboardKonfiguration({}).konfiguration, null);
});

test('Konfiguration: Loopback als Standard, getrennte Schlüssel, keine Werte in Meldungen', () => {
  const ok = leseBpDashboardKonfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN), BP_DASHBOARD_ADMIN_TOKEN_SHA256: hex(ADMIN) });
  assert.equal(ok.konfiguration.host, '127.0.0.1');
  assert.equal(ok.konfiguration.adminHash.length, 32);

  const gleich = leseBpDashboardKonfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN), BP_DASHBOARD_ADMIN_TOKEN_SHA256: hex(LESEN) });
  assert.equal(gleich.konfiguration, null);
  assert.ok(gleich.fehler.some(f => f.includes('verschieden')));
  assert.ok(gleich.fehler.every(f => !f.includes(hex(LESEN))));

  const offen = leseBpDashboardKonfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN), BP_DASHBOARD_HOST: '0.0.0.0' });
  assert.equal(offen.konfiguration, null);
  const erlaubt = leseBpDashboardKonfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN), BP_DASHBOARD_HOST: '0.0.0.0', BP_DASHBOARD_ALLOW_NON_LOOPBACK: 'true' });
  assert.equal(erlaubt.konfiguration.host, '0.0.0.0');
  assert.equal(erlaubt.konfiguration.adminHash, null);

  assert.equal(leseBpDashboardKonfiguration({ PORT: '3001', BP_DASHBOARD_PORT: '3001', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN) }).konfiguration, null);
  assert.equal(leseBpDashboardKonfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: 'kurz' }).konfiguration, null);
});

test('Lesen: /kunden nur mit Leseschlüssel, Admin-Schlüssel reicht nicht', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/kunden`)).status, 401);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: ADMIN })).status, 401);
    const ok = await abruf(`${BP_DASHBOARD_BASIS}/kunden?cursor=${WS}`, { token: LESEN });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ok.json(), { verfuegbar: true, kunden: [], nextCursor: null });
    assert.deepEqual(dienst.aufrufe.at(-1), ['kunden', { cursor: WS }]);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/kunden?cursor=x`, { token: LESEN })).status, 400);
  });
});

test('Administration: /workspaces nur mit Admin-Schlüssel', async () => {
  await mitServer({ dienst: dienstAttrappe() }, async abruf => {
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/workspaces`, { token: LESEN })).status, 401);
    const ok = await abruf(`${BP_DASHBOARD_BASIS}/workspaces`, { token: ADMIN });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).workspaces[0].status, 'active');
  });
});

test('Administration fehlt ganz, wenn kein Admin-Hash gesetzt ist', async () => {
  await mitServer({ adminHash: null, dienst: dienstAttrappe() }, async abruf => {
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/workspaces`, { token: ADMIN })).status, 404);
  });
});

test('Status setzen: Eingaben werden streng geprüft', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    const pfad = `${BP_DASHBOARD_BASIS}/workspaces/${WS}/status`;
    for (const body of [
      statusBody({ status: 'deleted' }),
      statusBody({ vorgangId: 'abc' }),
      statusBody({ reason: 'x' }),
      statusBody({ extra: true }),
      '{kaputt',
    ]) {
      assert.equal((await abruf(pfad, { method: 'POST', token: ADMIN, body })).status, 400, body);
    }
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/workspaces/nicht-uuid/status`, { method: 'POST', token: ADMIN, body: statusBody() })).status, 400);
    assert.equal((await abruf(pfad, { method: 'POST', token: LESEN, body: statusBody() })).status, 401);

    const ok = await abruf(pfad, { method: 'POST', token: ADMIN, body: statusBody() });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { verfuegbar: true, vorgangId: VORGANG, workspace: { id: WS, status: 'suspended' } });
    assert.deepEqual(dienst.aufrufe.at(-1), ['status', { workspaceId: WS, vorgangId: VORGANG, status: 'suspended', reason: 'Zahlung offen' }]);
  });
});

test('Status setzen: 404 und 409 aus der Fachlogik kommen beim Dashboard an', async () => {
  for (const status of [404, 409]) {
    const dienst = dienstAttrappe({ setzeWorkspaceStatus: async () => { throw new ControlPlaneOperationError(status, 'X', 'x'); } });
    await mitServer({ dienst }, async abruf => {
      const antwort = await abruf(`${BP_DASHBOARD_BASIS}/workspaces/${WS}/status`, { method: 'POST', token: ADMIN, body: statusBody() });
      assert.equal(antwort.status, status);
    });
  }
});

test('interne Fehler verraten nichts', async () => {
  const dienst = dienstAttrappe({ listeKunden: async () => { throw new Error('geheime Details'); } });
  await mitServer({ dienst }, async abruf => {
    const antwort = await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: LESEN });
    assert.equal(antwort.status, 500);
    assert.deepEqual(await antwort.json(), { error: 'internal_error' });
  });
});

test('Ratenlimit greift', async () => {
  await mitServer({ dienst: dienstAttrappe(), limit: 2 }, async abruf => {
    await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: LESEN });
    await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: LESEN });
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: LESEN })).status, 429);
  });
});

test('Standard-Ratenlimit lässt einen Erstabgleich mit vielen Tickets zu', async () => {
  assert.ok(ANFRAGEN_PRO_MINUTE >= 600);
  await mitServer({ dienst: dienstAttrappe() }, async abruf => {
    for (let i = 0; i < 130; i += 1) {
      assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/kunden`, { token: LESEN })).status, 200);
    }
  });
});

test('Dienst: Kunden sind Workspaces mit Eigentümer, Cursor liefert die nächste Seite', async () => {
  const zeilen = Array.from({ length: 201 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: i === 0 ? '' : `Firma ${i}`,
    created_at: new Date('2026-11-01T10:00:00Z'),
    owner_email: i === 0 ? 'anna@example.com' : null,
    first_name: i === 0 ? 'Anna' : null,
    last_name: i === 0 ? 'Muster' : null,
    last_seen_at: null,
  }));
  let parameter;
  const db = { query: async (_sql, params) => { parameter = params; return { rows: zeilen }; } };
  const ergebnis = await listeKunden({ cursor: null }, db);
  assert.deepEqual(parameter, [null, 201]);
  assert.equal(ergebnis.kunden.length, 200);
  assert.deepEqual(ergebnis.kunden[0], { id: zeilen[0].id, name: 'Anna Muster', email: 'anna@example.com', erstellt: '2026-11-01T10:00:00.000Z', zuletztAktiv: null });
  assert.equal(ergebnis.kunden[1].email, '');
  assert.equal(ergebnis.nextCursor, zeilen[199].id);
});

test('Dienst: Statuswechsel nutzt die vorgangId als Idempotenz-Schlüssel und meldet Konflikte', async () => {
  let aufruf;
  const ergebnis = await setzeWorkspaceStatus(
    { workspaceId: WS, vorgangId: VORGANG, status: 'active', reason: 'Zahlung eingegangen' },
    async args => { aufruf = args; return { status: 200, body: { workspaceId: WS, status: 'active' } }; },
  );
  assert.equal(aufruf.idempotencyKey, `bp-dashboard:${VORGANG}`);
  assert.equal(aufruf.suspended, false);
  assert.equal(aufruf.rejectConflictingReplay, true);
  assert.equal(aufruf.requestHash, statusAnfrageHash({ workspaceId: WS, status: 'active', reason: 'Zahlung eingegangen' }));
  assert.notEqual(aufruf.requestHash, statusAnfrageHash({ workspaceId: WS, status: 'suspended', reason: 'Zahlung eingegangen' }));
  assert.deepEqual(ergebnis, { verfuegbar: true, vorgangId: VORGANG, workspace: { id: WS, status: 'active' } });
});

test('Konditionen: nur mit Administrationsschlüssel und gültigen Angaben', async () => {
  const aufrufe = [];
  const dienst = dienstAttrappe({
    setzeKonditionen: async args => { aufrufe.push(args); return { ok: true }; },
    setzeFreischaltung: async args => { aufrufe.push(args); return { ok: true }; },
    leseKunde: async () => { throw Object.assign(new Error('Workspace nicht gefunden.'), { status: 404 }); },
  });
  await mitServer({ dienst }, async ruf => {
    const pfad = `${BP_DASHBOARD_BASIS}/workspaces/${WS}/konditionen`;
    const body = JSON.stringify({ kostenlos: false, rabattProzent: 20, notiz: ' Testkunde ', akteur: 'steffen' });
    assert.equal((await ruf(pfad, { method: 'POST', token: LESEN, body })).status, 401);
    assert.equal((await ruf(pfad, { method: 'POST', token: ADMIN, body })).status, 200);
    assert.deepEqual(aufrufe[0], { workspaceId: WS, kostenlos: false, kostenlosBis: null, rabattProzent: 20, notiz: 'Testkunde', akteur: 'steffen' });
    for (const falsch of [{ rabattProzent: 100 }, { rabattProzent: 1.5 }, { kostenlos: 'ja' }, { unbekannt: 1 }]) {
      const antwort = await ruf(pfad, { method: 'POST', token: ADMIN, body: JSON.stringify({ kostenlos: false, rabattProzent: 0, akteur: 'x', ...falsch }) });
      assert.equal(antwort.status, 400);
    }
    const frei = await ruf(`${BP_DASHBOARD_BASIS}/workspaces/${WS}/erweiterungen/courses`, { method: 'POST', token: ADMIN, body: JSON.stringify({ freigeschaltet: true, bis: '2099-01-01', akteur: 'steffen' }) });
    assert.equal(frei.status, 200);
    const fehlt = await ruf(`${BP_DASHBOARD_BASIS}/kunden/${WS}`, { token: LESEN });
    assert.equal(fehlt.status, 404);
    assert.equal((await fehlt.json()).message, 'Workspace nicht gefunden.');
  });
});
