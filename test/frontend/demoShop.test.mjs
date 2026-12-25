import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

class MemoryStorage {
  #values = new Map();
  getItem(key) { return this.#values.has(key) ? this.#values.get(key) : null; }
  setItem(key, value) { this.#values.set(String(key), String(value)); }
  removeItem(key) { this.#values.delete(key); }
}

test('Demo: Bestellungen werden zu Rechnungen, Erstattungen zu Gutschriften', async t => {
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  const base = path.resolve('.test-dist');
  await mkdir(base, { recursive: true });
  const temp = await mkdtemp(path.join(base, 'demo-shop-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const bundle = await rolldown({ input: path.resolve('src/services/demoApi.ts'), platform: 'browser', plugins: [{
    name: 'demo-env', transform: code => code.replaceAll('import.meta.env', "({ VITE_API_URL: '/api', VITE_DEMO_MODE: 'true', DEV: false, PROD: true })"),
  }] });
  await bundle.write({ file: path.join(temp, 'demo.mjs'), format: 'esm' });
  await bundle.close();
  const demo = await import(pathToFileURL(path.join(temp, 'demo.mjs')).href);
  const call = (url, method = 'GET', body) => demo.demoRequest(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  await assert.rejects(call('/shop/orders'), /nicht aktiviert/);
  await call('/extensions/shop', 'PUT', { enabled: true });
  const { orders, counts } = await call('/shop/orders?view=all');
  assert.deepEqual(counts, { attention: 1, waiting: 2, done: 2, all: 5 });
  const invoices = await call('/invoices');
  for (const order of orders.filter(item => item.invoiceId)) assert.equal(Math.round(invoices.find(item => item.id === order.invoiceId).total * 100), order.totalCents);
  const returned = orders.find(item => item.refunds.length);
  assert.equal(returned.refunds[0].state, 'credited');

  const abroad = orders.find(item => item.problem);
  assert.equal(abroad.problem.code, 'foreign_country');
  assert.equal((await call(`/shop/orders/${abroad.id}/invoice`, 'POST', { confirmed: true })).state, 'invoiced');
  const rest = await call(`/shop/orders/${returned.id}/credit`, 'POST', {});
  assert.equal(rest.refunds.reduce((sum, item) => sum + item.totalCents, 0), returned.totalCents);
  await assert.rejects(call(`/shop/orders/${returned.id}/credit`, 'POST', {}), /vollständig/);
  assert.ok((await call('/customers')).some(item => item.origin === 'shop'));

  await assert.rejects(call('/number-series', 'POST', { name: 'X', invoicePattern: 'RE-{YYYY}-{NNNN}', creditNotePattern: 'X-{NNN}' }), /schon/);
  const series = await call('/number-series', 'POST', { name: 'Shop', invoicePattern: 'SHOP-{YYYY}-{NNN}', creditNotePattern: 'SG-{YYYY}-{NNN}', startNumber: 5 });
  const connection = (await call('/shop/connections'))[0];
  await call(`/shop/connections/${connection.id}`, 'PUT', { ...connection, numberSeriesId: series.id });
  const waiting = orders.find(item => item.state === 'open' && !item.problem);
  assert.match((await call(`/shop/orders/${waiting.id}/invoice`, 'POST', {})).invoiceNumber, /^SHOP-\d{4}-005$/);
  await assert.rejects(call(`/number-series/${series.id}`, 'DELETE'), /bleibt/);
  const created = await call('/shop/connections', 'POST', { name: 'Medusa', kind: 'api', system: 'medusa' });
  assert.ok(created.key);
});
