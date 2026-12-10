import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query } from '../../database.js';
import reportingRouter from '../../routes/reporting.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Auswertungs-Integrationstests dürfen nur gegen eine Test-/Integrationsdatenbank laufen.');
}

const workspaceId = randomUUID();
const suffix = randomUUID().slice(0, 8);
const own = callback => runWithRequestContext({ workspaceId }, callback);

async function report(routePath, queryParams) {
  const handle = reportingRouter.stack.find(layer => layer.route?.path === routePath && layer.route.methods.get)?.route.stack.at(-1).handle;
  assert.ok(handle, `GET ${routePath} fehlt`);
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  await own(() => handle({ auth: { workspaceId, role: 'owner' }, query: queryParams, params: {} }, response));
  assert.equal(response.statusCode, 200, JSON.stringify(response.payload));
  return response.payload;
}

before(async () => {
  await query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [workspaceId, 'Auswertung überfällig', `reporting-overdue-${suffix}`]);
  await own(async () => {
    const customerId = (await query(`INSERT INTO customers (name,customer_number,address,city,postal_code,country)
      VALUES ('Mahnkunde',$1,'Weg 1','Bonn','53111','Deutschland') RETURNING id`, [`MAHN-${suffix}`])).rows[0].id;
    for (const [status, total] of [['sent', 1], ['overdue', 10], ['reminded_1x', 100], ['reminded_2x', 1000], ['reminded_3x', 10000]]) {
      const { rows } = await query(`INSERT INTO invoices (invoice_number,customer_id,customer_name,issue_date,due_date,subtotal,tax_amount,total,status,document_type)
        VALUES ($1,$2,'Mahnkunde','2026-03-01','2026-03-15',$3,0,$3,'draft','invoice') RETURNING id`, [`${status}-${suffix}`, customerId, total]);
      await query('UPDATE invoices SET status=$2 WHERE id=$1', [rows[0].id, status]);
    }
  });
});

after(() => cleanupFinanceWorkspaces([workspaceId]));

test('gemahnte Rechnungen zählen in Journal, Monat und Jahr als überfällig', async () => {
  const journal = await report('/invoice-journal', { startDate: '2026-01-01', endDate: '2026-12-31' });
  const overdue = Object.fromEntries(journal.invoices.map(invoice => [invoice.status, Number(invoice.overdueAmount)]));
  assert.deepEqual(overdue, { sent: 0, overdue: 10, reminded_1x: 100, reminded_2x: 1000, reminded_3x: 10000 });
  const statistics = await report('/statistics', { year: '2026' });
  assert.equal(statistics.yearOverview.overdueAmount, 11110);
  assert.equal(statistics.monthlyRevenue.find(item => item.month === 3).overdueSum, 11110);
});
