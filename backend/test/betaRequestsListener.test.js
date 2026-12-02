import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { BP_DASHBOARD_BASIS, createBpDashboardApp, pruefeBetaEinladungErneut, pruefeBetaEntscheidung } from '../bpDashboardListener.js';
import { BetaRequestError, decideBetaRequest, listBetaRequests, resendBetaInvitation } from '../services/betaRequests.js';
import { hashOpaqueToken } from '../utils/auth.js';

const LESEN = 'a'.repeat(64);
const ADMIN = 'b'.repeat(64);
const hash = token => createHash('sha256').update(token).digest();
const ANFRAGE = '33333333-3333-4333-8333-333333333333';
const VORGANG = '44444444-4444-4444-8444-444444444444';
const VORGANG_2 = '55555555-5555-4555-8555-555555555555';
const BASIS = `${BP_DASHBOARD_BASIS}/beta-anfragen`;

const beispielAnfrage = { id: ANFRAGE, art: 'einladung', email: 'a@b.de', nutzung: null, nachricht: null, status: 'offen', erstellt: '2026-12-01T10:00:00.000Z', entschieden: null, entschiedenVon: null, einladungVersendet: null, einladungGueltigBis: null, einladungEingeloest: null };

function dienstAttrappe(overrides = {}) {
  const aufrufe = [];
  return {
    aufrufe,
    listeBetaAnfragen: async args => { aufrufe.push(['liste', args]); return { anfragen: [beispielAnfrage], weiter: null }; },
    entscheideBetaAnfrage: async args => { aufrufe.push(['entscheidung', args]); return { anfrage: { ...beispielAnfrage, status: 'angenommen' } }; },
    einladungErneut: async args => { aufrufe.push(['erneut', args]); return { anfrage: beispielAnfrage }; },
    ...overrides,
  };
}

async function mitServer(optionen, ablauf) {
  const app = createBpDashboardApp({ leseHash: hash(LESEN), adminHash: hash(ADMIN), ...optionen });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const basis = `http://127.0.0.1:${server.address().port}`;
  try {
    await ablauf((pfad, { token, body, method } = {}) => fetch(`${basis}${pfad}`, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const entscheidung = (extra = {}) => ({ vorgangId: VORGANG, entscheidung: 'annehmen', akteur: 'Steffen', ...extra });

test('Beta-Anfragen: Liste nur mit Leseschlüssel, Filter und offset werden geprüft', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf(BASIS)).status, 401);
    assert.equal((await abruf(BASIS, { token: ADMIN })).status, 401);
    const ok = await abruf(`${BASIS}?status=offen&offset=200`, { token: LESEN });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { anfragen: [beispielAnfrage], weiter: null });
    assert.deepEqual(dienst.aufrufe.at(-1), ['liste', { status: 'offen', offset: 200 }]);
    await abruf(BASIS, { token: LESEN });
    assert.deepEqual(dienst.aufrufe.at(-1), ['liste', { status: 'alle', offset: 0 }]);
    assert.equal((await abruf(`${BASIS}?status=neu`, { token: LESEN })).status, 400);
    assert.equal((await abruf(`${BASIS}?offset=-1`, { token: LESEN })).status, 400);
  });
});

test('Beta-Anfragen: Entscheidung und neue Einladung nur mit Admin-Schlüssel', async () => {
  const dienst = dienstAttrappe();
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf(`${BASIS}/${ANFRAGE}/entscheidung`, { token: LESEN, body: entscheidung() })).status, 401);
    assert.equal((await abruf(`${BASIS}/${ANFRAGE}/einladung-erneut`, { token: LESEN, body: { vorgangId: VORGANG, akteur: 'S' } })).status, 401);
    assert.equal(dienst.aufrufe.length, 0);
    const ok = await abruf(`${BASIS}/${ANFRAGE}/entscheidung`, { token: ADMIN, body: entscheidung({ akteur: '  Steffen ' }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).anfrage.status, 'angenommen');
    assert.deepEqual(dienst.aufrufe.at(-1), ['entscheidung', { requestId: ANFRAGE, vorgangId: VORGANG, entscheidung: 'annehmen', akteur: 'Steffen', absageMail: false }]);
    const erneut = await abruf(`${BASIS}/${ANFRAGE}/einladung-erneut`, { token: ADMIN, body: { vorgangId: VORGANG, akteur: 'Steffen' } });
    assert.equal(erneut.status, 200);
    assert.deepEqual(dienst.aufrufe.at(-1), ['erneut', { requestId: ANFRAGE, vorgangId: VORGANG, akteur: 'Steffen' }]);
  });
  await mitServer({ adminHash: null, dienst: dienstAttrappe() }, async abruf => {
    assert.equal((await abruf(`${BASIS}/${ANFRAGE}/entscheidung`, { token: ADMIN, body: entscheidung() })).status, 404);
    assert.equal((await abruf(BASIS, { token: LESEN })).status, 200);
  });
});

test('Beta-Anfragen: Eingaben streng geprüft, 404 und 409 der Fachlogik im Vertragsformat', async () => {
  assert.equal(pruefeBetaEntscheidung(entscheidung({ extra: 1 })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ vorgangId: 'x' })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ entscheidung: 'vielleicht' })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ akteur: '' })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ akteur: 'x'.repeat(201) })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ absageMail: 'ja' })), null);
  assert.equal(pruefeBetaEntscheidung(entscheidung({ entscheidung: 'ablehnen', absageMail: true })).absageMail, true);
  assert.equal(pruefeBetaEinladungErneut({ vorgangId: VORGANG }), null);
  assert.equal(pruefeBetaEinladungErneut({ vorgangId: VORGANG, akteur: 'S', entscheidung: 'annehmen' }), null);

  const dienst = dienstAttrappe({
    entscheideBetaAnfrage: async () => { throw new BetaRequestError(409, 'ALREADY_DECIDED', 'anders entschieden'); },
    einladungErneut: async () => { throw new BetaRequestError(404, 'NOT_FOUND', 'fehlt'); },
  });
  await mitServer({ dienst }, async abruf => {
    assert.equal((await abruf(`${BASIS}/kaputt/entscheidung`, { token: ADMIN, body: entscheidung() })).status, 400);
    const konflikt = await abruf(`${BASIS}/${ANFRAGE}/entscheidung`, { token: ADMIN, body: entscheidung() });
    assert.equal(konflikt.status, 409);
    assert.deepEqual(await konflikt.json(), { error: 'conflict' });
    const fehlt = await abruf(`${BASIS}/${ANFRAGE}/einladung-erneut`, { token: ADMIN, body: { vorgangId: VORGANG, akteur: 'S' } });
    assert.equal(fehlt.status, 404);
    assert.deepEqual(await fehlt.json(), { error: 'not_found' });
  });
});

// ---------------------------------------------------------------- Fachlogik mit Ersatzdatenbank

/**
 * Speicher-Ersatz für die Abfragen von decideBetaRequest und
 * resendBetaInvitation. Transaktionen werden als Schnappschuss nachgebildet,
 * damit ein 409 die Vorgangs-ID nicht stehen lässt.
 */
function ersatzDb(anfrage) {
  const zustand = { anfragen: new Map([[anfrage.id, { ...anfrage }]]), vorgaenge: new Map(), einladungen: new Map() };
  let naechsteId = 1;
  const ausfuehren = async (sql, params = []) => {
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || /pg_advisory_xact_lock/.test(sql)) return { rows: [] };
    if (/SELECT \* FROM beta_request_operations/.test(sql)) return { rows: zustand.vorgaenge.has(params[0]) ? [zustand.vorgaenge.get(params[0])] : [] };
    if (/INSERT INTO beta_request_operations/.test(sql)) { zustand.vorgaenge.set(params[0], { vorgang_id: params[0], request_id: params[1], operation: params[2], request_hash: params[3] }); return { rows: [] }; }
    if (/SELECT \* FROM beta_requests WHERE id = \$1/.test(sql)) return { rows: zustand.anfragen.has(params[0]) ? [{ ...zustand.anfragen.get(params[0]) }] : [] };
    if (/UPDATE beta_requests SET status/.test(sql)) { Object.assign(zustand.anfragen.get(params[0]), { status: params[1], decided_at: new Date(), decided_by: params[2] }); return { rows: [] }; }
    if (/UPDATE registration_invites SET revoked_at/.test(sql)) { zustand.einladungen.get(params[0]).revoked_at ??= new Date(); return { rows: [] }; }
    if (/INSERT INTO registration_invites/.test(sql)) {
      const id = `invite-${naechsteId++}`;
      const expires = new Date(Date.now() + Number(params[1]) * 86_400_000);
      zustand.einladungen.set(id, { id, token_hash: params[0], max_uses: 1, expires_at: expires, revoked_at: null });
      return { rows: [{ id, expires_at: expires }] };
    }
    if (/UPDATE beta_requests SET invite_id/.test(sql)) { Object.assign(zustand.anfragen.get(params[0]), { invite_id: params[1], invite_expires_at: params[2], invite_sent_at: null }); return { rows: [] }; }
    if (/UPDATE beta_requests SET invite_sent_at/.test(sql)) { zustand.anfragen.get(params[0]).invite_sent_at = new Date(); return { rows: [] }; }
    throw new Error(`Unerwartete Abfrage: ${sql}`);
  };
  const kopie = () => ({
    anfragen: new Map([...zustand.anfragen].map(([k, v]) => [k, { ...v }])),
    vorgaenge: new Map(zustand.vorgaenge),
    einladungen: new Map([...zustand.einladungen].map(([k, v]) => [k, { ...v }])),
  });
  return {
    zustand,
    query: ausfuehren,
    async connect() {
      let sicherung = null;
      return {
        async query(sql, params) {
          if (/^BEGIN/.test(sql)) sicherung = kopie();
          if (/^ROLLBACK/.test(sql) && sicherung) Object.assign(zustand, sicherung);
          return ausfuehren(sql, params);
        },
        release() {},
      };
    },
  };
}

const offeneAnfrage = { id: ANFRAGE, kind: 'einladung', email: 'interessent@example.de', usage: 'allein', message: null, status: 'offen', created_at: new Date('2026-12-01T10:00:00Z') };
const ENV = { APP_BASE_URL: 'https://app.solooffice.de', BETA_REQUEST_EMAIL: 'beta@betrieb.example' };

function postfach() {
  const mails = [];
  return { mails, send: async mail => { mails.push(mail); return { sent: true }; } };
}

test('Annehmen: Einladungscode 14 Tage, nur Hash gespeichert, Link mit ?einladung=; gleiche vorgangId ist Wiederholung', async () => {
  const db = ersatzDb(offeneAnfrage);
  const { mails, send } = postfach();
  const eingabe = { requestId: ANFRAGE, vorgangId: VORGANG, entscheidung: 'annehmen', akteur: 'Steffen' };
  const { anfrage } = await decideBetaRequest(eingabe, { db, env: ENV, send });
  assert.equal(anfrage.status, 'angenommen');
  assert.equal(anfrage.entschiedenVon, 'Steffen');
  assert.ok(anfrage.einladungVersendet);
  const tage = (new Date(anfrage.einladungGueltigBis).getTime() - Date.now()) / 86_400_000;
  assert.ok(tage > 13.9 && tage <= 14);

  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'interessent@example.de');
  const link = mails[0].text.match(/https:\/\/app\.solooffice\.de\/\?einladung=([A-Za-z0-9_-]+)/);
  assert.ok(link, 'Link mit ?einladung=');
  const [einladung] = [...db.zustand.einladungen.values()];
  assert.equal(einladung.token_hash, hashOpaqueToken(link[1]));
  assert.ok(!JSON.stringify([...db.zustand.einladungen.values()]).includes(link[1]));

  // Wiederholung: keine zweite Einladung, keine zweite Mail.
  await decideBetaRequest(eingabe, { db, env: ENV, send });
  assert.equal(db.zustand.einladungen.size, 1);
  assert.equal(mails.length, 1);

  // Gleiche vorgangId mit anderem Inhalt: 409.
  await assert.rejects(decideBetaRequest({ ...eingabe, entscheidung: 'ablehnen' }, { db, env: ENV, send }), error => error.status === 409 && error.code === 'OPERATION_CONFLICT');
  // Neue vorgangId, andere Entscheidung: 409; gleiche Entscheidung: ohne Wirkung.
  await assert.rejects(decideBetaRequest({ ...eingabe, vorgangId: VORGANG_2, entscheidung: 'ablehnen' }, { db, env: ENV, send }), error => error.status === 409 && error.code === 'ALREADY_DECIDED');
  assert.equal(db.zustand.vorgaenge.has(VORGANG_2), false, '409 lässt keinen Vorgang zurück');
  await decideBetaRequest({ ...eingabe, vorgangId: VORGANG_2 }, { db, env: ENV, send });
  assert.equal(mails.length, 1);
});

test('Annehmen: Mailfehler lässt die Entscheidung stehen, einladung-erneut holt es mit neuem Link nach', async () => {
  const db = ersatzDb(offeneAnfrage);
  const kaputt = async () => { throw new Error('SMTP weg'); };
  const { anfrage } = await decideBetaRequest({ requestId: ANFRAGE, vorgangId: VORGANG, entscheidung: 'annehmen', akteur: 'S' }, { db, env: ENV, send: kaputt });
  assert.equal(anfrage.status, 'angenommen');
  assert.equal(anfrage.einladungVersendet, null);

  const { mails, send } = postfach();
  const erneut = await resendBetaInvitation({ requestId: ANFRAGE, vorgangId: VORGANG_2, akteur: 'S' }, { db, env: ENV, send });
  assert.ok(erneut.anfrage.einladungVersendet);
  assert.equal(mails.length, 1);
  const [alt, neu] = [...db.zustand.einladungen.values()];
  assert.ok(alt.revoked_at, 'alter Code ist ungültig');
  assert.equal(neu.revoked_at, null);
});

test('Ablehnen: Absage nur bei absageMail, einladung-erneut nur für angenommene Anfragen', async () => {
  for (const absageMail of [false, true]) {
    const db = ersatzDb(offeneAnfrage);
    const { mails, send } = postfach();
    const { anfrage } = await decideBetaRequest({ requestId: ANFRAGE, vorgangId: VORGANG, entscheidung: 'ablehnen', akteur: 'S', absageMail }, { db, env: ENV, send });
    assert.equal(anfrage.status, 'abgelehnt');
    assert.equal(mails.length, absageMail ? 1 : 0);
    assert.equal(db.zustand.einladungen.size, 0);
    await assert.rejects(resendBetaInvitation({ requestId: ANFRAGE, vorgangId: VORGANG_2, akteur: 'S' }, { db, env: ENV, send }), error => error.status === 409);
  }
  await assert.rejects(decideBetaRequest({ requestId: VORGANG_2, vorgangId: VORGANG, entscheidung: 'annehmen', akteur: 'S' }, { db: ersatzDb(offeneAnfrage), env: ENV, send: async () => ({}) }), error => error.status === 404);
});

test('Liste: neueste zuerst, höchstens 200 je Seite, weiter zeigt auf die nächste Seite', async () => {
  const zeilen = Array.from({ length: 201 }, (_, i) => ({ ...offeneAnfrage, id: `id-${i}` }));
  let gefragt;
  const db = { query: async (sql, params) => { gefragt = { sql, params }; return { rows: zeilen }; } };
  const seite = await listBetaRequests({ status: 'offen', offset: 0 }, db);
  assert.equal(seite.anfragen.length, 200);
  assert.equal(seite.weiter, 200);
  assert.match(gefragt.sql, /ORDER BY created_at DESC/);
  assert.deepEqual(gefragt.params, ['offen', 201, 0]);
  const alle = await listBetaRequests({ status: 'alle', offset: 400 }, { query: async (_sql, params) => { gefragt = { params }; return { rows: [] }; } });
  assert.deepEqual(alle, { anfragen: [], weiter: null });
  assert.deepEqual(gefragt.params, [201, 400]);
});
