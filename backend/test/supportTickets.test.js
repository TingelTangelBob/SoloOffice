import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import express from 'express';

import { BP_DASHBOARD_BASIS, createBpDashboardApp, pruefeTicketNachricht, pruefeTicketStatus } from '../bpDashboardListener.js';
import { createSupportRouter, supportConfiguration } from '../routes/support.js';
import {
  SupportError,
  dashboardTicketView,
  operatorReply,
  operatorUpdateStatus,
  sendTicketReceivedMail,
  validateTicketInput,
  withOperatorScope,
} from '../services/supportTickets.js';
import { accountMails } from '../services/emailTemplates.js';
import { up as migrationUp } from '../migrations/067_support_tickets.js';

const LESEN = 'a'.repeat(64);
const ADMIN = 'b'.repeat(64);
const hash = token => createHash('sha256').update(token).digest();
const hex = token => hash(token).toString('hex');
const TICKET = '33333333-3333-4333-8333-333333333333';
const WS = '11111111-1111-4111-8111-111111111111';

const ticketZeile = (extra = {}) => ({
  id: TICKET, ticket_number: 7, workspace_id: WS, subject: 'Rechnung fehlt', status: 'open', priority: 'normal',
  category: 'bug', source: 'fachapp', requester_email: 'kunde@example.com', requester_name: 'Kim', context: { page: 'invoices' },
  created_at: new Date('2026-12-01T10:00:00Z'), updated_at: new Date('2026-12-01T11:00:00Z'), ...extra,
});

function dienstAttrappe(overrides = {}) {
  const aufrufe = [];
  const detail = { verfuegbar: true, ticket: dashboardTicketView(ticketZeile()), nachrichten: [] };
  return {
    aufrufe,
    listeKunden: async () => ({ verfuegbar: true, kunden: [], nextCursor: null }),
    listeTickets: async args => { aufrufe.push(['liste', args]); return { verfuegbar: true, tickets: [detail.ticket], total: 1, limit: 200, offset: args.offset }; },
    leseTicket: async id => { aufrufe.push(['lesen', id]); return id === TICKET ? detail : null; },
    antworteTicket: async args => { aufrufe.push(['antwort', args]); return { ...detail, nachrichtId: 'n1', mail: null }; },
    setzeTicketStatus: async args => { aufrufe.push(['status', args]); return { ...detail, mail: null }; },
    ...overrides,
  };
}

async function mitServer(app, ablauf) {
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

const listener = dienst => createBpDashboardApp({ leseHash: hash(LESEN), adminHash: hash(ADMIN), dienst });

// ------------------------------------------------------------- Listener

test('Tickets: Liste und Detail nur mit Leseschlüssel, offset wird geprüft', async () => {
  const dienst = dienstAttrappe();
  await mitServer(listener(dienst), async abruf => {
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets`)).status, 401);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets`, { token: ADMIN })).status, 401);
    const liste = await abruf(`${BP_DASHBOARD_BASIS}/tickets?offset=200`, { token: LESEN });
    assert.equal(liste.status, 200);
    assert.equal(liste.headers.get('cache-control'), 'no-store');
    const daten = await liste.json();
    assert.equal(daten.tickets[0].id, TICKET);
    assert.deepEqual(dienst.aufrufe.at(-1), ['liste', { offset: 200 }]);
    for (const offset of ['-1', 'abc', '1.5', '99999999']) {
      assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets?offset=${offset}`, { token: LESEN })).status, 400, offset);
    }
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets/${TICKET}`, { token: ADMIN })).status, 401);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets/${TICKET}`, { token: LESEN })).status, 200);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets/${WS}`, { token: LESEN })).status, 404);
    assert.equal((await abruf(`${BP_DASHBOARD_BASIS}/tickets/kein-uuid`, { token: LESEN })).status, 400);
  });
});

test('Tickets: Antworten und Status nur mit Admin-Schlüssel', async () => {
  const dienst = dienstAttrappe();
  await mitServer(listener(dienst), async abruf => {
    const antwortPfad = `${BP_DASHBOARD_BASIS}/tickets/${TICKET}/nachrichten`;
    const body = JSON.stringify({ body: 'Danke, ist erledigt.', benachrichtigen: false });
    assert.equal((await abruf(antwortPfad, { method: 'POST', token: LESEN, body })).status, 401);
    const ok = await abruf(antwortPfad, { method: 'POST', token: ADMIN, body });
    assert.equal(ok.status, 201);
    assert.equal((await ok.json()).nachrichtId, 'n1');
    assert.deepEqual(dienst.aufrufe.at(-1), ['antwort', { ticketId: TICKET, body: 'Danke, ist erledigt.', benachrichtigen: false }]);

    const statusPfad = `${BP_DASHBOARD_BASIS}/tickets/${TICKET}`;
    const statusBody = JSON.stringify({ status: 'resolved', benachrichtigen: true });
    assert.equal((await abruf(statusPfad, { method: 'PATCH', token: LESEN, body: statusBody })).status, 401);
    assert.equal((await abruf(statusPfad, { method: 'PATCH', token: ADMIN, body: statusBody })).status, 200);
    assert.deepEqual(dienst.aufrufe.at(-1), ['status', { ticketId: TICKET, status: 'resolved', benachrichtigen: true }]);
  });
});

test('Tickets: ohne Admin-Hash gibt es keine schreibenden Endpunkte', async () => {
  const app = createBpDashboardApp({ leseHash: hash(LESEN), adminHash: null, dienst: dienstAttrappe() });
  await mitServer(app, async abruf => {
    const antwort = await abruf(`${BP_DASHBOARD_BASIS}/tickets/${TICKET}`, { method: 'PATCH', token: ADMIN, body: '{"status":"open"}' });
    assert.equal(antwort.status, 404);
  });
});

test('Tickets: Fehler der Fachlogik werden auf das Vertragsformat abgebildet', async () => {
  for (const [status, code] of [[404, 'not_found'], [409, 'conflict'], [400, 'invalid_request']]) {
    const dienst = dienstAttrappe({ antworteTicket: async () => { throw new SupportError(status, 'X', 'x'); } });
    await mitServer(listener(dienst), async abruf => {
      const antwort = await abruf(`${BP_DASHBOARD_BASIS}/tickets/${TICKET}/nachrichten`, { method: 'POST', token: ADMIN, body: '{"body":"Hallo"}' });
      assert.equal(antwort.status, status);
      assert.deepEqual(await antwort.json(), { error: code });
    });
  }
});

test('Tickets: Eingaben werden streng geprüft', () => {
  assert.deepEqual(pruefeTicketNachricht({ body: 'Hallo' }), { body: 'Hallo', benachrichtigen: false });
  assert.equal(pruefeTicketNachricht({ body: '   ' }), null);
  assert.equal(pruefeTicketNachricht({ body: 'x'.repeat(10_001) }), null);
  assert.equal(pruefeTicketNachricht({ body: 'Hallo', benachrichtigen: 'ja' }), null);
  assert.equal(pruefeTicketNachricht({ body: 'Hallo', intern: true }), null);
  assert.deepEqual(pruefeTicketStatus({ status: 'pending' }), { status: 'pending', benachrichtigen: false });
  assert.equal(pruefeTicketStatus({ status: 'closed' }), null);
  assert.equal(pruefeTicketStatus({}), null);
  assert.equal(pruefeTicketStatus({ status: 'open', priority: 'high' }), null);
});

test('Tickets: Ansicht erfüllt das zod-Schema soTicket des Dashboards', () => {
  const view = dashboardTicketView(ticketZeile({ requester_email: `${'x'.repeat(250)}@example.com`, context: { page: 'p'.repeat(100) } }));
  assert.equal(view.accountId, WS);
  assert.equal(view.createdAt, '2026-12-01T10:00:00.000Z');
  assert.ok(view.requesterEmail.length <= 254);
  assert.equal(view.funktion.length, 64);
  assert.ok(['open', 'pending', 'resolved', 'closed'].includes(view.status));
  assert.ok(view.category.length <= 40);
  assert.equal(dashboardTicketView(ticketZeile({ context: {} })).funktion, null);
});

// ------------------------------------------------------------- Dienst mit Datenbank-Attrappe

function datenbank(ticket = ticketZeile()) {
  const abfragen = [];
  let zustand = { ...ticket };
  const client = {
    query: async (sql, params = []) => {
      abfragen.push([sql.replace(/\s+/g, ' ').trim(), params]);
      if (/set_config\('app.operator_scope'/.test(sql)) return { rows: [{}] };
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
      if (/SELECT \* FROM support_tickets WHERE id = \$1/.test(sql)) return { rows: params[0] === zustand.id ? [zustand] : [] };
      if (/INSERT INTO support_messages/.test(sql)) return { rows: [{ id: 'msg-1', ticket_id: zustand.id, author_type: 'admin', body: params[3], created_at: new Date() }] };
      if (/UPDATE support_tickets SET status/.test(sql)) { zustand = { ...zustand, status: params[0] }; return { rows: [zustand] }; }
      if (/FROM support_messages WHERE ticket_id/.test(sql)) return { rows: [] };
      return { rows: [] };
    },
    release: () => {},
  };
  return { abfragen, db: { connect: async () => client }, zustand: () => zustand };
}

test('Betreiberzugriff: der Schalter gilt nur in der Transaktion', async () => {
  const { abfragen, db } = datenbank();
  await withOperatorScope(async client => client.query('SELECT 1'), db);
  assert.equal(abfragen[0][0], 'BEGIN');
  assert.match(abfragen[1][0], /set_config\('app.operator_scope', \$1, true\)/);
  assert.deepEqual(abfragen[1][1], ['bp-dashboard']);
  assert.equal(abfragen.at(-1)[0], 'COMMIT');
});

test('Betreiberantwort: Mail nur bei benachrichtigen: true, Status wird pending', async () => {
  const gesendet = [];
  const sendMail = async args => { gesendet.push(args); return { sent: true, skipped: false }; };

  const ohne = datenbank();
  const ergebnis = await operatorReply({ ticketId: TICKET, body: 'Antwort', benachrichtigen: false }, { db: ohne.db, sendMail });
  assert.equal(gesendet.length, 0);
  assert.equal(ergebnis.nachrichtId, 'msg-1');
  assert.equal(ergebnis.mail, null);
  assert.equal(ohne.zustand().status, 'pending');

  const mit = datenbank();
  const zweites = await operatorReply({ ticketId: TICKET, body: 'Antwort', benachrichtigen: true }, { db: mit.db, sendMail });
  assert.equal(gesendet.length, 1);
  assert.deepEqual(zweites.mail, { sent: true, skipped: false });

  const geloest = datenbank(ticketZeile({ status: 'resolved' }));
  await operatorReply({ ticketId: TICKET, body: 'Nachtrag' }, { db: geloest.db, sendMail });
  assert.equal(geloest.zustand().status, 'resolved');

  await assert.rejects(operatorReply({ ticketId: WS, body: 'x' }, { db: datenbank().db, sendMail }), error => error.status === 404);
  await assert.rejects(operatorReply({ ticketId: TICKET, body: ' ' }, { db: datenbank().db, sendMail }), error => error.status === 400);
});

test('Status: Mail „gelöst“ nur bei echtem Wechsel und benachrichtigen: true', async () => {
  const gesendet = [];
  const sendMail = async args => { gesendet.push(args); return { sent: false, skipped: false }; };
  await operatorUpdateStatus({ ticketId: TICKET, status: 'resolved', benachrichtigen: false }, { db: datenbank().db, sendMail });
  assert.equal(gesendet.length, 0);
  const ergebnis = await operatorUpdateStatus({ ticketId: TICKET, status: 'resolved', benachrichtigen: true }, { db: datenbank().db, sendMail });
  assert.equal(gesendet.length, 1);
  assert.deepEqual(ergebnis.mail, { sent: false, skipped: false });
  await operatorUpdateStatus({ ticketId: TICKET, status: 'resolved', benachrichtigen: true }, { db: datenbank(ticketZeile({ status: 'resolved' })).db, sendMail });
  assert.equal(gesendet.length, 1, 'kein zweites „gelöst“');
  await assert.rejects(operatorUpdateStatus({ ticketId: TICKET, status: 'weg' }, { db: datenbank().db, sendMail }), error => error.status === 400);
});

test('Eingangsbestätigung: geht an den Anfragenden, Fehler bleibt folgenlos', async () => {
  const gesendet = [];
  const ok = await sendTicketReceivedMail({ ticket: ticketZeile(), firstMessage: 'Hallo' }, {
    send: async mail => { gesendet.push(mail); }, env: { APP_BASE_URL: 'https://app.example.com/' },
  });
  assert.deepEqual(ok, { sent: true, skipped: false });
  assert.equal(gesendet[0].to, 'kunde@example.com');
  assert.match(gesendet[0].subject, /^\[T-7\] Ihre Anfrage: Rechnung fehlt$/);
  assert.match(gesendet[0].text, /https:\/\/app\.example\.com\/#support\/33333333/);

  const fehler = await sendTicketReceivedMail({ ticket: ticketZeile() }, { send: async () => { throw new Error('SMTP weg'); }, env: {} });
  assert.deepEqual(fehler, { sent: false, skipped: false, error: 'send_failed' });
  const ohneAdresse = await sendTicketReceivedMail({ ticket: ticketZeile({ requester_email: null }) }, { send: async () => {}, env: {} });
  assert.equal(ohneAdresse.skipped, true);
});

test('Mailvorlagen: Antwort und gelöst nennen die Ticketnummer', () => {
  const antwort = accountMails.ticketReply({ email: 'k@example.com', ticket: ticketZeile(), ticketUrl: null, reply: 'Erledigt.', authorName: 'Support' });
  assert.match(antwort.subject, /^\[T-7\] Antwort:/);
  assert.match(antwort.text, /Erledigt\./);
  assert.match(accountMails.ticketResolved({ email: 'k@example.com', ticket: ticketZeile() }).subject, /Gelöst/);
});

test('Eingaben: Betreff und Nachricht sind Pflicht, Kategorie fällt auf „question“ zurück', () => {
  assert.equal(validateTicketInput({ body: 'x' }).code, 'TICKET_SUBJECT_REQUIRED');
  assert.equal(validateTicketInput({ subject: 'x' }).code, 'TICKET_BODY_REQUIRED');
  assert.equal(validateTicketInput({ subject: 'x'.repeat(201), body: 'y' }).code, 'TICKET_SUBJECT_TOO_LONG');
  assert.equal(validateTicketInput({ subject: 'x', body: 'y', category: 'quatsch' }).value.category, 'question');
});

// ------------------------------------------------------------- Kundenroute

test('Kundenroute: Status hängt am Listener oder am Schalter', () => {
  assert.equal(supportConfiguration({}).enabled, false);
  assert.equal(supportConfiguration({ BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN) }).enabled, true);
  assert.equal(supportConfiguration({ SUPPORT_TICKETS_ENABLED: 'true' }).enabled, true);
  assert.equal(supportConfiguration({ SUPPORT_TICKETS_ENABLED: 'false', BP_DASHBOARD_PORT: '3012', BP_DASHBOARD_READ_TOKEN_SHA256: hex(LESEN) }).enabled, false);
});

function kundenApp({ role = 'member', env = { SUPPORT_TICKETS_ENABLED: 'true' }, service } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { workspaceId: WS, userId: 'u1', role, user: { email: 'kim@example.com', displayName: 'Kim Muster' }, workspace: { name: 'Muster GmbH' } };
    next();
  });
  app.use('/api/support', createSupportRouter({ env, limiter: (_req, _res, next) => next(), service }));
  return app;
}

test('Kundenroute: Mitglieder sehen nur eigene Tickets, Eigentümer alle', async () => {
  const scopes = [];
  const service = { listTicketsForCustomer: async scope => { scopes.push(scope); return []; } };
  await mitServer(kundenApp({ role: 'member', service }), async abruf => { await abruf('/api/support/tickets'); });
  await mitServer(kundenApp({ role: 'owner', service }), async abruf => { await abruf('/api/support/tickets'); });
  assert.deepEqual(scopes, [{ workspaceId: WS, userId: 'u1', ownOnly: true }, { workspaceId: WS, userId: 'u1', ownOnly: false }]);
});

test('Kundenroute: neues Ticket nimmt Workspace und Absender aus der Sitzung', async () => {
  let eingabe;
  const service = { createTicket: async args => { eingabe = args; return { ticket: { id: TICKET }, messages: [], mail: { sent: true } }; } };
  await mitServer(kundenApp({ service }), async abruf => {
    const antwort = await abruf('/api/support/tickets', { method: 'POST', body: JSON.stringify({ subject: 'Hilfe', body: 'Text', page: 'invoices', workspaceId: 'fremd' }) });
    assert.equal(antwort.status, 201);
  });
  assert.equal(eingabe.workspaceId, WS);
  assert.equal(eingabe.requesterEmail, 'kim@example.com');
  assert.equal(eingabe.requesterName, 'Kim Muster');
  assert.equal(eingabe.context.page, 'invoices');
});

test('Kundenroute: ohne Einrichtung 503, unbekanntes Ticket 404, Fehler der Fachlogik mit Code', async () => {
  await mitServer(kundenApp({ env: {} }), async abruf => {
    assert.deepEqual(await (await abruf('/api/support/status')).json(), { available: false, reason: 'not_configured' });
    assert.equal((await abruf('/api/support/tickets')).status, 503);
  });
  const service = {
    getTicketForCustomer: async () => null,
    addCustomerMessage: async () => { throw new SupportError(409, 'TICKET_CLOSED', 'geschlossen'); },
  };
  await mitServer(kundenApp({ service }), async abruf => {
    assert.equal((await abruf(`/api/support/tickets/${TICKET}`)).status, 404);
    const antwort = await abruf(`/api/support/tickets/${TICKET}/messages`, { method: 'POST', body: '{"body":"x"}' });
    assert.equal(antwort.status, 409);
    assert.equal((await antwort.json()).code, 'TICKET_CLOSED');
  });
});

// ------------------------------------------------------------- Migration

test('Migration 067: RLS erzwungen, Betreiberzugriff nur über den transaktionslokalen Schalter', async () => {
  const statements = [];
  await migrationUp({ query: async sql => { statements.push(sql); return { rows: [] }; } });
  const alles = statements.join('\n');
  for (const table of ['support_tickets', 'support_messages', 'support_templates']) {
    assert.match(alles, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
  }
  assert.match(alles, /workspace_id UUID NOT NULL REFERENCES workspaces\(id\) ON DELETE CASCADE/);
  assert.match(alles, /current_setting\('app.operator_scope', true\) = 'bp-dashboard'/);
});
