import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { receiptGrossAmount, receiptPaidAmount, receiptPaymentCapError, syncReceiptLink } from '../utils/receiptPayments.js';

describe('Teilzahlungen zu Belegen', () => {
  it('liest den Bruttobetrag nur aus gültigen Belegdaten', () => {
    assert.equal(receiptGrossAmount({ grossAmount: 1284.79 }), 1284.79);
    assert.equal(receiptGrossAmount({ grossAmount: '12.5' }), 12.5);
    assert.equal(receiptGrossAmount({}), null);
    assert.equal(receiptGrossAmount({ grossAmount: '' }), null);
    assert.equal(receiptGrossAmount({ grossAmount: -3 }), null);
    assert.equal(receiptGrossAmount(null), null);
  });

  it('begrenzt die Summe der Raten auf den Belegbetrag, aber nur wenn schon gezahlt wurde', () => {
    // Beispiel Bambulab: 1.284,79 € in drei Raten
    assert.equal(receiptPaymentCapError({ gross: 1284.79, paid: 0, amount: 421.59 }), null);
    assert.equal(receiptPaymentCapError({ gross: 1284.79, paid: 421.59, amount: 421.59 }), null);
    assert.equal(receiptPaymentCapError({ gross: 1284.79, paid: 843.18, amount: 441.61 }), null);
    assert.match(receiptPaymentCapError({ gross: 1284.79, paid: 843.18, amount: 441.63 }), /offenen Belegbetrag von 441,61 €/);
    // Eine einzelne Buchung behält ihr bisheriges Verhalten (keine Prüfung gegen den Belegbetrag).
    assert.equal(receiptPaymentCapError({ gross: 100, paid: 0, amount: 500 }), null);
    // Ohne Bruttobetrag im Beleg gibt es nichts zu vergleichen.
    assert.equal(receiptPaymentCapError({ gross: null, paid: 50, amount: 500 }), null);
  });

  it('summiert aktive Zahlungen über die Datenbank und rundet auf Cent', async () => {
    const calls = [];
    const executor = async (sql, params) => { calls.push({ sql, params }); return { rows: [{ amount: '421.5900000001' }] }; };
    assert.equal(await receiptPaidAmount(executor, 'r1', 'e1'), 421.59);
    assert.deepEqual(calls[0].params, ['r1', 'e1']);
    assert.match(calls[0].sql, /status = 'active'/);
  });

  it('gleicht den Beleg-Verweis ab und tut ohne Beleg nichts', async () => {
    const calls = [];
    const executor = async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; };
    await syncReceiptLink(executor, null);
    assert.equal(calls.length, 0);
    await syncReceiptLink(executor, 'r1');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ['r1']);
    assert.match(calls[0].sql, /source_type = 'receipt'/);
  });
});
