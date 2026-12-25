import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import express from 'express';
import { createBetaRequestRouter, validateBetaRequestInput } from '../routes/betaRequest.js';
import {
  anfrageView,
  betaInvitationMail,
  betaRejectionMail,
  betaRequestMail,
  betaRequestRecipient,
  operationHash,
  submitBetaRequest,
} from '../services/betaRequests.js';

const ENV = { SIGNUP_ENABLED: 'true' };
const ORIGIN = 'https://solooffice.de';

async function withServer({ env = ENV, submit, limiter = (_req, _res, next) => next() } = {}, run) {
  const calls = [];
  const fake = submit || (async value => { calls.push(value); return { ok: true }; });
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/signup/beta-request', createBetaRequestRouter({ limiter, env, submit: async (value, options) => { if (submit) calls.push(value); return fake(value, options); } }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/signup/beta-request`;
  const request = (body, { origin = ORIGIN, method = 'POST', contentType = 'application/json', headers = {} } = {}) => fetch(base, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), ...(contentType ? { 'Content-Type': contentType } : {}), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  try {
    await run({ request, calls });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

/**
 * Kleine Ersatzdatenbank für submitBetaRequest: merkt Einfügungen und
 * beantwortet die Frage nach einer Bestätigung in den letzten 24 Stunden.
 */
function fakeSubmitDb({ recentConfirmation = false } = {}) {
  const queries = [];
  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/INSERT INTO beta_requests/.test(sql)) return { rows: [{ id: '11111111-1111-4111-8111-111111111111', kind: params[0], email: params[1], usage: params[2], message: params[3], status: 'offen', created_at: new Date() }] };
      if (/confirmation_sent_at/.test(sql) && /SELECT/.test(sql)) return { rows: recentConfirmation ? [{ one: 1 }] : [] };
      return { rows: [], rowCount: 1 };
    },
  };
}

test('Eingabeprüfung: Adresse Pflicht, Nachricht begrenzt, Art und Nutzung bereinigt', () => {
  assert.equal(validateBetaRequestInput({}).field, 'email');
  assert.equal(validateBetaRequestInput({ email: 'x' }).field, 'email');
  assert.equal(validateBetaRequestInput({ email: 'a@b.de', message: 'x'.repeat(2001) }).field, 'message');
  assert.deepEqual(validateBetaRequestInput({ email: ' A@B.de ', kind: 'warteliste', usage: 'team', message: ' Hi\r\n ' }).value,
    { kind: 'warteliste', email: 'a@b.de', usage: 'team', message: 'Hi' });
  assert.deepEqual(validateBetaRequestInput({ email: 'a@b.de', kind: 'x', usage: 'y' }).value, { kind: 'einladung', email: 'a@b.de', usage: '', message: '' });
});

test('Gültige Anfrage von solooffice.de wird lokal gespeichert, CORS ohne Cookies', async () => {
  await withServer({}, async ({ request, calls }) => {
    const res = await request({ email: 'max@example.de', usage: 'allein', message: 'Hallo' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
    assert.deepEqual(calls, [{ kind: 'einladung', email: 'max@example.de', usage: 'allein', message: 'Hallo' }]);
  });
});

test('Preflight nur für erlaubte Herkunft', async () => {
  await withServer({}, async ({ request }) => {
    const ok = await request(undefined, { method: 'OPTIONS', contentType: null, headers: { 'Access-Control-Request-Method': 'POST' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
    assert.match(ok.headers.get('access-control-allow-headers'), /Content-Type/);
    const bad = await request(undefined, { method: 'OPTIONS', origin: 'https://evil.example', contentType: null });
    assert.equal(bad.status, 403);
  });
});

test('Fremde oder fehlende Herkunft, falscher Typ und Honeypot werden nicht gespeichert', async () => {
  await withServer({}, async ({ request, calls }) => {
    assert.equal((await request({ email: 'a@b.de' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await request({ email: 'a@b.de' }, { origin: null })).status, 403);
    assert.equal((await request('email=a@b.de', { contentType: 'application/x-www-form-urlencoded' })).status, 415);
    const bot = await request({ email: 'a@b.de', website: 'http://spam.example' });
    assert.equal(bot.status, 200);
    const invalid = await request({ email: 'kaputt' });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).field, 'email');
    assert.equal(calls.length, 0);
  });
});

test('Ohne eingeschaltete Registrierung 404, Speicherfehler mit Hinweis auf info@solooffice.de', async () => {
  await withServer({ env: { SIGNUP_ENABLED: 'false', CONTROL_PLANE_URL: 'http://cp:4100', CONTROL_PLANE_INTERNAL_SECRET: 's'.repeat(48) } }, async ({ request, calls }) => {
    assert.equal((await request({ email: 'a@b.de' })).status, 404);
    assert.equal(calls.length, 0);
  });
  await withServer({ submit: async () => { throw new Error('connect ECONNREFUSED 10.0.0.7:5432'); } }, async ({ request }) => {
    const res = await request({ email: 'a@b.de' });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'BETA_REQUEST_NOT_SAVED');
    assert.match(body.error, /info@solooffice\.de/);
    assert.doesNotMatch(body.error, /Registrierung|10\.0\.0\.7/);
  });
});

test('Dienst: speichert, Mail ans Betreiberpostfach mit Antwortadresse, Bestätigung höchstens einmal in 24 Stunden', async () => {
  const sent = [];
  const send = async mail => { sent.push(mail); return { sent: true }; };
  const env = { BETA_REQUEST_EMAIL: 'beta@betrieb.example' };
  const db = fakeSubmitDb();
  assert.deepEqual(await submitBetaRequest({ kind: 'warteliste', email: 'max@example.de', usage: 'team', message: 'Hallo <b>' }, { db, env, send }), { ok: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, 'beta@betrieb.example');
  assert.equal(sent[0].replyTo, 'max@example.de');
  assert.ok(!sent[0].html.includes('<b>'));
  assert.equal(sent[1].to, 'max@example.de');

  sent.length = 0;
  await submitBetaRequest({ kind: 'einladung', email: 'max@example.de', usage: '', message: '' }, { db: fakeSubmitDb({ recentConfirmation: true }), env, send });
  assert.deepEqual(sent.map(mail => mail.to), ['beta@betrieb.example']);

  // Mailfehler: die Anfrage bleibt gespeichert, das Formular meldet trotzdem Erfolg.
  const failing = async () => { throw new Error('SMTP weg'); };
  assert.deepEqual(await submitBetaRequest({ kind: 'einladung', email: 'x@example.de', usage: '', message: '' }, { db: fakeSubmitDb(), env, send: failing }), { ok: true });
});

test('Vertragsformat Anfrage, Mails und Vorgangs-Hash', () => {
  const row = {
    id: '11111111-1111-4111-8111-111111111111', kind: 'einladung', email: 'a@b.de', usage: '', message: '', status: 'angenommen',
    created_at: new Date('2026-12-01T10:00:00Z'), decided_at: new Date('2026-12-02T10:00:00Z'), decided_by: 'Steffen',
    invite_sent_at: null, invite_expires_at: new Date('2026-12-16T10:00:00Z'), invite_redeemed_at: null,
  };
  assert.deepEqual(anfrageView(row), {
    id: row.id, art: 'einladung', email: 'a@b.de', nutzung: null, nachricht: null, status: 'angenommen',
    erstellt: '2026-12-01T10:00:00.000Z', entschieden: '2026-12-02T10:00:00.000Z', entschiedenVon: 'Steffen',
    einladungVersendet: null, einladungGueltigBis: '2026-12-16T10:00:00.000Z', einladungEingeloest: null,
  });
  assert.equal(anfrageView({ ...row, usage: 'team' }).nutzung, 'team');
  const invitation = betaInvitationMail({ link: 'https://app.solooffice.de/?einladung=abc', validUntil: new Date('2026-12-16T10:00:00Z') });
  assert.match(invitation.text, /\?einladung=abc/);
  assert.match(invitation.text, /16\.12\.2026/);
  // Stil der übrigen Systemmails: Sie-Form, Knopf mit dem Link, keine Du-Ansprache.
  assert.equal(invitation.subject, 'SoloOffice: Ihre Einladung zur Beta');
  assert.match(invitation.html, /Konto anlegen/);
  assert.match(invitation.html, /href="https:\/\/app\.solooffice\.de\/\?einladung=abc"/);
  assert.doesNotMatch(invitation.text, /\b(du|dein|deine)\b/i);
  assert.ok(betaRejectionMail().subject);
  assert.match(betaRequestMail({ kind: 'einladung', email: 'a@b.de', usage: 'allein', message: '' }).subject, /Einladungscode/);
  assert.equal(betaRequestRecipient({}), 'info@solooffice.de');
  const a = operationHash('entscheidung', row.id, { entscheidung: 'annehmen', akteur: 'S', absageMail: false });
  assert.equal(a, operationHash('entscheidung', row.id, { entscheidung: 'annehmen', akteur: 'S', absageMail: false }));
  assert.notEqual(a, operationHash('entscheidung', row.id, { entscheidung: 'ablehnen', akteur: 'S', absageMail: false }));
});

test('Mengenbegrenzung greift vor dem Speichern', async () => {
  const limiter = (_req, res) => res.status(429).json({ error: 'Zu viele Anfragen.' });
  await withServer({ limiter }, async ({ request, calls }) => {
    assert.equal((await request({ email: 'a@b.de' })).status, 429);
    assert.equal(calls.length, 0);
  });
});

test('Schlüssel der Mengenbegrenzung enthält keine IP-Adresse', async () => {
  const { anonymousIpKey } = await import('../routes/betaRequest.js');
  const key = anonymousIpKey('203.0.113.9');
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(key, anonymousIpKey('203.0.113.9'));
  assert.notEqual(key, anonymousIpKey('203.0.113.10'));
  // Das Hex-Format oben schließt die IP im Klartext aus. Einzelne Ziffernfolgen wie
  // „203“ kommen im zufälligen Schlüssel zufällig vor und taugen nicht als Prüfung.
  // Ein Hash ohne Geheimnis ließe sich durch Ausprobieren aller IPs zurückrechnen.
  assert.notEqual(key, createHash('sha256').update('203.0.113.9').digest('hex').slice(0, 32));
});
