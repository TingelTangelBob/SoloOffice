// Prüft, ob der CSP-Hash in nginx-security-headers.conf zum Inline-Skript in
// index.html passt (SO-63, H2). Aufruf: node scripts/csp-hash.mjs
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const conf = readFileSync(new URL('../nginx-security-headers.conf', import.meta.url), 'utf8');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const hashes = inline.map(code => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
const missing = hashes.filter(hash => !conf.includes(hash));
if (missing.length) {
  console.error(`CSP-Hash fehlt in nginx-security-headers.conf: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`CSP-Hashes aktuell (${hashes.length} Inline-Skript${hashes.length === 1 ? '' : 'e'}).`);
