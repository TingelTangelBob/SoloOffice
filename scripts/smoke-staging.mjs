#!/usr/bin/env node
import { strict as assert } from 'node:assert';

const baseUrl = new URL(process.argv[2] || 'https://app.staging.solooffice.de');
assert.equal(baseUrl.protocol, 'https:', 'Smoke-Test erwartet HTTPS');
assert.equal(baseUrl.pathname, '/', 'Basis-URL darf keinen Pfad enthalten');

async function get(path) {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { accept: 'text/html,application/json,*/*' },
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.status < 300 && response.status >= 200, `${path}: HTTP ${response.status}`);
  return response;
}

const checked = [];
const htmlResponse = await get('/');
const html = await htmlResponse.text();
assert.match(html, /<html[\s>]/i, 'Startseite enthält kein HTML-Dokument');
assert.match(html, /<div[^>]+id=["']root["']/i, 'Startseite enthält keinen App-Root');
checked.push(`GET / → ${htmlResponse.status}`);

const healthResponse = await get('/healthz');
assert.equal((await healthResponse.text()).trim(), 'ok', '/healthz meldet keinen erwarteten Status');
checked.push(`GET /healthz → ${healthResponse.status} (ok)`);

const authResponse = await fetch(new URL('/api/auth/me', baseUrl), {
  headers: { accept: 'application/json' },
  redirect: 'manual',
  signal: AbortSignal.timeout(15_000),
});
assert.equal(authResponse.status, 401, 'Anonymer API-Aufruf muss 401 liefern');
assert.ok(authResponse.headers.has('x-request-id'), '401-Antwort enthält keine X-Request-ID');
checked.push(`GET /api/auth/me anonym → 401 + X-Request-ID`);

const assets = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/gi)]
  .map(match => match[1]);
assert.ok(assets.some(asset => /\.js(?:\?|$)/.test(asset)), 'Kein JavaScript-Bundle in der Startseite gefunden');
for (const asset of assets) {
  const assetUrl = new URL(asset, baseUrl);
  assert.equal(assetUrl.origin, baseUrl.origin, `Asset verweist auf fremde Origin: ${asset}`);
  const response = await get(assetUrl.pathname + assetUrl.search);
  const contentType = response.headers.get('content-type') || '';
  assert.match(contentType, /javascript|css|text\/plain/i, `${asset}: unerwarteter Content-Type`);
  await response.arrayBuffer();
  checked.push(`GET ${assetUrl.pathname} → ${response.status}`);
}

console.log(`timestamp=${new Date().toISOString()}`);
console.log(`base=${baseUrl.origin}`);
console.log(`build_commit=per-HTTP nicht veröffentlicht; separat per Server-Image-Label prüfen`);
console.log(`checks=${checked.length}`);
for (const item of checked) console.log(`PASS ${item}`);
console.log('result=PASS (nur lesend, ohne Anmeldung)');
