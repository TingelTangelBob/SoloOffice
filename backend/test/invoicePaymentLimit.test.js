import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSource } from '../routes/euerEntries.js';

const id = '11111111-1111-4111-8111-111111111111';
const pruefe = (amount, bezahlt) => validateSource(
  { entryType: 'income', sourceType: 'invoice_payment', sourceId: id, amount }, null,
  async sql => ({ rows: [sql.includes('FROM invoices') ? { total: '119.00', document_type: 'invoice', status: 'sent' } : { amount: bezahlt }] }),
);

test('Zahlung bis genau zum offenen Betrag ist erlaubt, auch bei krummen Summen', async () => {
  assert.equal(await pruefe(119, '0'), null);
  assert.equal(await pruefe(0.1, '118.90'), null);
  assert.equal(await pruefe(39.67, '79.33'), null);
});

test('Nach vollständiger Zahlung geht kein weiterer Cent durch', async () => {
  assert.match(await pruefe(0.01, '119.00'), /offenen Rechnungsbetrag von 0\.00/);
  assert.match(await pruefe(119.01, '0'), /überschreitet/);
});
