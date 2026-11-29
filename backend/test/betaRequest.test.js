import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createBetaRequestRouter, validateBetaRequestInput } from '../routes/betaRequest.js';
import { verifyControlPlaneRequest } from '../utils/controlPlaneAuth.js';

const SECRET = 's'.repeat(48);
const ENV = { CONTROL_PLANE_URL: 'http://cp:4100', CONTROL_PLANE_INTERNAL_SECRET: SECRET };
const ORIGIN = 'https://solooffice.de';

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

async function withServer({ env = ENV, fetchImpl = async () => jsonResponse(200, { ok: true }), limiter = (_req, _res, next) => next() } = {}, run) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://cp:4100')) {
      calls.push({ url: String(url), init, body: JSON.parse(init.body) });
      return fetchImpl(String(url), init);
    }
    return realFetch(url, init);
  };
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/signup/beta-request', createBetaRequestRouter({ limiter, env }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/signup/beta-request`;
  const request = (body, { origin = ORIGIN, method = 'POST', contentType = 'application/json', headers = {} } = {}) => realFetch(base, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), ...(contentType ? { 'Content-Type': contentType } : {}), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  try {
    await run({ request, calls });
  } finally {
    globalThis.fetch = realFetch;
    await new Promise(resolve => server.close(resolve));
  }
}

test('Eingabeprüfung: Adresse Pflicht, Nachricht begrenzt, Art und Nutzung bereinigt', () => {
  assert.equal(validateBetaRequestInput({}).field, 'email');
  assert.equal(validateBetaRequestInput({ email: 'x' }).field, 'email');
  assert.equal(validateBetaRequestInput({ email: 'a@b.de', message: 'x'.repeat(2001) }).field, 'message');
  assert.deepEqual(validateBetaRequestInput({ email: ' A@B.de ', kind: 'warteliste', usage: 'team', message: ' Hi\r\n ' }).value,
    { kind: 'warteliste', email: 'a@b.de', usage: 'team', message: 'Hi' });
  assert.deepEqual(validateBetaRequestInput({ email: 'a@b.de', kind: 'x', usage: 'y' }).value, { kind: 'einladung', email: 'a@b.de', usage: '', message: '' });
});

test('Gültige Anfrage von solooffice.de geht signiert ans Control Plane, CORS ohne Cookies', async () => {
  await withServer({}, async ({ request, calls }) => {
    const res = await request({ email: 'max@example.de', usage: 'allein', message: 'Hallo' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://cp:4100/internal/fachapp/signup/beta-request');
    assert.equal(calls[0].body.email, 'max@example.de');
    assert.equal(calls[0].body.kind, 'einladung');
    assert.equal(calls[0].body.clientIp, '127.0.0.1');
    const headers = Object.fromEntries(Object.entries(calls[0].init.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const check = verifyControlPlaneRequest({
      secret: SECRET,
      timestamp: headers['x-control-plane-timestamp'],
      signature: headers['x-control-plane-signature'],
      idempotencyKey: 'egal',
      method: 'POST',
      path: '/internal/fachapp/signup/beta-request',
      body: calls[0].init.body,
    });
    assert.equal(check.ok, true);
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

test('Fremde oder fehlende Herkunft, falscher Typ und Honeypot erreichen das Control Plane nicht', async () => {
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

test('Ohne Control Plane 404, Ausfall der Gegenseite ohne Registrierungs-Wortlaut', async () => {
  await withServer({ env: {} }, async ({ request }) => {
    assert.equal((await request({ email: 'a@b.de' })).status, 404);
  });
  await withServer({ fetchImpl: async () => jsonResponse(503, { error: 'x', code: 'BETA_REQUEST_NOT_SENT' }) }, async ({ request }) => {
    const res = await request({ email: 'a@b.de' });
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.match(body.error, /info@solooffice\.de/);
    assert.doesNotMatch(body.error, /Registrierung/);
  });
  await withServer({ fetchImpl: async () => jsonResponse(429, { error: 'Zu viele Anfragen.', code: 'RATE_LIMIT' }) }, async ({ request }) => {
    const res = await request({ email: 'a@b.de' });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '600');
  });
});

test('Mengenbegrenzung greift vor dem Control Plane', async () => {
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
  assert.ok(!key.includes('203'));
});
