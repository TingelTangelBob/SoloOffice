import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { addDays, bankDayAfter } from '../../backend/shared/courses/index.js';

class MemoryStorage {
  #values = new Map();
  getItem(key) { return this.#values.has(key) ? this.#values.get(key) : null; }
  setItem(key, value) { this.#values.set(String(key), String(value)); }
  removeItem(key) { this.#values.delete(key); }
}

async function setup(t) {
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  const base = path.resolve('.test-dist');
  await mkdir(base, { recursive: true });
  const temp = await mkdtemp(path.join(base, 'demo-courses-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const bundle = await rolldown({ input: path.resolve('src/services/demoApi.ts'), platform: 'browser', plugins: [{
    name: 'demo-env', transform: code => code.replaceAll('import.meta.env', "({ VITE_API_URL: '/api', VITE_DEMO_MODE: 'true', DEV: false, PROD: true })"),
  }] });
  const output = path.join(temp, 'demo.mjs');
  await bundle.write({ file: output, format: 'esm' });
  await bundle.close();
  const demo = await import(`${pathToFileURL(output).href}?courses=${Date.now()}`);
  return (url, method = 'GET', body) => demo.demoRequest(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

test('Demo: Ein älterer Stand ohne die Erweiterung lässt sie sich einschalten', async t => {
  const call = await setup(t);
  await call('/extensions');
  const key = 'solooffice-demo-data-v1';
  const state = JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key, JSON.stringify({ ...state, extensions: state.extensions.filter(item => item.id !== 'courses') }));
  assert.equal((await call('/extensions/courses', 'PUT', { enabled: true })).enabled, true);
  assert.ok((await call('/courses')).groups.length);
});

test('Demo: vom Beitragslauf bis zur Rücklastschrift', async t => {
  const call = await setup(t);
  await assert.rejects(call('/courses'), /nicht aktiviert/);
  await call('/extensions/courses', 'PUT', { enabled: true });
  const { today, groups, participants, enrollments } = await call('/courses');
  assert.ok(groups.length && participants.length && enrollments.length);

  const guitar = groups.find(group => group.capacity === 5);
  const waiting = enrollments.find(item => item.status === 'waitlist');
  const { id, createdAt: _createdAt, ...values } = waiting;
  await assert.rejects(call(`/courses/enrollments/${id}`, 'PUT', { ...values, status: 'active' }), /voll/);
  const sessions = await call(`/courses/sessions?from=${today}&to=${addDays(today, 13)}&groupId=${guitar.id}`);
  assert.equal(sessions.length, 2);

  const period = today.slice(0, 7);
  const { lines } = await call(`/courses/contributions?period=${period}`);
  const run = await call('/courses/contributions', 'POST', { period, issueDate: today, collectionDate: bankDayAfter(today, 5), lines: lines.map(({ enrollmentId }) => ({ enrollmentId })) });
  assert.equal(Math.round(run.invoices.reduce((sum, item) => sum + item.total, 0) * 100), lines.reduce((sum, line) => sum + line.amountCents, 0));
  assert.ok((await call(`/courses/contributions?period=${period}`)).lines.every(line => line.charge));
  await assert.rejects(call('/courses/contributions', 'POST', { period, issueDate: today, lines: lines.map(({ enrollmentId }) => ({ enrollmentId })) }), /bereits abgerechnet/);

  await call(`/invoices/${run.invoices.at(-1).id}`, 'DELETE');
  assert.ok((await call(`/courses/contributions?period=${period}`)).lines.some(line => !line.charge));
  for (const invoice of run.invoices.slice(0, -1)) await call(`/invoices/${invoice.id}`, 'PUT', { status: 'sent' });

  const before = await call('/direct-debits');
  assert.equal(before.creditor.problem, null);
  assert.ok(before.invoices.length);
  assert.ok(!JSON.stringify(before).includes('DE89370400440532013000'));
  const batch = await call('/direct-debits/batches', 'POST', { collectionDate: bankDayAfter(today, 2), invoiceIds: before.invoices.map(item => item.id) });
  assert.match((await call(`/direct-debits/batches/${batch.id}/file`)).xml, /pain\.008\.001\.08/);
  const [item] = (await call('/direct-debits')).batches[0].items;
  await call(`/direct-debits/items/${item.id}/return`, 'POST', { returnedOn: today, reason: 'Test', feeCents: 300 });
  const after = await call('/direct-debits');
  assert.equal(after.batches[0].items[0].status, 'returned');
  assert.ok(after.invoices.some(entry => entry.id === item.invoiceId));
});
