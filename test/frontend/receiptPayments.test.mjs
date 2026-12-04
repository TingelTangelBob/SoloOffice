import test from 'node:test';
import assert from 'node:assert/strict';
import { isReceiptPartiallyPaid, receiptGrossAmount, receiptPaymentSummary, receiptRemainingAmount } from '../../.test-dist/utils/receiptPayments.js';
import { buildReceiptPaymentPayload } from '../../.test-dist/utils/bankBooking.js';

const money = amount => `${amount.toFixed(2).replace('.', ',')} €`;
const receipt = (paidAmount, paymentCount, gross = 1284.79) => ({ id: 'r1', name: 'Bambulab.pdf', extractedData: { grossAmount: gross, taxRate: 19, vendorName: 'Bambulab GmbH' }, paidAmount, paymentCount });

test('Offener Rest eines Belegs aus Brutto und bezahlten Raten', () => {
  assert.equal(receiptGrossAmount(receipt(0, 0)), 1284.79);
  assert.equal(receiptRemainingAmount(receipt(0, 0)), 1284.79);
  assert.equal(receiptRemainingAmount(receipt(421.59, 1)), 863.2);
  assert.equal(receiptRemainingAmount(receipt(1284.79, 3)), 0);
  assert.equal(receiptRemainingAmount(receipt(2000, 3)), 0);
  assert.equal(receiptRemainingAmount({ extractedData: {} }), null);
  assert.equal(receiptGrossAmount({ extractedData: { grossAmount: undefined } }), null);
});

test('Angezahlt ist nur, wer gezahlt hat und noch einen Rest hat', () => {
  assert.equal(isReceiptPartiallyPaid(receipt(0, 0)), false);
  assert.equal(isReceiptPartiallyPaid(receipt(421.59, 1)), true);
  assert.equal(isReceiptPartiallyPaid(receipt(1284.79, 3)), false);
  assert.equal(isReceiptPartiallyPaid({ extractedData: {}, paidAmount: 5 }), false);
});

test('Kurztext „bezahlt X von Y, offen Z“', () => {
  assert.equal(receiptPaymentSummary(receipt(0, 0), money), null);
  assert.equal(receiptPaymentSummary(receipt(421.59, 1), money), 'Bezahlt 421,59 € von 1284,79 € · offen 863,20 €');
  assert.equal(receiptPaymentSummary(receipt(843.18, 2), money), 'Bezahlt 843,18 € von 1284,79 € in 2 Zahlungen · offen 441,61 €');
  assert.equal(receiptPaymentSummary(receipt(1284.79, 3), money), 'Vollständig bezahlt (1284,79 €)');
});

test('Eine Rate als Buchung: Betrag des Umsatzes, Teilzahlung vermerkt, Steuer anteilig bei Regelbesteuerung', () => {
  const transaction = { id: 't1', date: '2026-12-03', amount: -421.59, counterparty: 'Bambulab GmbH', purpose: 'Rate 1' };
  const full = { ...receipt(0, 0), extractedData: { ...receipt(0, 0).extractedData, netAmount: 1079.65, taxAmount: 205.14, documentNumber: 'BBLEU2620WZ12XS62', documentDate: '2026-12-02' } };
  const regular = buildReceiptPaymentPayload(full, transaction, { smallBusiness: false });
  assert.equal(regular.payload.amount, 421.59);
  assert.equal(regular.payload.taxRate, 19);
  assert.equal(regular.payload.vatTreatment, 'taxable');
  assert.equal(Math.round((regular.payload.netAmount + regular.payload.vatAmount) * 100), 42159);
  assert.equal(regular.payload.vatAmount, 67.31);
  assert.match(regular.payload.notes, /Teilzahlung/);
  // Kleinunternehmer: keine Umsatzsteuer, die Teilbuchung steht mit 0 % im EÜR
  const small = buildReceiptPaymentPayload(full, transaction, { smallBusiness: true });
  assert.equal(small.payload.taxRate, 0);
  assert.equal(small.payload.vatTreatment, null);
  // Vollständige Zahlung: kein Vermerk
  const whole = buildReceiptPaymentPayload(full, { ...transaction, amount: -1284.79 }, { smallBusiness: false });
  assert.doesNotMatch(whole.payload.notes, /Teilzahlung/);
  assert.equal(whole.payload.netAmount, 1079.65);
});
