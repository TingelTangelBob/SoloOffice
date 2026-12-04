import test from 'node:test';
import assert from 'node:assert/strict';
import { findAssetPurchaseCandidates, assetPurchaseExclusion } from '../shared/assetPurchaseMatch.js';

const asset = { id: 'a1', acquisitionDate: '2026-03-10', acquisitionCost: 1000 };
const entry = (over = {}) => ({ id: 'e1', entryType: 'expense', entryDate: '2026-03-12', amount: 1190, category: 'equipment', status: 'active', ...over });

test('Treffer über Bruttobetrag', () => {
  const r = findAssetPurchaseCandidates([{ ...asset, acquisitionCost: 1190 }], [entry()], {});
  assert.deepEqual(r.map(x => [x.assetId, x.entryId]), [['a1', 'e1']]);
});
test('Treffer über Nettobetrag', () => {
  const r = findAssetPurchaseCandidates([asset], [entry({ netAmount: 1000, amount: 1190 })], {});
  assert.equal(r.length, 1);
});
test('Treffer über Satzschätzung 19 % und 7 %', () => {
  assert.equal(findAssetPurchaseCandidates([asset], [entry()], {}).length, 1);
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ amount: 1070 })], {}).length, 1);
});
test('Betrag weicht zu stark ab', () => {
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ amount: 1300 })], {}).length, 0);
});
test('Datum außerhalb des Fensters', () => {
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ entryDate: '2026-01-20' })], {}).length, 0);
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ entryDate: '2026-05-20' })], {}).length, 0);
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ entryDate: '2026-01-24' })], {}).length, 1);
  assert.equal(findAssetPurchaseCandidates([asset], [entry({ entryDate: '2026-05-09' })], {}).length, 1);
});
test('Bereits verknüpfte Anlage oder Buchung wird übersprungen', () => {
  assert.equal(findAssetPurchaseCandidates([{ ...asset, purchaseEuerEntryId: 'x' }], [entry()], {}).length, 0);
  assert.equal(findAssetPurchaseCandidates([asset, { ...asset, id: 'a2', purchaseEuerEntryId: 'e1' }], [entry()], {}).length, 0);
});
test('Ausgeschlossene Kategorien, Dauerausgaben, Einnahmen, stornierte', () => {
  for (const over of [{ category: 'vat_payment' }, { category: 'vat_refund' }, { category: 'allowance' }, { sourceType: 'recurring_expense' }, { entryType: 'income' }, { status: 'voided' }]) {
    assert.equal(findAssetPurchaseCandidates([asset], [entry(over)], {}).length, 0, JSON.stringify(over));
  }
});
test('Pro Anlage bester Treffer, jede Buchung nur einmal', () => {
  const r = findAssetPurchaseCandidates([asset], [entry({ id: 'e1', amount: 1005 }), entry({ id: 'e2', amount: 1000 })], {});
  assert.deepEqual(r.map(x => x.entryId), ['e2']);
  const two = findAssetPurchaseCandidates([asset, { ...asset, id: 'a2' }], [entry({ amount: 1000 })], {});
  assert.equal(two.length, 1);
});
test('Ausschlussbetrag: Regelbesteuerung netto, Vorsteuer bleibt', () => {
  const e = entry({ vatTreatment: 'taxable', netAmount: 1000, vatAmount: 190, inputTaxDeductible: true });
  assert.equal(assetPurchaseExclusion(e, { smallBusiness: false }), 1000);
});
test('Ausschlussbetrag: Kleinunternehmer, nicht abziehbar, unvollständig brutto', () => {
  const e = entry({ vatTreatment: 'taxable', netAmount: 1000, vatAmount: 190, inputTaxDeductible: true });
  assert.equal(assetPurchaseExclusion(e, { smallBusiness: true }), 1190);
  assert.equal(assetPurchaseExclusion({ ...e, inputTaxDeductible: false }, {}), 1190);
  assert.equal(assetPurchaseExclusion(entry(), {}), 1190);
  assert.equal(assetPurchaseExclusion({ ...e, vatAmount: 100 }, {}), 1190);
});
