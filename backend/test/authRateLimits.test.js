import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authAccountKey,
  createAuthRateLimits,
  isAccountLimitedAuthRoute,
  isStrictAuthRoute,
} from '../middleware/authRateLimits.js';

test('Streng gedrosselt sind nur Endpunkte mit Zugangsdaten, nicht /me, /config oder Logout', () => {
  for (const [method, path] of [['POST', '/login'], ['POST', '/login/'], ['POST', '/forgot-password'], ['GET', '/verify-email'], ['DELETE', '/account']]) {
    assert.equal(isStrictAuthRoute(method, path), true, `${method} ${path}`);
  }
  for (const [method, path] of [['GET', '/me'], ['GET', '/config'], ['POST', '/logout'], ['GET', '/login']]) {
    assert.equal(isStrictAuthRoute(method, path), false, `${method} ${path}`);
  }
  assert.equal(isAccountLimitedAuthRoute('POST', '/login'), true);
  assert.equal(isAccountLimitedAuthRoute('POST', '/register'), false);
});

test('Kontoschlüssel ist ein Hash der normalisierten E-Mail und nie die Adresse selbst', () => {
  const a = authAccountKey({ email: ' Test@Example.COM ' });
  assert.equal(a, authAccountKey({ email: 'test@example.com' }));
  assert.match(a, /^[0-9a-f]{40}$/);
  assert.equal(authAccountKey({}), null);
  assert.equal(authAccountKey({ email: 'x'.repeat(400) }), null);
});

function run(middleware, req) {
  return new Promise(resolve => middleware(req, {}, error => resolve({ passed: true, error })));
}

test('Limiter greifen nur auf strengen Routen, das Kontolimit nur bei Login und Passwort vergessen', async () => {
  const seen = [];
  const factory = options => (req, res, next) => { seen.push(options.name); next(); };
  const middleware = createAuthRateLimits({ env: {}, limiterFactory: factory });

  await run(middleware, { method: 'GET', path: '/me', body: {} });
  assert.deepEqual(seen, []);

  await run(middleware, { method: 'POST', path: '/register', body: { email: 'a@example.com' } });
  assert.deepEqual(seen.splice(0), ['auth-ip']);

  await run(middleware, { method: 'POST', path: '/login', body: { email: 'a@example.com' } });
  assert.deepEqual(seen.splice(0), ['auth-ip', 'auth-account']);

  await run(middleware, { method: 'POST', path: '/login', body: {} });
  assert.deepEqual(seen.splice(0), ['auth-ip']);
});

test('Ein ablehnender Limiter stoppt die Kette', async () => {
  const factory = options => (req, res, next) => (options.name === 'auth-ip' ? next(new Error('limit')) : next());
  const middleware = createAuthRateLimits({ env: {}, limiterFactory: factory });
  const result = await run(middleware, { method: 'POST', path: '/login', body: { email: 'a@example.com' } });
  assert.equal(result.error.message, 'limit');
});

test('Grenzen kommen aus der Umgebung, ungültige Werte fallen auf die Standards zurück', () => {
  const calls = [];
  createAuthRateLimits({ env: { AUTH_RATE_LIMIT_MAX: '5', AUTH_ACCOUNT_RATE_LIMIT_MAX: 'abc' }, limiterFactory: o => { calls.push([o.name, o.max]); return () => {}; } });
  assert.deepEqual(calls, [['auth-ip', 5], ['auth-account', 10]]);
});
