import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { BP_DASHBOARD_BASIS, createBpDashboardApp, pruefeWorkspaceAnlage } from '../bpDashboardListener.js';
import { AnlageFehler, anlageHash, legeWorkspaceAn } from '../services/bpDashboard.js';
import { ABSCHNITTE, assembleKennzahlen, buildVersion, leseKennzahlen, resolveUmgebung } from '../services/bpKennzahlen.js';

const LESEN = 'a'.repeat(64);
const ADMIN = 'b'.repeat(64);
const hash = token => createHash('sha256').update(token).digest();
const KONTO = '66666666-6666-4666-8666-666666666666';
const WS = '77777777-7777-4777-8777-777777777777';
const VORGANG = '88888888-8888-4888-8888-888888888888';
const JETZT = new Date('2026-12-02T12:00:00Z');

function dienstAttrappe(overrides = {}) {
  const aufrufe = [];
  return {
    aufrufe,
    leseKennzahlen: async () => { aufrufe.push(['kennzahlen']); return { schema: 'dashboard-kennzahlen/v1', projekt: 'SO' }; },
    legeWorkspaceAn: async args => { aufrufe.push(['anlegen', args]); return { status: 'exists', grund: null, workspaceId: WS }; },
    ...overrides,
  };
}

async function mitServer(optionen, ablauf) {
  const app = createBpDashboardApp({ leseHash: hash(LESEN), adminHash: hash(ADMIN), ...optionen });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const basis = `http://127.0.0.1:${server.address().port}${BP_DASHBOARD_BASIS}`;
  try {
    await ablauf((pfad, { token, body } = {}) => fetch(`${basis}${pfad}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

// ---------------------------------------------------------------- Kennzahlen

test('Kennzahlen: nur mit Leseschlüssel, no-store', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf('/kennzahlen')).status, 401);
    assert.equal((await abruf('/kennzahlen', { token: ADMIN })).status, 401);
    const ok = await abruf('/kennzahlen', { token: LESEN });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await ok.json()).schema, 'dashboard-kennzahlen/v1');
  });
});

const VOLLE_DATEN = {
  konten: { aktiv: 12, gesperrt: 1, neu_30t: 3, neu_vorperiode: 2 },
  nutzer: { aktiv_30t: 9 },
  tickets: { offen: 4, beim_betreiber: 2, wartend: 1, wartend_seit: new Date('2026-11-30T08:00:00Z') },
  anlage: { fehler: 1, haengend: 0, seit: new Date('2026-12-02T09:00:00Z') },
  beta: { offen: 2, offen_seit: new Date('2026-12-01T09:00:00Z') },
};

test('Kennzahlen: Format dashboard-kennzahlen/v1 mit den IDs der Control Plane, CP-Felder null, keine Personendaten', () => {
  const antwort = assembleKennzahlen({ data: VOLLE_DATEN, failed: new Set(), umgebung: 'prod', version: 'app-1.2.3', now: JETZT });
  assert.equal(antwort.schema, 'dashboard-kennzahlen/v1');
  assert.equal(antwort.projekt, 'SO');
  assert.equal(antwort.erzeugtAm, JETZT.toISOString());
  const werte = Object.fromEntries(antwort.kennzahlen.map(k => [k.id, k.wert]));
  assert.deepEqual(werte, {
    konten_aktiv: 12, konten_neu_30t: 3, fachapp_nutzer_aktiv_30t: 9, workspaces_aktiv: 12,
    abos_laufend: null, mrr_naeherung: null, einnahmen_monat: null,
    tickets_offen: 4, postfach_ungelesen: null, backup_letztes: null,
  });
  assert.deepEqual(antwort.kennzahlen.find(k => k.id === 'konten_neu_30t').vergleich, { label: 'Vorperiode (30 Tage davor)', wert: 2 });
  assert.equal(antwort.kennzahlen.find(k => k.id === 'workspaces_aktiv').hinweis, 'Gesperrt: 1');
  for (const k of antwort.kennzahlen) {
    assert.match(k.id, /^[a-z0-9_]{1,60}$/);
    assert.ok(k.label.length <= 80 && k.gruppe.length <= 40 && (k.hinweis ?? '').length <= 200);
    assert.ok(['zahl', 'waehrung', 'zeitpunkt'].includes(k.format));
  }
  assert.deepEqual(antwort.warnungen.map(w => [w.id, w.stufe]), [['workspace_fehler', 'warnung'], ['tickets_wartend', 'warnung'], ['beta_anfragen_offen', 'info']]);
  assert.equal(antwort.status, 'warnung');
  assert.ok(antwort.warnungen.every(w => !w.pfad || w.pfad.startsWith('/')));
  assert.ok(!JSON.stringify(antwort).includes('@'));
  assert.ok(Buffer.byteLength(JSON.stringify(antwort)) < 64 * 1024);
});

test('Kennzahlen: ein ausgefallener Abschnitt macht nur seine Werte null und meldet info', async () => {
  const db = {
    async query(sql) {
      if (/FROM workspaces/.test(sql)) return { rows: [VOLLE_DATEN.konten] };
      if (/FROM sessions/.test(sql)) throw new Error('Zeitüberschreitung');
      if (/FROM signup_registrations/.test(sql)) return { rows: [{ fehler: 0, haengend: 0 }] };
      if (/FROM beta_requests/.test(sql)) return { rows: [{ offen: 0 }] };
      return { rows: [] };
    },
    async connect() {
      return { query: async sql => (/FROM support_tickets/.test(sql) ? { rows: [{ offen: 0, beim_betreiber: 0, wartend: 0 }] } : { rows: [] }), release() {} };
    },
  };
  const antwort = await leseKennzahlen({ db, env: { DASHBOARD_KENNZAHLEN_UMGEBUNG: 'staging', SOLOOFFICE_VERSION: '2026.12.02-abc' }, now: JETZT });
  assert.equal(antwort.umgebung, 'staging');
  assert.equal(antwort.version, 'app-2026.12.02-abc');
  assert.equal(antwort.kennzahlen.find(k => k.id === 'fachapp_nutzer_aktiv_30t').wert, null);
  assert.equal(antwort.kennzahlen.find(k => k.id === 'konten_aktiv').wert, 12);
  assert.equal(antwort.kennzahlen.find(k => k.id === 'tickets_offen').wert, 0);
  assert.deepEqual(antwort.warnungen, [{ id: 'abfrage_nutzer', stufe: 'info', text: 'Fachapp-Nutzer: Kennzahlen gerade nicht verfügbar.' }]);
  assert.equal(antwort.status, 'ok');
  assert.ok(ABSCHNITTE.find(a => a.key === 'tickets').operator, 'Tickets werden mit Betreiberschalter gelesen (RLS)');
});

test('Kennzahlen: Umgebung und Version wie in der Control Plane', () => {
  assert.equal(resolveUmgebung({ APP_BASE_URL: 'https://app.solooffice.de' }), 'prod');
  assert.equal(resolveUmgebung({ APP_BASE_URL: 'https://app.staging.solooffice.de' }), 'staging');
  assert.equal(resolveUmgebung({ APP_BASE_URL: 'http://192.168.1.20:8080' }), 'test');
  assert.equal(resolveUmgebung({ CORS_ORIGIN: 'http://localhost:8080' }), 'lokal');
  assert.equal(resolveUmgebung({}), 'lokal');
  assert.equal(resolveUmgebung({ DASHBOARD_KENNZAHLEN_UMGEBUNG: 'TEST', APP_BASE_URL: 'https://app.solooffice.de' }), 'test');
  assert.equal(buildVersion({}), 'app-dev');
});

// ---------------------------------------------------------------- Workspace anlegen

const anlage = (extra = {}) => ({ accountId: KONTO, reason: 'Anlage nachholen', akteur: 'steffen', ...extra });

test('Workspace anlegen: nur mit Admin-Schlüssel, Body wie vom Dashboard', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf('/workspaces/anlegen', { token: LESEN, body: anlage() })).status, 401);
    assert.equal(dienst.aufrufe.length, 0);
    const ok = await abruf('/workspaces/anlegen', { token: ADMIN, body: anlage() });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { status: 'exists', grund: null, workspaceId: WS });
    assert.deepEqual(dienst.aufrufe.at(-1), ['anlegen', { accountId: KONTO, reason: 'Anlage nachholen', akteur: 'steffen', vorgangId: null }]);
    await abruf('/workspaces/anlegen', { token: ADMIN, body: anlage({ vorgangId: VORGANG }) });
    assert.equal(dienst.aufrufe.at(-1)[1].vorgangId, VORGANG);
  });
  await mitServer({ adminHash: null, dienst: dienstAttrappe() }, async abruf => {
    assert.equal((await abruf('/workspaces/anlegen', { token: ADMIN, body: anlage() })).status, 404);
  });
});

test('Workspace anlegen: Eingaben streng geprüft, 404 und 409 im Vertragsformat', async () => {
  assert.equal(pruefeWorkspaceAnlage(anlage({ extra: 1 })), null);
  assert.equal(pruefeWorkspaceAnlage(anlage({ accountId: 'x' })), null);
  assert.equal(pruefeWorkspaceAnlage(anlage({ reason: 'ab' })), null);
  assert.equal(pruefeWorkspaceAnlage(anlage({ akteur: '' })), null);
  assert.equal(pruefeWorkspaceAnlage(anlage({ vorgangId: 'kein-uuid' })), null);
  assert.equal(pruefeWorkspaceAnlage({ accountId: KONTO, reason: 'Grund' }), null);

  for (const [fehlerObjekt, status, code] of [[new AnlageFehler(404, 'fehlt'), 404, 'not_found'], [new AnlageFehler(409, 'Konflikt'), 409, 'conflict']]) {
    await mitServer({ dienst: dienstAttrappe({ legeWorkspaceAn: async () => { throw fehlerObjekt; } }) }, async abruf => {
      const antwort = await abruf('/workspaces/anlegen', { token: ADMIN, body: anlage() });
      assert.equal(antwort.status, status);
      assert.deepEqual(await antwort.json(), { error: code });
    });
  }
});

/** Ersatzdatenbank für legeWorkspaceAn. */
function anlageDb({ workspaces = [], registrierungen = [] } = {}) {
  const vorgaenge = new Map();
  const regs = new Map(registrierungen.map(r => [r.id, { ...r }]));
  return {
    regs,
    vorgaenge,
    async query(sql, params = []) {
      if (/INSERT INTO bp_dashboard_operations/.test(sql)) { if (!vorgaenge.has(params[0])) vorgaenge.set(params[0], { operation: 'workspace-anlegen', request_hash: params[1] }); return { rows: [] }; }
      if (/FROM bp_dashboard_operations/.test(sql)) return { rows: vorgaenge.has(params[0]) ? [vorgaenge.get(params[0])] : [] };
      if (/FROM workspaces WHERE id/.test(sql)) return { rows: workspaces.includes(params[0]) ? [{ id: params[0] }] : [] };
      if (/FROM signup_registrations WHERE id/.test(sql)) return { rows: regs.has(params[0]) ? [regs.get(params[0])] : [] };
      throw new Error(`Unerwartete Abfrage: ${sql}`);
    },
  };
}

test('Workspace anlegen: vorhandener Workspace exists, unbestätigte oder unbekannte Registrierung skipped', async () => {
  const keineAnlage = async () => { throw new Error('darf nicht anlegen'); };
  assert.deepEqual(await legeWorkspaceAn(anlage({ accountId: WS }), { db: anlageDb({ workspaces: [WS] }), ensure: keineAnlage }), { status: 'exists', grund: null, workspaceId: WS });
  assert.deepEqual(
    await legeWorkspaceAn(anlage(), { db: anlageDb({ registrierungen: [{ id: KONTO, verified_at: null, workspace_id: null }] }), ensure: keineAnlage }),
    { status: 'skipped', grund: 'account_not_ready', workspaceId: null },
  );
  assert.deepEqual(
    await legeWorkspaceAn(anlage(), { db: anlageDb({ registrierungen: [{ id: KONTO, verified_at: JETZT, workspace_id: WS }] }), ensure: keineAnlage }),
    { status: 'exists', grund: null, workspaceId: WS },
  );
  assert.deepEqual(await legeWorkspaceAn(anlage(), { db: anlageDb(), ensure: keineAnlage }), { status: 'skipped', grund: 'account_not_ready', workspaceId: null });
});

test('Workspace anlegen: bestätigte Registrierung ohne Workspace wird angelegt, Fehler und laufende Anlage werden gemeldet', async () => {
  const db = anlageDb({ registrierungen: [{ id: KONTO, verified_at: JETZT, workspace_id: null }] });
  const aufrufe = [];
  const ensure = async (id, optionen) => { aufrufe.push([id, optionen.minRetrySeconds]); db.regs.get(id).workspace_id = WS; return 'created'; };
  assert.deepEqual(await legeWorkspaceAn(anlage(), { db, ensure }), { status: 'created', grund: null, workspaceId: WS });
  assert.deepEqual(aufrufe, [[KONTO, 30]]);

  const failDb = anlageDb({ registrierungen: [{ id: KONTO, verified_at: JETZT, workspace_id: null, provisioning_error: 'OWNER_CONFLICT' }] });
  assert.deepEqual(await legeWorkspaceAn(anlage(), { db: failDb, ensure: async () => 'failed' }), { status: 'failed', grund: 'OWNER_CONFLICT', workspaceId: null });
  const laufendDb = anlageDb({ registrierungen: [{ id: KONTO, verified_at: JETZT, workspace_id: null }] });
  assert.deepEqual(await legeWorkspaceAn(anlage(), { db: laufendDb, ensure: async () => 'pending' }), { status: 'in_progress', grund: null, workspaceId: null });
});

test('Workspace anlegen: gleiche vorgangId mit gleichem Inhalt ist Wiederholung, mit anderem Inhalt 409', async () => {
  const db = anlageDb({ workspaces: [WS] });
  const eingabe = anlage({ accountId: WS, vorgangId: VORGANG });
  assert.equal((await legeWorkspaceAn(eingabe, { db })).status, 'exists');
  assert.equal((await legeWorkspaceAn(eingabe, { db })).status, 'exists');
  assert.equal(db.vorgaenge.get(VORGANG).request_hash, anlageHash(eingabe));
  await assert.rejects(legeWorkspaceAn({ ...eingabe, reason: 'Anderer Grund' }, { db }), error => error.status === 409);
});
