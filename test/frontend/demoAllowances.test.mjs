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

async function loadDemoApi() {
  const base = path.resolve('.test-dist');
  await mkdir(base, { recursive: true });
  const temp = await mkdtemp(path.join(base, 'demo-allowances-'));
  const bundle = await rolldown({ input: path.resolve('src/services/demoApi.ts'), platform: 'browser', plugins: [{
    name: 'demo-env', transform(code) {
      return code.replaceAll('import.meta.env', "({ VITE_API_URL: '/api', VITE_DEMO_MODE: 'true', DEV: false, PROD: true })");
    },
  }] });
  const output = path.join(temp, 'demo-allowances.mjs');
  await bundle.write({ file: output, format: 'esm' });
  await bundle.close();
  return { module: await import(`${pathToFileURL(output).href}?allowance-test=${Date.now()}`), temp };
}

async function setup(t) {
  globalThis.localStorage = new MemoryStorage();
  globalThis.sessionStorage = new MemoryStorage();
  const { module: demo, temp } = await loadDemoApi();
  t.after(async () => { await rm(temp, { recursive: true, force: true }); });
  const call = (url, method = 'GET', body) => demo.demoRequest(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  call.reset = options => demo.resetDemoWorkspaceData(options);
  return call;
}

const homeOffice = {
  entryType: 'expense', entryDate: '2025-09-30', description: 'Homeoffice-Tagespauschale September 2025', category: 'allowance', amount: 72, taxRate: 0,
  vatTreatment: 'no_vat', netAmount: 72, vatAmount: 0, inputTaxDeductible: false, sourceType: 'manual', notes: 'Test',
  allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month: 9, units: 12 },
};

test('Demo spiegelt zeitanteilige Pauschalen: Buchung, idempotentes Nachbuchen und Storno', async t => {
  const call = await setup(t);
  const created = await call('/euer-allowances/series', 'POST', { year: 2025, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer-Jahrespauschale 2025', annualAmount: 1260, fromMonth: 7, toMonth: 12, source: 'Aufstellung' });
  assert.equal(created.bookedIds.length, 6);
  const entries = (await call('/euer-entries?includeVoided=true')).filter(entry => entry.allowanceSeriesId === created.series.id);
  assert.deepEqual(entries.map(entry => [entry.entryDate, entry.amount]).sort(), [
    ['2025-07-31', 105], ['2025-08-31', 105], ['2025-09-30', 105], ['2025-10-31', 105], ['2025-11-30', 105], ['2025-12-31', 105],
  ]);
  assert.deepEqual((await call(`/euer-allowances/series/${created.series.id}/book`, 'POST', {})).bookedIds, []);
  const future = await call('/euer-allowances/series', 'POST', { year: 2100, allowanceKind: 'custom', description: 'Zukunft', annualAmount: 120, fromMonth: 1, toMonth: 12, source: 'x' });
  assert.deepEqual(future.bookedIds, [], 'künftige Monate bleiben Prognose');
  assert.deepEqual((await call('/euer-allowances/series?year=2025')).map(item => item.id), [created.series.id]);
  const cancelled = await call(`/euer-allowances/series/${created.series.id}/cancel`, 'POST', {});
  assert.equal(cancelled.voidedIds.length, 6);
  await assert.rejects(call(`/euer-allowances/series/${created.series.id}/book`, 'POST', {}), error => error.status === 409);
  await assert.rejects(call('/euer-allowances/series', 'POST', { year: 2025, allowanceKind: 'home_office_day', description: 'x', annualAmount: 1, fromMonth: 1, toMonth: 1, source: 'x' }), /nicht zeitanteilig/);
});

test('Demo prüft Rechenweg-Felder wie das Backend und schützt Monatsanteile', async t => {
  const call = await setup(t);
  const entry = await call('/euer-entries', 'POST', homeOffice);
  assert.equal(entry.allowanceKind, 'home_office_day');
  await assert.rejects(call('/euer-entries', 'POST', { ...homeOffice, category: 'office' }), /nur bei Pauschalen/);
  await assert.rejects(call('/euer-entries', 'POST', { ...homeOffice, allowanceMethod: 'time_proportional' }), /passt nicht/);
  await assert.rejects(call('/euer-entries', 'POST', { ...homeOffice, allowanceSeriesId: 'x' }), /Pauschale selbst/);
  const moved = await call(`/euer-entries/${entry.id}`, 'PUT', { category: 'office' });
  assert.equal(moved.allowanceKind, null);
  const series = await call('/euer-allowances/series', 'POST', { year: 2025, allowanceKind: 'work_room_flat', description: 'AZ', annualAmount: 1200, fromMonth: 1, toMonth: 1, source: 'x' });
  const month = (await call('/euer-entries')).find(item => item.allowanceSeriesId === series.series.id);
  await assert.rejects(call(`/euer-entries/${month.id}`, 'PUT', { category: 'office' }), /bleiben erhalten/);
  const edited = await call(`/euer-entries/${month.id}`, 'PUT', { notes: 'geprüft' });
  assert.equal(edited.allowanceSeriesId, series.series.id);
});

test('Demo: Posten nur für die Einkommensteuer bleiben außerhalb der EÜR und werden beim Reset geleert', async t => {
  const call = await setup(t);
  const item = await call('/income-tax-items', 'POST', { year: 2026, kind: 'donations', description: 'Spende', amount: 50, paidOn: '2026-05-10', notes: '' });
  assert.equal(item.kind, 'donations');
  assert.deepEqual((await call('/income-tax-items?year=2026')).map(value => value.description), ['Spende']);
  assert.equal((await call('/euer-entries')).some(entry => entry.description === 'Spende'), false);
  await assert.rejects(call('/income-tax-items', 'POST', { year: 2026, kind: 'home_office_day', description: 'x', amount: 1 }), /Ungültige Art/);
  await call(`/income-tax-items/${item.id}`, 'DELETE');
  assert.deepEqual(await call('/income-tax-items?year=2026'), []);
  await call('/income-tax-items', 'POST', { year: 2026, kind: 'childcare', description: 'Kita', amount: 120 });
  await call('/euer-allowances/series', 'POST', { year: 2026, allowanceKind: 'work_room_flat', description: 'AZ', annualAmount: 1200, fromMonth: 1, toMonth: 12, source: 'x' });
  call.reset({ companyProfile: false, takeover: true });
  assert.deepEqual(await call('/income-tax-items?year=2026'), []);
  assert.deepEqual(await call('/euer-allowances/series?year=2026'), []);
});
