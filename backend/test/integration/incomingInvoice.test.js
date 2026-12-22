import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { pool } from '../../database.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import router from '../../routes/eInvoices.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Nur für Testdatenbanken.');
}

const workspaceId = randomUUID();
after(() => cleanupFinanceWorkspaces([workspaceId]));

async function request(method, path, body, params = {}) {
  const handler = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack.at(-1).handle;
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; },
  };
  const auth = { workspaceId, userId: randomUUID() };
  await runWithRequestContext(auth, () => handler({ auth, body, params }, response, error => { throw error; }));
  return response;
}

test('PDF-Eingang archiviert die Originalbytes mit Prüfsumme und liefert sie nur in der Detailansicht', async () => {
  await pool.query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [workspaceId, 'PDF-Test', 'pdf-' + workspaceId]);
  const pdf = new PDFDocument();
  pdf.text('Test');
  pdf.file(Buffer.from('<CrossIndustryInvoice><ExchangedDocument><ID>RE-452</ID></ExchangedDocument></CrossIndustryInvoice>'), { name: 'factur-x.xml' });
  pdf.end();
  const chunks = [];
  for await (const chunk of pdf) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const content = bytes.toString('base64');
  const result = await request('post', '/', { filename: 'original.pdf', contentType: 'application/pdf', content });
  assert.equal(result.statusCode, 201);
  assert.equal(result.payload.invoiceNumber, 'RE-452');
  assert.equal(result.payload.validationStatus, 'rejected');
  assert.equal(result.payload.content, undefined);
  const { payload } = await request('get', '/:id', {}, { id: result.payload.id });
  assert.equal(payload.contentType, 'application/pdf');
  assert.equal(payload.size, bytes.length);
  assert.equal(payload.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(payload.content, content);
});
