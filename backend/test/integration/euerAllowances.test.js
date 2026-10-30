import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, query } from '../../database.js';
import backupRouter from '../../routes/backup.js';
import euerAllowancesRouter from '../../routes/euerAllowances.js';
import euerEntriesRouter from '../../routes/euerEntries.js';
import incomeTaxItemsRouter from '../../routes/incomeTaxItems.js';
import { createBackupManifest } from '../../utils/backupIntegrity.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { readBackupSnapshot } from '../../services/backupExport.js';
import { bookDueSeriesMonths, createSeries } from '../../services/euerAllowances.js';
import { createExpense, listExpenses, listRuns } from '../../services/recurringExpenses.js';
import { clearWorkspaceBusinessData } from '../../services/workspaceData.js';
import { projectEuerYear } from '../../shared/forecast/euerProjection.js';
import { detectAllowanceIssues } from '../../shared/allowances.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Pauschalen-Integrationstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const suffix = randomUUID().slice(0, 8);
const TODAY = '2026-10-30';
const inWorkspace = (workspaceId, userId, callback) => runWithRequestContext({ workspaceId, userId }, callback);
const handler = (router, method, path) => router.stack
  .find(layer => layer.route?.path === path && layer.route.methods[method])?.route.stack.at(-1)?.handle;

function response() {
  return { statusCode: 200, headersSent: false, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; this.headersSent = true; return this; }, send() { this.headersSent = true; return this; } };
}

async function invoke(router, method, path, workspaceId, userId, { role = 'owner', params = {}, body = {}, query: queryParams = {} } = {}) {
  const result = response();
  let failure = null;
  await inWorkspace(workspaceId, userId, () => handler(router, method, path)(
    { auth: { workspaceId, role, workspace: { plan: 'free' } }, params, body, query: queryParams }, result, error => { failure = error; },
  ));
  if (failure) throw failure;
  return result;
}

async function inTransaction(workspaceId, userId, work) {
  return inWorkspace(workspaceId, userId, async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  });
}

before(async () => {
  await pool.query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3),($4,$5,$6)', [
    workspaceA, 'Pauschalen A', `allowance-a-${suffix}`, workspaceB, 'Pauschalen B', `allowance-b-${suffix}`,
  ]);
  await inWorkspace(workspaceA, userA, () => query(`INSERT INTO company (workspace_id,id,name,address,city,postal_code,country,phone,email,tax_id)
    VALUES ($1,nextval('company_id_seq'),$2,'Musterstraße 1','Berlin','10115','Deutschland','030 123','allowance-${suffix}@example.invalid','DE123')`, [workspaceA, `Pauschalen ${suffix}`]));
});

after(() => cleanupFinanceWorkspaces([workspaceA, workspaceB]));

test('neue Tabellen sind durch FORCE RLS getrennt', async () => {
  const metadata = await pool.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('euer_allowance_series','income_tax_items') ORDER BY relname");
  assert.deepEqual(metadata.rows.map(row => [row.relname, row.relrowsecurity, row.relforcerowsecurity]), [
    ['euer_allowance_series', true, true], ['income_tax_items', true, true],
  ]);
  const own = await inWorkspace(workspaceA, userA, () => query(`INSERT INTO euer_allowance_series (tax_year,allowance_kind,description,annual_amount,from_month,to_month)
    VALUES (2030,'work_room_flat','RLS-Test',1200,1,12) RETURNING id`));
  const foreign = await inWorkspace(workspaceB, userB, () => query('SELECT id FROM euer_allowance_series WHERE id=$1', [own.rows[0].id]));
  assert.equal(foreign.rowCount, 0);
  await assert.rejects(inWorkspace(workspaceB, userB, () => query(`INSERT INTO income_tax_items (workspace_id,tax_year,item_kind,description,amount)
    VALUES ($1,2026,'donations','fremd',1)`, [workspaceA])), error => error?.code === '42501');
  await inWorkspace(workspaceA, userA, () => query('DELETE FROM euer_allowance_series WHERE id=$1', [own.rows[0].id]));
});

test('Szenario (b) über die API: Arbeitszimmer 1.260 € ab Juli eines abgelaufenen Jahres ergibt 6 × 105 € = 630 €', async () => {
  const created = await invoke(euerAllowancesRouter, 'post', '/series', workspaceA, userA, { body: {
    year: 2025, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer-Jahrespauschale 2025', annualAmount: 1260, fromMonth: 7, toMonth: 12, source: 'eigene Flächenberechnung',
  } });
  assert.equal(created.statusCode, 201, created.payload?.error);
  assert.equal(created.payload.bookedIds.length, 6);
  const seriesId = created.payload.series.id;
  const entries = await inWorkspace(workspaceA, userA, () => query(`SELECT entry_date::text AS date, amount::numeric AS amount, category, vat_treatment, allowance_method, allowance_details
    FROM euer_entries WHERE allowance_series_id=$1 ORDER BY entry_date`, [seriesId]));
  assert.deepEqual(entries.rows.map(row => [row.date, Number(row.amount)]), [
    ['2025-07-31', 105], ['2025-08-31', 105], ['2025-09-30', 105], ['2025-10-31', 105], ['2025-11-30', 105], ['2025-12-31', 105],
  ]);
  assert.ok(entries.rows.every(row => row.category === 'allowance' && row.vat_treatment === 'no_vat' && row.allowance_method === 'time_proportional'));
  assert.equal(entries.rows[0].allowance_details.annualAmount, 1260);

  const again = await invoke(euerAllowancesRouter, 'post', '/series/:id/book', workspaceA, userA, { params: { id: seriesId } });
  assert.equal(again.statusCode, 200);
  assert.deepEqual(again.payload.bookedIds, [], 'Nachbuchen ist idempotent');

  const listed = await invoke(euerEntriesRouter, 'get', '/', workspaceA, userA, { query: { year: '2025' } });
  const listedSeries = listed.payload.filter(entry => entry.allowanceSeriesId === seriesId);
  assert.equal(listedSeries.length, 6);
  assert.equal(listedSeries[0].allowanceKind, 'work_room_flat');

  const cancelled = await invoke(euerAllowancesRouter, 'post', '/series/:id/cancel', workspaceA, userA, { params: { id: seriesId }, body: { reason: 'Test' } });
  assert.equal(cancelled.statusCode, 200);
  assert.equal(cancelled.payload.voidedIds.length, 6);
  assert.ok(cancelled.payload.series.cancelledAt);
  const history = await inWorkspace(workspaceA, userA, () => query("SELECT COUNT(*)::int AS count FROM euer_entry_history WHERE action='voided' AND euer_entry_id = ANY($1::uuid[])", [cancelled.payload.voidedIds]));
  assert.equal(history.rows[0].count, 6, 'Stornos bleiben im Änderungsverlauf');
  const blocked = await invoke(euerAllowancesRouter, 'post', '/series/:id/book', workspaceA, userA, { params: { id: seriesId } });
  assert.equal(blocked.statusCode, 409);
  const viewer = await invoke(euerAllowancesRouter, 'post', '/series', workspaceA, userA, { role: 'viewer', body: {} });
  assert.equal(viewer.statusCode, 403);
});

test('laufendes Jahr: nur abgelaufene Monate werden gebucht, der Rest bleibt Prognose', async () => {
  const { series, bookedIds } = await inTransaction(workspaceA, userA, client => createSeries(client, {
    year: 2026, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer-Jahrespauschale 2026', annualAmount: 1260, fromMonth: 7, toMonth: 12, source: 'eigene Aufstellung',
  }, TODAY));
  assert.equal(bookedIds.length, 3, 'Juli bis September zum 30.10.2026');
  const entries = await inWorkspace(workspaceA, userA, async () => (await invoke(euerEntriesRouter, 'get', '/', workspaceA, userA, { query: { year: '2026' } })).payload);
  const projection = projectEuerYear({ year: 2026, today: TODAY, entries, allowanceSeries: [series] });
  assert.equal(projection.totals.actual.expense, 315);
  assert.equal(projection.totals.auto.expense, 315);
  assert.equal(projection.totals.total.expense, 630);
  const november = await inTransaction(workspaceA, userA, client => bookDueSeriesMonths(client, series.id, '2026-11-30'));
  assert.equal(november.bookedIds.length, 2, 'Oktober und November nach Monatsende');
  await assert.rejects(inWorkspace(workspaceA, userA, () => query(`INSERT INTO euer_entries (entry_type,entry_date,description,category,amount,allowance_kind,allowance_method,allowance_series_id)
    VALUES ('expense','2026-07-31','doppelt','allowance',105,'work_room_flat','time_proportional',$1)`, [series.id])), error => error?.code === '23505');
});

test('EÜR-Buchung mit Rechenweg, Schutz vor Rechenweg an Nicht-Pauschalen und Umkategorisierung', async () => {
  const body = { entryType: 'expense', entryDate: '2026-09-30', description: 'Homeoffice-Tagespauschale September 2026', category: 'allowance', amount: 72, taxRate: 0,
    vatTreatment: 'no_vat', netAmount: 72, vatAmount: 0, inputTaxDeductible: false, sourceType: 'manual', notes: 'Test',
    allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month: 9, units: 12, lines: [{ key: 'days', label: 'Tage', quantity: 12, rate: 6 }] } };
  const created = await invoke(euerEntriesRouter, 'post', '/', workspaceA, userA, { body });
  assert.equal(created.statusCode, 201, created.payload?.error);
  assert.equal(created.payload.allowanceKind, 'home_office_day');
  assert.equal(created.payload.allowanceDetails.units, 12);
  const wrong = await invoke(euerEntriesRouter, 'post', '/', workspaceA, userA, { body: { ...body, allowanceMethod: 'time_proportional' } });
  assert.equal(wrong.statusCode, 400);
  await assert.rejects(inWorkspace(workspaceA, userA, () => query(`INSERT INTO euer_entries (entry_type,entry_date,description,category,amount,allowance_kind,allowance_method)
    VALUES ('expense','2026-09-30','falsch','office',1,'home_office_day','per_unit')`)), error => error?.code === '23514');
  const moved = await invoke(euerEntriesRouter, 'put', '/:id', workspaceA, userA, { params: { id: created.payload.id }, body: { category: 'office', vatTreatment: 'no_vat' } });
  assert.equal(moved.statusCode, 200, moved.payload?.error);
  assert.equal(moved.payload.allowanceKind, null, 'umkategorisierte Buchung verliert den Rechenweg');
  const legacy = await invoke(euerEntriesRouter, 'post', '/', workspaceA, userA, { body: { ...body, description: 'Alte Pauschale', allowanceKind: undefined, allowanceMethod: undefined, allowanceDetails: undefined } });
  assert.equal(legacy.statusCode, 201, 'Pauschalen ohne Rechenweg bleiben möglich');
  assert.equal(legacy.payload.allowanceKind, null);
});

test('Posten nur für die Einkommensteuer: nur mit Einstellungsrecht und nie in der EÜR', async () => {
  const guard = incomeTaxItemsRouter.stack.find(layer => !layer.route)?.handle;
  const denied = response();
  await inWorkspace(workspaceA, userA, () => guard({ auth: { workspaceId: workspaceA, role: 'member' } }, denied, () => { denied.calledNext = true; }));
  assert.equal(denied.statusCode, 403);
  assert.notEqual(denied.calledNext, true);
  const created = await invoke(incomeTaxItemsRouter, 'post', '/', workspaceA, userA, { body: { year: 2026, kind: 'donations', description: 'Spende Tierheim', amount: 50, paidOn: '2026-05-10' } });
  assert.equal(created.statusCode, 201, created.payload?.error);
  const listed = await invoke(incomeTaxItemsRouter, 'get', '/', workspaceA, userA, { query: { year: '2026' } });
  assert.deepEqual(listed.payload.map(item => [item.kind, item.amount]), [['donations', 50]]);
  const euer = await inWorkspace(workspaceA, userA, () => query("SELECT COUNT(*)::int AS count FROM euer_entries WHERE description='Spende Tierheim'"));
  assert.equal(euer.rows[0].count, 0);
  const foreign = await invoke(incomeTaxItemsRouter, 'get', '/', workspaceB, userB, { query: { year: '2026' } });
  assert.deepEqual(foreign.payload, []);
});

test('Szenario (e) mit echten Fixkosten: Vertragsende und Pause in der Prognose', async () => {
  const fixtures = await inWorkspace(workspaceA, userA, async () => {
    const coworking = await createExpense(query, { name: `Coworking ${suffix}`, category: 'rent', amount: 250, startDate: '2026-01-05', nextDueDate: '2026-11-05', endDate: '2026-12-01', intervalUnit: 'month' }, TODAY);
    const cloud = await createExpense(query, { name: `Cloud ${suffix}`, category: 'software', amount: 50, startDate: '2026-01-20', nextDueDate: '2026-11-20', intervalUnit: 'month', pauses: [{ from: '2026-11-01', until: '2026-11-30' }] }, TODAY);
    assert.ok(coworking.expense?.id, coworking.error);
    assert.ok(cloud.expense?.id, cloud.error);
    return { expenses: await listExpenses(query), runs: await listRuns(query, { year: 2026 }) };
  });
  const ours = fixtures.expenses.filter(expense => expense.name.endsWith(suffix));
  const projection = projectEuerYear({ year: 2026, today: TODAY, recurringExpenses: ours, runs: fixtures.runs });
  assert.deepEqual(projection.autoItems.map(item => [item.date, item.amount]), [['2026-11-05', 250], ['2026-12-20', 50]]);
});

test('Backup/Restore erhält Reihen, Rechenwege und ESt-Posten; Reset entfernt sie', async () => {
  const backup = await inWorkspace(workspaceA, userA, async () => {
    const client = await pool.connect();
    try {
      const { data } = await readBackupSnapshot(client, ['company', 'euer_allowance_series', 'income_tax_items', 'euer_entries', 'euer_entry_history']);
      return { version: '3.0', workspaceId: workspaceA, data, manifest: createBackupManifest(data) };
    } finally { client.release(); }
  });
  assert.ok(backup.data.euer_allowance_series.length >= 2);
  assert.ok(backup.data.income_tax_items.length >= 1);
  const restoreResponse = response();
  await inWorkspace(workspaceA, userA, () => handler(backupRouter, 'post', '/restore')({ auth: { workspaceId: workspaceA }, body: { backupData: backup }, requestId: 'allowance-test' }, restoreResponse));
  assert.equal(restoreResponse.statusCode, 200, restoreResponse.payload?.message);
  const restored = await inWorkspace(workspaceA, userA, async () => ({
    series: await query('SELECT id, details FROM euer_allowance_series ORDER BY tax_year'),
    details: await query("SELECT allowance_details FROM euer_entries WHERE allowance_method='time_proportional' AND status='active' LIMIT 1"),
    items: await query('SELECT kind_count FROM (SELECT COUNT(*)::int AS kind_count FROM income_tax_items) counted'),
  }));
  assert.equal(restored.series.rowCount, backup.data.euer_allowance_series.length);
  assert.equal(typeof restored.details.rows[0].allowance_details, 'object');
  assert.equal(restored.details.rows[0].allowance_details.version, 1);
  assert.equal(restored.items.rows[0].kind_count, backup.data.income_tax_items.length);

  await inWorkspace(workspaceA, userA, async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.allow_history_purge','true',true), set_config('app.audit_disabled','true',true)");
      const plan = await clearWorkspaceBusinessData(client, workspaceA, { companyProfile: false, takeover: true });
      assert.ok(plan.tables.includes('euer_allowance_series') && plan.tables.includes('income_tax_items'));
      assert.equal((await client.query('SELECT id FROM euer_allowance_series WHERE workspace_id=$1', [workspaceA])).rowCount, 0);
      assert.equal((await client.query('SELECT id FROM income_tax_items WHERE workspace_id=$1', [workspaceA])).rowCount, 0);
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  });
});

test('Prüfhinweise mit Datenbankdaten: Arbeitszimmer-Reihe und Homeoffice-Jahresposten', async () => {
  const entries = (await invoke(euerEntriesRouter, 'get', '/', workspaceA, userA, { query: { year: '2026' } })).payload;
  const series = (await invoke(euerAllowancesRouter, 'get', '/series', workspaceA, userA, { query: { year: '2026' } })).payload;
  await invoke(euerEntriesRouter, 'post', '/', workspaceA, userA, { body: { entryType: 'expense', entryDate: '2026-12-31', description: 'Homeoffice-Pauschale 2026', category: 'allowance', amount: 105, taxRate: 0,
    vatTreatment: 'no_vat', netAmount: 105, vatAmount: 0, inputTaxDeductible: false, notes: 'Steuerjahr 2026; Jahresansatz zum 31.12.' } });
  const withYearly = (await invoke(euerEntriesRouter, 'get', '/', workspaceA, userA, { query: { year: '2026' } })).payload;
  assert.equal(detectAllowanceIssues({ year: 2026, entries, series }).filter(issue => issue.type === 'exclusion').length, 0);
  const issues = detectAllowanceIssues({ year: 2026, entries: withYearly, series });
  assert.ok(issues.some(issue => issue.type === 'exclusion' && issue.message.includes('Juli bis Dezember')));
});
