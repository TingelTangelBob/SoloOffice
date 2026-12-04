import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeEuer, splitEuerEntryVat, hasIncompleteEuerVat } from '../../.test-dist/utils/euerSummary.js';
import { normaliseIncomeCategory } from '../../.test-dist/utils/euerIncomeCategory.js';

const entries = [
  { entryType: 'income', category: 'operating_income', amount: 1190, taxRate: 19, vatTreatment: 'taxable', netAmount: 1000, vatAmount: 190 },
  { entryType: 'income', category: 'operating_income', amount: 107, taxRate: 7, vatTreatment: 'taxable', netAmount: 100, vatAmount: 7 },
  { entryType: 'income', category: 'other_income', amount: 50, taxRate: 0 },
  { entryType: 'expense', category: 'software', amount: 119, taxRate: 19, vatTreatment: 'taxable', netAmount: 100, vatAmount: 19, inputTaxDeductible: true },
  { entryType: 'expense', category: 'office', amount: 59.5, taxRate: 19, vatTreatment: 'taxable', netAmount: 50, vatAmount: 9.5, inputTaxDeductible: false },
  { entryType: 'expense', category: 'vat_payment', amount: 80 },
  { entryType: 'income', category: 'vat_refund', amount: 10 },
  { entryType: 'expense', category: 'office', amount: 999, taxRate: 19, status: 'voided' },
];

test('Regelbesteuerer: netto, Umsatzsteuer und Vorsteuer getrennt', () => {
  const s = summarizeEuer(entries, { smallBusiness: false });
  assert.equal(s.income, 1150);
  assert.equal(s.vatCollected, 197);
  assert.equal(s.expenses, 100 + 59.5);
  assert.equal(s.inputTax, 19);
  assert.equal(s.vatPaid, 80);
  assert.equal(s.vatRefunded, 10);
  assert.equal(s.count, 7);
});

test('Regelbesteuerer: Überschuss enthält vereinnahmte USt, Vorsteuer und USt-Zahlungen (§ 4 Abs. 3 EStG)', () => {
  const regular = summarizeEuer(entries, { smallBusiness: false });
  // 1150 netto + 197 USt + 10 Erstattung − 159,5 netto − 19 Vorsteuer − 80 USt-Zahlung
  assert.equal(regular.profit, 1098.5);
  assert.equal(regular.profit, Math.round((regular.income + regular.vatCollected + regular.vatRefunded
    - regular.expenses - regular.inputTax - regular.vatPaid) * 100) / 100);
  assert.equal(regular.profit, Math.round((regular.totalIncome - regular.totalExpenses) * 100) / 100);
});

test('Regelbesteuerer: gezahlte Zahllast mindert den Gewinn nicht doppelt', () => {
  const result = summarizeEuer([
    { entryType: 'income', category: 'operating_income', amount: 11900, vatTreatment: 'taxable', netAmount: 10000, vatAmount: 1900 },
    { entryType: 'expense', category: 'vat_payment', amount: 1900 },
  ], { smallBusiness: false });
  assert.equal(result.profit, 10000);
});

test('Kleinunternehmer: Überschuss brutto (alle Einnahmen minus alle Ausgaben)', () => {
  const small = summarizeEuer(entries, { smallBusiness: true });
  assert.equal(small.profit, 1190 + 107 + 50 + 10 - 119 - 59.5 - 80);
});

test('Kleinunternehmer: Ausgaben brutto, keine Umsatzsteuer', () => {
  const s = summarizeEuer(entries.filter(e => !String(e.category).startsWith('vat_')), { smallBusiness: true });
  assert.equal(s.income, 1347);
  assert.equal(s.expenses, 178.5);
  assert.equal(s.vatCollected, 0);
  assert.equal(s.inputTax, 0);
});

test('Aufteilung ohne Satz und bei Reverse-Charge bleibt brutto gleich netto', () => {
  assert.deepEqual(splitEuerEntryVat({ entryType: 'expense', amount: 100 }), { net: 100, vat: 0 });
  assert.deepEqual(splitEuerEntryVat({ entryType: 'expense', amount: 100, vatTreatment: 'reverse_charge_eu', netAmount: 100, vatAmount: 19, taxRate: 19 }), { net: 100, vat: 0 });
});

test('Rechnungszahlungen sind Betriebseinnahmen, manuelle Einnahmen bleiben sonstige', () => {
  assert.equal(normaliseIncomeCategory({ entryType: 'income', sourceType: 'invoice_payment', category: 'other_income' }).category, 'operating_income');
  assert.equal(normaliseIncomeCategory({ entryType: 'income', sourceType: 'manual', category: 'other_income' }).category, 'other_income');
  assert.equal(normaliseIncomeCategory({ entryType: 'income', sourceType: 'manual', category: 'operating_income' }).category, 'other_income');
  assert.equal(normaliseIncomeCategory({ entryType: 'expense', sourceType: 'manual', category: 'office' }).category, 'office');
});


test('Unvollständige Umsatzsteuer wird nicht aus dem Satz oder einem offenen Vorsteuerabzug angenommen', () => {
  const unknown = [
    { entryType: 'income', amount: 119, taxRate: 19 },
    { entryType: 'expense', amount: 119, taxRate: 19 },
    { entryType: 'expense', amount: 119, vatTreatment: 'taxable', netAmount: 100, vatAmount: 19, inputTaxDeductible: null },
    { entryType: 'expense', amount: 119, vatTreatment: 'taxable', netAmount: 100, vatAmount: 10, inputTaxDeductible: true },
  ];
  const result = summarizeEuer(unknown, { smallBusiness: false });
  assert.equal(result.income, 119);
  assert.equal(result.vatCollected, 0);
  assert.equal(result.expenses, 357);
  assert.equal(result.inputTax, 0);
  assert.equal(result.profit, -238);
  for (const entry of unknown) assert.deepEqual(splitEuerEntryVat(entry), { net: 119, vat: 0 });
});


test('Prüfhinweis erfasst ungeklärte Rechnungszahlungen und Beträge, aber keine USt-Zahlungen', () => {
  assert.equal(hasIncompleteEuerVat({ entryType: 'income', amount: 119, taxRate: 19 }), true);
  assert.equal(hasIncompleteEuerVat({ entryType: 'expense', amount: 119, vatTreatment: 'taxable', netAmount: 100, vatAmount: 19, inputTaxDeductible: null }), true);
  assert.equal(hasIncompleteEuerVat({ entryType: 'expense', amount: 119, vatTreatment: 'taxable', netAmount: 100, vatAmount: 19, inputTaxDeductible: false }), false);
  assert.equal(hasIncompleteEuerVat({ entryType: 'expense', amount: 19, category: 'vat_payment' }), false);
});

test('AfA mindert den Überschuss und zählt zu den Gesamtausgaben (beide Besteuerungsarten)', () => {
  for (const smallBusiness of [false, true]) {
    const base = summarizeEuer(entries, { smallBusiness });
    const withAfa = summarizeEuer(entries, { smallBusiness, depreciation: 333.33 });
    assert.equal(withAfa.depreciation, 333.33);
    assert.equal(withAfa.expenses, base.expenses);
    assert.equal(withAfa.totalExpenses, Math.round((base.totalExpenses + 333.33) * 100) / 100);
    assert.equal(withAfa.profit, Math.round((base.profit - 333.33) * 100) / 100);
    assert.equal(base.depreciation, 0);
  }
});

test('Verknüpfter Anlagenkauf: Regelbesteuerung zieht nur die Vorsteuer ab, der Nettoteil läuft über die AfA', () => {
  const purchase = { entryType: 'expense', amount: 1190, vatTreatment: 'taxable', netAmount: 1000, vatAmount: 190, inputTaxDeductible: true, assetPurchase: true };
  const income = { entryType: 'income', amount: 5000, vatTreatment: 'no_vat' };
  const result = summarizeEuer([income, purchase], { smallBusiness: false, depreciation: 333.33 });
  assert.equal(result.expenses, 0);
  assert.equal(result.inputTax, 190);
  assert.equal(result.assetPurchases, 1000);
  assert.equal(result.totalExpenses, 523.33);
  assert.equal(result.profit, 4476.67);
  const unlinked = summarizeEuer([income, { ...purchase, assetPurchase: false }], { smallBusiness: false, depreciation: 333.33 });
  assert.equal(unlinked.assetPurchases, 0);
  assert.equal(unlinked.totalExpenses, 1523.33);
});

test('Verknüpfter Anlagenkauf: Kleinunternehmer, nicht abziehbare Vorsteuer und unvollständige USt fallen brutto heraus', () => {
  const purchase = { entryType: 'expense', amount: 1190, vatTreatment: 'taxable', netAmount: 1000, vatAmount: 190, inputTaxDeductible: true, assetPurchase: true };
  const small = summarizeEuer([purchase], { smallBusiness: true });
  assert.equal(small.assetPurchases, 1190);
  assert.equal(small.expenses, 0);
  assert.equal(small.totalExpenses, 0);
  for (const variant of [{ inputTaxDeductible: false }, { vatTreatment: null }]) {
    const result = summarizeEuer([{ ...purchase, ...variant }], { smallBusiness: false });
    assert.equal(result.assetPurchases, 1190);
    assert.equal(result.inputTax, 0);
    assert.equal(result.totalExpenses, 0);
  }
});
