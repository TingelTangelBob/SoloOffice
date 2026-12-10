import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createSignupRouter } from '../routes/signup.js';
import { effectiveRegistrationMode } from '../routes/auth.js';
import { csrfProtection } from '../middleware/auth.js';
import {
  NEUTRAL_RESEND_MESSAGE,
  NEUTRAL_START_MESSAGE,
  mapSignupConfig,
  mapStatusResponse,
  mapVerifyResponse,
  normalizeClientIp,
  validateStartInput,
  validateToken,
} from '../services/signupMapping.js';
import { SignupError, signupConfig } from '../services/localSignup.js';
import { signupEnabled, signupRegistrationMode } from '../utils/signupConfig.js';

// Testfelder reicht die Fachapp nur im Testbetrieb durch.
process.env.EXPOSE_INVITATION_TOKENS = 'true';

const SECRET = 's'.repeat(48);
const CONFIGURED_ENV = { CONTROL_PLANE_URL: 'http://cp:4100', CONTROL_PLANE_INTERNAL_SECRET: SECRET };
const LOCAL_ENV = { CONTROL_PLANE_URL: '', CONTROL_PLANE_INTERNAL_SECRET: '', SIGNUP_ENABLED: 'true' };
const TOKEN = 'T0kenT0kenT0kenT0kenT0ken_-abc';
const VALID_START = { email: 'Kunde@Example.test', name: 'Muster GmbH', acceptTerms: true, acceptPrivacy: true };

/** Einfacher Zähler als Ersatz für das datenbankgestützte Limit. */
function memoryLimiter(max) {
  let hits = 0;
  return (_req, res, next) => {
    hits += 1;
    if (hits > max) { res.set('Retry-After', '30'); return res.status(429).json({ error: 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.' }); }
    return next();
  };
}

/**
 * Ersatz für services/localSignup.js: zeichnet Aufrufe auf und antwortet mit
 * `answers[aktion]` (Wert oder Funktion; eine geworfene SignupError wird zur Ablehnung).
 */
function fakeService(answers = {}) {
  const calls = [];
  const answer = async (action, input) => {
    calls.push({ action, input });
    const value = answers[action];
    if (value instanceof Error) throw value;
    return typeof value === 'function' ? value(input) : (value ?? {});
  };
  return {
    calls,
    SignupError,
    signupConfig: env => (answers.config ? answer('config', env) : signupConfig(env)),
    startSignup: input => answer('start', input),
    resendSignup: input => answer('resend', input),
    verifySignup: input => answer('verify', input),
    signupStatus: input => answer('status', input),
  };
}

async function withServer({ env = LOCAL_ENV, answers = {}, writeMax = 1000 }, run) {
  const server = http.createServer();
  const previousEnv = { ...process.env };
  Object.assign(process.env, env);
  const service = fakeService(answers);
  try {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/api/signup', createSignupRouter({ writeLimiter: memoryLimiter(writeMax), readLimiter: (_req, _res, next) => next(), env: process.env, service }));
    server.on('request', app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/signup`;
    const request = async (method, path, body, headers = {}) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9', ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json(), headers: response.headers };
    };
    await run({ request, calls: service.calls });
  } finally {
    await new Promise(resolve => server.close(resolve));
    for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
  }
}

test('Schalter: SIGNUP_ENABLED schaltet ein und aus, ohne Wert gilt der gehostete Betrieb; Modus fällt auf invite_only zurück', () => {
  assert.equal(signupEnabled({}), false);
  assert.equal(signupEnabled(CONFIGURED_ENV), true);
  assert.equal(signupEnabled({ ...CONFIGURED_ENV, SIGNUP_ENABLED: 'false' }), false);
  assert.equal(signupEnabled({ SIGNUP_ENABLED: 'true' }), true);
  assert.equal(signupEnabled({ SIGNUP_ENABLED: 'ja' }), false);
  assert.equal(signupEnabled({ SOLOOFFICE_HOSTED: 'true' }), true);
  assert.equal(signupEnabled({ SOLOOFFICE_HOSTED: 'true', SIGNUP_ENABLED: 'false' }), false);
  assert.equal(signupEnabled({ SOLOOFFICE_HOSTED: 'ja' }), false);
  assert.equal(signupRegistrationMode({}), 'invite_only');
  assert.equal(signupRegistrationMode({ SIGNUP_REGISTRATION_MODE: 'OPEN' }), 'open');
  assert.equal(signupRegistrationMode({ SIGNUP_REGISTRATION_MODE: 'offen' }), 'invite_only');
});

test('ohne eingeschaltete Registrierung (Self-Hosting) antworten alle Routen mit 404 und rufen nichts', async () => {
  for (const env of [{ CONTROL_PLANE_URL: '', CONTROL_PLANE_INTERNAL_SECRET: '', SIGNUP_ENABLED: '' }, { ...CONFIGURED_ENV, SIGNUP_ENABLED: 'false' }]) {
    await withServer({ env }, async ({ request, calls }) => {
      for (const [method, path, body] of [['GET', '/config'], ['POST', '/start', VALID_START], ['POST', '/resend', { email: 'a@b.de' }], ['POST', '/verify', { token: TOKEN }], ['GET', '/status']]) {
        const result = await request(method, path, body, { 'X-Signup-Token': TOKEN });
        assert.equal(result.status, 404, `${method} ${path}`);
      }
      assert.equal(calls.length, 0);
    });
  }
});

test('Validierung: E-Mail, Name, Zustimmungen, Tarif und Einladungscode werden vor dem Aufruf geprüft', async () => {
  await withServer({}, async ({ request, calls }) => {
    const cases = [
      [{ ...VALID_START, email: 'keine-adresse' }, 'email'],
      [{ ...VALID_START, name: 'A' }, 'name'],
      [{ ...VALID_START, name: 'x'.repeat(121) }, 'name'],
      [{ ...VALID_START, acceptTerms: false }, 'acceptTerms'],
      [{ ...VALID_START, acceptPrivacy: 'true' }, 'acceptPrivacy'],
      [{ ...VALID_START, planId: 'a b' }, 'planId'],
      [{ ...VALID_START, inviteToken: 'zu kurz!' }, 'inviteToken'],
    ];
    for (const [body, field] of cases) {
      const result = await request('POST', '/start', body);
      assert.equal(result.status, 400, field);
      assert.equal(result.body.field, field);
      assert.equal(result.body.code, 'SIGNUP_INVALID');
    }
    assert.equal((await request('POST', '/resend', { email: 'nein' })).status, 400);
    assert.equal((await request('POST', '/verify', { token: 'kurz' })).status, 400);
    assert.equal((await request('GET', '/status')).status, 404);
    assert.equal(calls.length, 0);
  });
});

test('config: lokale Registrierung ohne Tarife und ohne Zahlung, Modus aus SIGNUP_REGISTRATION_MODE', async () => {
  await withServer({}, async ({ request }) => {
    const result = await request('GET', '/config');
    assert.equal(result.status, 200);
    assert.equal(result.body.registrationMode, 'invite_only');
    assert.equal(result.body.inviteRequired, true);
    assert.deepEqual(result.body.plans, []);
  });
  await withServer({ env: { ...LOCAL_ENV, SIGNUP_REGISTRATION_MODE: 'open' } }, async ({ request }) => {
    const result = await request('GET', '/config');
    assert.equal(result.body.registrationMode, 'open');
    assert.equal(result.body.inviteRequired, false);
  });
});

test('start: neutrale Antwort, E-Mail normalisiert, Eingabe geht geprüft an den Dienst', async () => {
  const answers = { start: input => (input.inviteToken ? { ok: true, verificationToken: 'GEHEIM-TESTTOKEN-1234567890' } : { ok: true }) };
  await withServer({ answers }, async ({ request, calls }) => {
    const first = await request('POST', '/start', { ...VALID_START, inviteToken: 'invite-token-1234567890' });
    const second = await request('POST', '/start', VALID_START);
    assert.equal(first.status, 200);
    assert.equal(first.body.message, second.body.message);
    assert.equal(first.body.message, NEUTRAL_START_MESSAGE);
    assert.equal(first.body.verificationToken, 'GEHEIM-TESTTOKEN-1234567890');
    assert.equal(second.body.verificationToken, undefined);
    assert.equal(calls[0].input.email, 'kunde@example.test');
    assert.equal(calls[0].input.inviteToken, 'invite-token-1234567890');
  });
});

test('start: ohne Testbetrieb erscheint verificationToken nie', async () => {
  for (const value of [undefined, 'false', 'TRUE', '1']) {
    if (value === undefined) delete process.env.EXPOSE_INVITATION_TOKENS; else process.env.EXPOSE_INVITATION_TOKENS = value;
    try {
      await withServer({ answers: { start: { ok: true, verificationToken: 'TESTTOKEN-1234567890' } } }, async ({ request }) => {
        const result = await request('POST', '/start', VALID_START);
        assert.equal(result.body.verificationToken, undefined);
        assert.ok(!JSON.stringify(result.body).includes('TESTTOKEN'));
      });
      assert.equal(mapStatusResponse({ state: 'invitation_sent', ownerInvitation: { link: 'https://app.example.test/?invite=abc' } }).ownerInvitation, undefined);
    } finally {
      process.env.EXPOSE_INVITATION_TOKENS = 'true';
    }
  }
});

test('start: Ablehnung des Einladungscodes mit deutscher Meldung und Feld inviteToken, Limit mit Retry-After', async () => {
  await withServer({ answers: { start: new SignupError(403, 'INVITE_EXPIRED', 'Der Einladungscode ist abgelaufen.') } }, async ({ request }) => {
    const result = await request('POST', '/start', VALID_START);
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { error: 'Der Einladungscode ist abgelaufen.', code: 'INVITE_EXPIRED', field: 'inviteToken' });
  });
  await withServer({ answers: { start: new SignupError(429, 'SIGNUP_RATE_LIMITED', 'Bitte kurz warten.') } }, async ({ request }) => {
    const result = await request('POST', '/start', VALID_START);
    assert.equal(result.status, 429);
    assert.equal(result.headers.get('retry-after'), '60');
    assert.equal(result.body.field, undefined);
  });
});

test('resend: immer neutral, auch wenn der Dienst die Adresse ablehnt', async () => {
  for (const answer of [{ ok: true }, new SignupError(404, 'NOT_FOUND', 'Kein Konto'), new SignupError(409, 'X', 'schon bestätigt')]) {
    await withServer({ answers: { resend: answer } }, async ({ request, calls }) => {
      const result = await request('POST', '/resend', { email: 'Wer@Example.test' });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, { ok: true, message: NEUTRAL_RESEND_MESSAGE });
      assert.equal(calls[0].input.email, 'wer@example.test');
    });
  }
});

test('Rate-Limit je IP: nach dem Limit antwortet start mit 429 und Retry-After, ohne den Dienst zu rufen', async () => {
  await withServer({ writeMax: 2, answers: { start: { ok: true } } }, async ({ request, calls }) => {
    assert.equal((await request('POST', '/start', VALID_START)).status, 200);
    assert.equal((await request('POST', '/start', VALID_START)).status, 200);
    const limited = await request('POST', '/start', VALID_START);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '30');
    assert.equal(calls.length, 2);
  });
});

test('verify: weiter zur Workspace-Anlage mit Status-Token, ungültiger Link 400', async () => {
  await withServer({ answers: { verify: { verified: true, next: 'workspace', statusToken: TOKEN, statusTokenExpiresInSeconds: 3600 } } }, async ({ request, calls }) => {
    const result = await request('POST', '/verify', { token: TOKEN, clientIp: '6.6.6.6' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { verified: true, next: 'workspace', statusToken: TOKEN, statusTokenExpiresInSeconds: 3600 });
    assert.deepEqual(calls[0].input, { token: TOKEN });
  });
  await withServer({ answers: { verify: new SignupError(400, 'VERIFICATION_INVALID', 'Der Bestätigungslink ist ungültig oder abgelaufen.') } }, async ({ request }) => {
    const result = await request('POST', '/verify', { token: TOKEN });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'VERIFICATION_INVALID');
  });
});

test('verify: direkt zum Einrichtungsformular nur mit relativem /?invite=-Link, sonst Warteseite; login ohne Link', async () => {
  const link = `/?invite=${'a'.repeat(43)}`;
  await withServer({ answers: { verify: { verified: true, next: 'setup', setupLink: link } } }, async ({ request }) => {
    assert.deepEqual((await request('POST', '/verify', { token: TOKEN })).body, { verified: true, next: 'setup', setupLink: link });
  });
  for (const fremd of ['https://evil.example/?invite=' + 'a'.repeat(43), '//evil.example/?invite=' + 'a'.repeat(43), '/?invite=kurz', `/?invite=${'a'.repeat(43)}&next=x`]) {
    await withServer({ answers: { verify: { verified: true, next: 'setup', setupLink: fremd, statusToken: TOKEN } } }, async ({ request }) => {
      const body = (await request('POST', '/verify', { token: TOKEN })).body;
      assert.equal(body.next, 'workspace');
      assert.equal(body.setupLink, undefined);
    });
  }
  await withServer({ answers: { verify: { verified: true, next: 'login' } } }, async ({ request }) => {
    assert.deepEqual((await request('POST', '/verify', { token: TOKEN })).body, { verified: true, next: 'login' });
  });
  await withServer({ answers: { status: { state: 'invitation_sent', setupLink: link } } }, async ({ request }) => {
    assert.equal((await request('GET', `/status?token=${TOKEN}`)).body.setupLink, link);
  });
  await withServer({ answers: { status: { state: 'creating_workspace', setupLink: link } } }, async ({ request }) => {
    assert.equal((await request('GET', `/status?token=${TOKEN}`)).body.setupLink, undefined);
  });
});

test('status: Token aus Header oder ?token=, Testfeld ownerInvitation wird durchgereicht, abgelaufen 404', async () => {
  await withServer({ answers: { status: { state: 'creating_workspace' } } }, async ({ request, calls }) => {
    assert.equal((await request('GET', '/status')).status, 404);
    const result = await request('GET', '/status', null, { 'X-Signup-Token': TOKEN });
    assert.equal(result.body.state, 'creating_workspace');
    assert.deepEqual(calls[0].input, { token: TOKEN });
  });
  await withServer({ answers: { status: { state: 'invitation_sent', ownerInvitation: { link: 'https://app.test/?invite=abc' } } } }, async ({ request, calls }) => {
    const result = await request('GET', `/status?token=${TOKEN}`);
    assert.deepEqual(result.body, { state: 'invitation_sent', ownerInvitation: { link: 'https://app.test/?invite=abc' } });
    assert.equal(calls[0].input.token, TOKEN);
  });
  await withServer({ answers: { status: new SignupError(404, 'STATUS_TOKEN_INVALID', 'Der Link zur Statusanzeige ist abgelaufen.') } }, async ({ request }) => {
    assert.equal((await request('GET', `/status?token=${TOKEN}`)).status, 404);
  });
});

test('resume-checkout: ohne Zahlung nur der Zustand, nie eine Adresse', async () => {
  await withServer({ answers: { status: { state: 'invitation_sent' } } }, async ({ request, calls }) => {
    assert.equal((await request('POST', '/resume-checkout', { token: 'kurz' })).status, 404);
    const result = await request('POST', '/resume-checkout', { token: TOKEN });
    assert.deepEqual(result.body, { state: 'invitation_sent' });
    assert.deepEqual(calls[0].input, { token: TOKEN, resumeCheckout: true });
  });
});

test('lokale Konfiguration: ohne Stripe keine Tarife, Beta-Abo aus', () => {
  const config = mapSignupConfig(signupConfig({}));
  assert.equal(config.inviteRequired, true);
  assert.deepEqual(config.plans, []);
  assert.equal(config.betaSignupAvailable, false);
  assert.equal(mapSignupConfig({ betaSignupEnabled: true, betaSignupAvailable: true }).betaSignupAvailable, true);
  assert.equal(mapSignupConfig({ betaSignupEnabled: 'true', betaSignupAvailable: 'true' }).betaSignupEnabled, false);
});

test('Abbildung: unbekannte Zustände werden vorsichtig gedeutet', () => {
  assert.equal(mapStatusResponse({ state: 'irgendwas' }).state, 'failed');
  assert.equal(mapStatusResponse({ state: 'creating_workspace' }).state, 'creating_workspace');
  assert.equal(mapVerifyResponse({ next: 'sonstwas' }).next, 'awaiting_access');
  assert.equal(mapVerifyResponse({ next: 'workspace', statusToken: 'kurz' }).statusToken, undefined);
  assert.equal(normalizeClientIp('::ffff:198.51.100.4'), '198.51.100.4');
  assert.equal(normalizeClientIp('kein-ip'), null);
  assert.equal(validateToken('a b c d e f g h i j k l m n o p'), null);
  assert.equal(validateStartInput({ ...VALID_START, referralToken: 'a'.repeat(43) }).value.referralToken, 'a'.repeat(43));
  assert.ok(validateStartInput({ ...VALID_START, referralToken: 'zu kurz' }).error);
  assert.equal(validateStartInput({ ...VALID_START, name: '  Eva   Muster\u0000 ' }).value.name, 'Eva Muster');
});

test('Fachapp-Registrierung: mit Control Plane immer geschlossen, ohne unverändert; CSRF-Ausnahme für die öffentlichen Schritte', () => {
  assert.equal(effectiveRegistrationMode({ ...CONFIGURED_ENV, REGISTRATION_MODE: 'open' }), 'invite-only');
  assert.equal(effectiveRegistrationMode({}), 'closed-after-first');
  assert.equal(effectiveRegistrationMode({ REGISTRATION_MODE: 'invite-only' }), 'invite-only');
  assert.equal(effectiveRegistrationMode({ REGISTRATION_MODE: 'open' }), 'open');
  for (const path of ['/signup/start', '/signup/resend', '/signup/verify', '/signup/resume-checkout']) {
    let passed = false;
    csrfProtection({ method: 'POST', path, headers: {}, get: () => undefined }, { status: () => ({ json: () => undefined }) }, () => { passed = true; });
    assert.equal(passed, true, path);
  }
});
