import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectPaymentProvider, findProviderPayoutIncomeEntries, normalizePaymentProviderRows, paymentProviderImportWarnings } from '../utils/paymentProviderImport.js';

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

describe('payment provider import: Stripe-Auszahlungen aus dem Kontoauszug (SO-105)', () => {
  const income = (id, changes = {}) => ({
    id, entryType: 'income', entryDate: '2026-11-20', amount: 119, status: 'active', externalReference: null,
    description: 'Stripe Payments Europe Ltd', notes: 'Kontoauszug: Stripe Payments Europe Ltd – STRIPE PAYOUT po_1Abc', ...changes,
  });
  const dates = ['2026-11-01', '2026-11-22'];

  it('findet Einnahmen mit Stripe-Bezug, die nicht aus dem Import stammen, im Zeitraum ± 14 Tage', () => {
    const entries = [
      income('bank'),
      income('note-only', { description: 'Kontoumsatz', notes: 'Kontoauszug: Gutschrift – STRIPE po_1Xyz' }),
      income('invoice-payment', { description: 'Zahlung Rechnung RE-1', notes: 'Kontoauszug: Stripe Technology Europe – Auszahlung' }),
      income('edge-before', { entryDate: '2026-10-18' }),
      income('edge-after', { entryDate: '2026-12-06' }),
      income('too-early', { entryDate: '2026-10-17' }),
      income('too-late', { entryDate: '2026-12-07' }),
      income('imported', { description: 'Stripe-Zahlung', notes: 'Zahlungsdienstleister stripe', externalReference: 'psp:v1:stripe:py_1:income' }),
      income('voided', { status: 'voided' }),
      income('expense', { entryType: 'expense' }),
      income('other-customer', { description: 'Stripes Werbeagentur', notes: 'Kontoauszug: Stripes Werbeagentur – RE-7' }),
    ];
    assert.deepEqual(findProviderPayoutIncomeEntries('stripe', entries, dates).map(entry => entry.id),
      ['bank', 'note-only', 'invoice-payment', 'edge-before', 'edge-after']);
  });

  it('liefert ohne Datumsangaben oder unbekannten Anbieter keine Treffer', () => {
    assert.deepEqual(findProviderPayoutIncomeEntries('stripe', [income('bank')], [null]), []);
    assert.deepEqual(findProviderPayoutIncomeEntries('unknown', [income('bank')], dates), []);
  });

  it('formuliert einen Hinweis, der die Doppelzählung erklärt', () => {
    assert.deepEqual(paymentProviderImportWarnings('stripe', [], dates), []);
    const [single] = paymentProviderImportWarnings('stripe', [income('bank')], dates);
    assert.match(single, /^Eine Einnahme nennt Stripe, stammt aber nicht aus dem Stripe-Import: „Stripe Payments Europe Ltd“ am 20\.11\.2026/);
    assert.match(single, /doppelt/);
    assert.match(single, /stornieren/);
    const many = paymentProviderImportWarnings('stripe', ['a', 'b', 'c', 'd', 'e'].map(id => income(id)), dates);
    assert.equal(many.length, 1);
    assert.match(many[0], /^5 Einnahmen nennen Stripe, stammen aber/);
    assert.match(many[0], /und 2 weitere/);
  });
});
