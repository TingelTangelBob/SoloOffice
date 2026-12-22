import test from 'node:test';
import assert from 'node:assert/strict';
import { isPaymentProviderTransfer, parseBankAmount, parseBankDate, parseBankStatement, suggestBankMatches } from '../../.test-dist/utils/bankStatement.js';
import { buildManualBankPayload, buildReceiptPaymentPayload } from '../../.test-dist/utils/bankBooking.js';

test('Beträge in deutschem und englischem Format', () => {
  assert.equal(parseBankAmount('-1.234,56'), -1234.56);
  assert.equal(parseBankAmount('1,234.56'), 1234.56);
  assert.equal(parseBankAmount('12,00 €'), 12);
  assert.equal(parseBankAmount('12,00-'), -12);
  assert.equal(parseBankAmount('1.234'), 1234);
  assert.equal(parseBankAmount('abc'), null);
  assert.equal(parseBankAmount(-5.5), -5.5);
});

test('Datumsformate', () => {
  assert.equal(parseBankDate('04.11.2026'), '2026-11-04');
  assert.equal(parseBankDate('4.1.26'), '2026-01-04');
  assert.equal(parseBankDate('2026-11-04 00:00:00'), '2026-11-04');
  assert.equal(parseBankDate('31.02.2026'), null);
  assert.equal(parseBankDate('kein Datum'), null);
});

test('Kontoauszug mit Betrag-Spalte wird gelesen, doppelte Zeilen bleiben getrennt', () => {
  const result = parseBankStatement({
    headers: ['Buchungstag', 'Valuta', 'Name Zahlungsbeteiligter', 'Verwendungszweck', 'Betrag'],
    rows: [
      { Buchungstag: '05.11.2026', Valuta: '05.11.2026', 'Name Zahlungsbeteiligter': 'Hetzner Online GmbH', Verwendungszweck: 'Rechnung 087001346038', Betrag: '-36,25' },
      { Buchungstag: '05.11.2026', Valuta: '05.11.2026', 'Name Zahlungsbeteiligter': 'Hetzner Online GmbH', Verwendungszweck: 'Rechnung 087001346038', Betrag: '-36,25' },
      { Buchungstag: '', Valuta: '', 'Name Zahlungsbeteiligter': 'x', Verwendungszweck: 'y', Betrag: '1' },
    ],
  });
  assert.equal(result.transactions.length, 2);
  assert.notEqual(result.transactions[0].id, result.transactions[1].id);
  assert.equal(result.transactions[0].amount, -36.25);
  assert.equal(result.columns.date, 'Buchungstag');
  assert.equal(result.warnings.length, 1);
});

test('Kontoauszug mit Soll/Haben', () => {
  const result = parseBankStatement({
    headers: ['Datum', 'Beschreibung', 'Soll', 'Haben'],
    rows: [{ Datum: '2026-03-01', Beschreibung: 'Miete', Soll: '500,00', Haben: '' }, { Datum: '2026-03-02', Beschreibung: 'Kunde', Soll: '', Haben: '119,00' }],
  });
  assert.deepEqual(result.transactions.map(item => item.amount), [-500, 119]);
});

test('Tabelle mit Art-Spalte (z. B. Barzahlungen) bekommt Vorzeichen aus Einnahme/Ausgabe', () => {
  const result = parseBankStatement({
    headers: ['Datum', 'Art', 'Beschreibung', 'Betrag'],
    rows: [
      { Datum: '03.03.2026', Art: 'Ausgabe', Beschreibung: 'Porto bar', Betrag: '4,80' },
      { Datum: '04.03.2026', Art: 'Einnahme', Beschreibung: 'Barverkauf', Betrag: '25,00' },
      { Datum: '05.03.2026', Art: 'Ausgabe', Beschreibung: 'Parken', Betrag: '-3,00' },
    ],
  });
  assert.deepEqual(result.transactions.map(item => item.amount), [-4.8, 25, -3]);
  assert.equal(result.transactions[0].purpose, 'Porto bar');
});

test('fehlende Spalten ergeben eine verständliche Meldung', () => {
  assert.throws(() => parseBankStatement({ headers: ['A', 'B'], rows: [] }), /Datumsspalte/);
  assert.throws(() => parseBankStatement({ headers: ['Datum', 'B'], rows: [] }), /Betragsspalte/);
});

const tx = (id, date, amount, counterparty, purpose) => ({ id, date, amount, counterparty, purpose });

test('Eingänge werden Rechnungen über Nummer, Betrag und Kunde zugeordnet', () => {
  const suggestions = suggestBankMatches(
    [tx('a', '2026-11-10', 119, 'Musterkunde GmbH', 'Zahlung RE-2026-014'), tx('b', '2026-11-11', 50, 'Unbekannt', 'Spende')],
    { invoices: [{ id: 'i1', invoiceNumber: 'RE-2026-014', customerName: 'Musterkunde GmbH', remaining: 119 }, { id: 'i2', invoiceNumber: 'RE-2026-015', customerName: 'Andere', remaining: 200 }], receipts: [], entries: [] },
  );
  const first = suggestions.get('a');
  assert.equal(first.kind, 'invoice');
  assert.equal(first.invoiceId, 'i1');
  assert.equal(first.confidence, 'high');
  assert.equal(suggestions.has('b'), false);
});

test('Abgänge werden Belegen über Betrag, Aussteller und Datum zugeordnet, jeder Beleg nur einmal', () => {
  const suggestions = suggestBankMatches(
    [tx('a', '2026-11-05', -36.25, 'Hetzner Online GmbH', 'Rechnung'), tx('b', '2026-11-06', -36.25, 'Unbekannt', 'Lastschrift')],
    { invoices: [], receipts: [{ id: 'r1', name: 'h.pdf', vendor: 'Hetzner Online GmbH', gross: 36.25, documentDate: '2026-11-04' }], entries: [] },
  );
  assert.equal(suggestions.get('a').receiptId, 'r1');
  assert.equal(suggestions.get('a').confidence, 'high');
  assert.equal(suggestions.has('b'), false);
});

test('gleicher Tag und Betrag belegen keine bereits gebuchte Transaktion', () => {
  const suggestions = suggestBankMatches(
    [tx('a', '2026-11-05', -36.25, 'Hetzner', 'x')],
    { invoices: [], receipts: [], entries: [{ entryType: 'expense', entryDate: '2026-11-05', amount: 36.25 }] },
  );
  assert.equal(suggestions.has('a'), false);
  const exact = suggestBankMatches([tx('a', '2026-11-05', -36.25, 'Hetzner', 'x')], { invoices: [], receipts: [], entries: [{ entryType: 'expense', entryDate: '2026-11-05', amount: 36.25, bankTransactionId: 'a' }] });
  assert.equal(exact.get('a').kind, 'booked');
});

test('Mehrdeutige Belege werden nicht als sicher für Sammelbuchungen markiert', () => {
  const suggestions = suggestBankMatches([tx('a', '2026-11-05', -36.25, 'Hetzner Online GmbH', 'Lastschrift')], { invoices: [], entries: [], receipts: [
    { id: 'r1', name: '1.pdf', vendor: 'Hetzner Online GmbH', gross: 36.25, documentDate: '2026-11-04' },
    { id: 'r2', name: '2.pdf', vendor: 'Hetzner Online GmbH', gross: 36.25, documentDate: '2026-10-04' },
  ] });
  assert.equal(suggestions.get('a').confidence, 'medium');
  assert.match(suggestions.get('a').reason, /Mehrere/);
});

test('Eindeutige eigene Kontospalten trennen sonst identische Umsätze', () => {
  const row = { Datum: '05.11.2026', Betrag: '-36,25', 'Eigene IBAN': 'DE001', Name: 'Hetzner' };
  const headers = ['Datum', 'Betrag', 'Eigene IBAN', 'Name'];
  const first = parseBankStatement({ headers, rows: [row] }).transactions[0];
  const second = parseBankStatement({ headers, rows: [{ ...row, 'Eigene IBAN': 'DE002' }] }).transactions[0];
  assert.notEqual(first.id, second.id);
});

test('Teilzahlung mit Rechnungsnummer wird vorgeschlagen', () => {
  const suggestions = suggestBankMatches(
    [tx('a', '2026-11-10', 100, 'Kunde', 'RE-2026-014')],
    { invoices: [{ id: 'i1', invoiceNumber: 'RE-2026-014', customerName: 'Kunde AG', remaining: 119 }], receipts: [], entries: [] },
  );
  assert.equal(suggestions.get('a').kind, 'invoice');
  assert.match(suggestions.get('a').reason, /Teilzahlung/);
});

test('Buchung aus Beleg übernimmt stimmige Beleg-Steuer, sonst Berechnung aus Brutto und Satz', () => {
  const receipt = { id: 'r1', name: 'h.pdf', extractedData: { vendorName: 'Hetzner', netAmount: 30.45, taxAmount: 5.8, grossAmount: 36.25, taxRate: 19, suggestedCategory: 'software', documentDate: '2026-11-04' } };
  const done = buildReceiptPaymentPayload(receipt, tx('a', '2026-11-05', -36.25, 'Hetzner', 'x'), { smallBusiness: false });
  assert.equal(done.payload.netAmount, 30.45);
  assert.equal(done.payload.vatAmount, 5.8);
  assert.equal(done.payload.sourceId, 'r1');
  assert.equal(done.payload.documentDate, '2026-11-04');
  const other = buildReceiptPaymentPayload(receipt, tx('a', '2026-11-05', -40, 'Hetzner', 'x'), { smallBusiness: false });
  assert.equal(other.payload.netAmount, 33.61);
  const small = buildReceiptPaymentPayload(receipt, tx('a', '2026-11-05', -36.25, 'Hetzner', 'x'), { smallBusiness: true });
  assert.equal(small.payload.vatTreatment, null);
  assert.equal(small.payload.taxRate, 0);
});

test('manuelle Buchung ohne Beleg', () => {
  const expense = buildManualBankPayload(tx('a', '2026-11-05', -119, 'Büro', 'Papier'), { category: 'office', taxRate: 19, smallBusiness: false });
  assert.equal(expense.payload.entryType, 'expense');
  assert.equal(expense.payload.netAmount, 100);
  assert.equal(expense.payload.inputTaxDeductible, true);
  const income = buildManualBankPayload(tx('b', '2026-11-05', 50, 'Privat', 'Zuschuss'), { category: 'other_income', taxRate: 0, smallBusiness: false });
  assert.equal(income.payload.entryType, 'income');
  assert.equal(income.payload.vatTreatment, null);
});

test('Stripe-Überweisungen werden an Gegenstelle oder Verwendungszweck erkannt (SO-105)', () => {
  const stripe = [
    ['Stripe', 'Auszahlung'],
    ['Stripe Payments Europe Ltd', 'STRIPE PAYOUT po_1QxYz'],
    ['STRIPE PAYMENTS UK LTD', ''],
    ['Stripe Technology Europe, Limited', 'SEPA-Gutschrift'],
    ['', 'Gutschrift STRIPE po_1AbC'],
    ['Sparkasse', 'stripe.com Payout'],
  ];
  for (const [counterparty, purpose] of stripe) {
    assert.deepEqual(isPaymentProviderTransfer({ counterparty, purpose }), { provider: 'stripe' }, `${counterparty} / ${purpose}`);
  }
  const other = [
    ['Stripes Werbeagentur GmbH', 'Rechnung 12'],
    ['Pinstripe Mode', 'Einkauf'],
    ['Musterkunde GmbH', 'Zahlung RE-2026-014'],
    ['PayPal Europe', 'PayPal Auszahlung'],
  ];
  for (const [counterparty, purpose] of other) {
    assert.equal(isPaymentProviderTransfer({ counterparty, purpose }), null, `${counterparty} / ${purpose}`);
  }
});

test('Stripe-Auszahlungen und -Abbuchungen werden als Geldtransit vorgeschlagen, nicht als Rechnung', () => {
  const suggestions = suggestBankMatches(
    [
      tx('payout', '2026-11-10', 119, 'Stripe Payments Europe Ltd', 'STRIPE PAYOUT RE-2026-014'),
      tx('debit', '2026-11-12', -12.5, 'STRIPE', 'Negativer Saldo'),
      tx('customer', '2026-11-11', 119, 'Musterkunde GmbH', 'Zahlung RE-2026-014'),
    ],
    { invoices: [{ id: 'i1', invoiceNumber: 'RE-2026-014', customerName: 'Musterkunde GmbH', remaining: 119 }], receipts: [{ id: 'r1', name: 's.pdf', vendor: 'Stripe', gross: 12.5, documentDate: '2026-11-12' }], entries: [] },
  );
  const payout = suggestions.get('payout');
  assert.equal(payout.kind, 'transit');
  assert.equal(payout.provider, 'stripe');
  assert.equal(payout.confidence, 'high');
  assert.match(payout.reason, /Stripe-Import/);
  const debit = suggestions.get('debit');
  assert.equal(debit.kind, 'transit');
  assert.equal(debit.confidence, 'medium', 'Abbuchungen werden nicht gesammelt übernommen');
  // Die Rechnung bleibt für den echten Kundenumsatz frei.
  assert.equal(suggestions.get('customer').kind, 'invoice');
  assert.equal(suggestions.get('customer').invoiceId, 'i1');
});

test('Eine schon gebuchte Stripe-Überweisung bleibt „booked“', () => {
  const suggestions = suggestBankMatches(
    [tx('a', '2026-11-10', 119, 'Stripe Payments Europe Ltd', 'STRIPE PAYOUT')],
    { invoices: [], receipts: [], entries: [{ entryType: 'income', entryDate: '2026-11-10', amount: 119, bankTransactionId: 'a' }] },
  );
  assert.equal(suggestions.get('a').kind, 'booked');
});
