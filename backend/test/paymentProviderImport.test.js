import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectPaymentProvider, normalizePaymentProviderRows } from '../utils/paymentProviderImport.js';

const payment = (changes = {}) => ({
  id: 'py_test123', 'Created date (UTC)': '2026-11-22 08:46:43', Amount: '7,00',
  'Amount Refunded': '0,00', Currency: 'eur', Captured: 'true', 'Converted Amount': '7,00',
  'Converted Amount Refunded': '0,00', 'Converted Currency': 'eur', Fee: '0,71',
  'Refunded date (UTC)': '', Status: 'Paid', 'Taxes On Fee': '0,00', ...changes,
});

describe('payment provider import', () => {
  it('recognises the full Stripe export signature and normalises money without floating point arithmetic', () => {
    const row = payment();
    assert.equal(detectPaymentProvider(Object.keys(row)), 'stripe');
    assert.equal(detectPaymentProvider(['id', 'Amount', 'Fee']), null);
    const parsed = normalizePaymentProviderRows('stripe', [row]);
    assert.deepEqual(parsed.rows[0], {
      rowNumber: 2, externalId: 'py_test123', occurredAt: '2026-11-22T08:46:43Z',
      currency: 'EUR', amountCents: 700, feeCents: 71, invoiceId: '', customerEmail: '', errors: [],
    });
  });

  it('marks both copies of a duplicate ID', () => {
    const rows = normalizePaymentProviderRows('stripe', [payment(), payment()]).rows;
    assert.ok(rows.every(row => row.errors.some(error => error.includes('mehrfach'))));
  });

  it('rejects unsupported, ambiguous and unsafe movements', () => {
    const variants = [
      { Status: 'Pending' }, { Captured: 'false' }, { Currency: 'usd' },
      { 'Converted Amount': '6,99' }, { Amount: '1.234,56' }, { Fee: '0,001' },
      { 'Amount Refunded': '1,00' }, { 'Converted Amount Refunded': '1,00' },
      { 'Refunded date (UTC)': '2026-11-23 08:00:00' }, { 'Taxes On Fee': '0,01' },
      { 'Created date (UTC)': '2026-02-30 00:00:00' }, { id: 'unknown' },
    ];
    for (const variant of variants) {
      assert.ok(normalizePaymentProviderRows('stripe', [payment(variant)]).rows[0].errors.length, JSON.stringify(variant));
    }
    assert.ok(normalizePaymentProviderRows('unknown', [payment()]).errors.length);
  });
});

describe('payment provider row numbers', () => {
  it('übernimmt die Zeilennummer aus der Datei und fällt sonst auf die Position zurück', () => {
    const rows = normalizePaymentProviderRows('stripe', [
      payment({ id: 'py_a1', _rowNumber: '3' }),
      payment({ id: 'py_b2', _rowNumber: '5' }),
      payment({ id: 'py_c3' }),
      payment({ id: 'py_d4', _rowNumber: 'x' }),
    ]).rows;
    assert.deepEqual(rows.map(row => row.rowNumber), [3, 5, 4, 5]);
  });
});
