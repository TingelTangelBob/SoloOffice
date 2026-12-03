import test from 'node:test';
import assert from 'node:assert/strict';
import { checkReceiptData, issueSeverityByField, receiptReviewState } from '../../.test-dist/utils/receiptPlausibility.js';

const today = '2026-12-03';

test('stimmige Hetzner-Werte sind plausibel', () => {
  const data = { documentNumber: '087001346038', documentDate: '2026-11-04', netAmount: 30.45, taxAmount: 5.8, grossAmount: 36.25, taxRate: 19 };
  assert.deepEqual(checkReceiptData(data, today), []);
  assert.equal(receiptReviewState({ ocrStatus: 'completed', linkedEuerEntryId: null, extractedData: data }, today), 'ready');
});

test('fehlerhafte Erkennung aus der Belegnummer wird markiert', () => {
  const data = { documentNumber: '087001346038', netAmount: -812871806.17, taxAmount: 812871812, grossAmount: 5.83, taxRate: 19 };
  const issues = checkReceiptData(data, today);
  const fields = issueSeverityByField(issues);
  assert.equal(fields.netAmount, 'error');
  assert.equal(fields.taxAmount, 'error');
  assert.ok(issues.some(issue => /Steuer ist unplausibel hoch/.test(issue.message)));
  assert.ok(issues.some(issue => /höher als der Bruttobetrag/.test(issue.message)));
  assert.equal(receiptReviewState({ ocrStatus: 'completed', linkedEuerEntryId: null, extractedData: data }, today), 'check');
});

test('Netto + Steuer ungleich Brutto markiert alle drei Felder', () => {
  const fields = issueSeverityByField(checkReceiptData({ netAmount: 30.45, taxAmount: 5.8, grossAmount: 5.83, taxRate: 19 }, today));
  assert.deepEqual([fields.netAmount, fields.taxAmount, fields.grossAmount], ['error', 'error', 'error']);
});

test('Betrag aus Belegnummer wird als Fehler benannt', () => {
  const issues = checkReceiptData({ documentNumber: 'RE-87001346', grossAmount: 87001346 }, today);
  assert.ok(issues.some(issue => issue.severity === 'error' && /Belegnummer/.test(issue.message)));
});

test('fehlende Netto/Steuer sind Warnungen, abweichender Satz ein Fehler mit erwarteter Steuer', () => {
  const partial = issueSeverityByField(checkReceiptData({ grossAmount: 80 }, today));
  assert.equal(partial.netAmount, 'warning');
  assert.equal(partial.taxAmount, 'warning');
  assert.equal(partial.grossAmount, undefined);

  const wrongRateIssues = checkReceiptData({ netAmount: 100, taxAmount: 7, grossAmount: 107, taxRate: 19 }, today);
  const wrongRate = issueSeverityByField(wrongRateIssues);
  assert.equal(wrongRate.taxRate, 'error');
  assert.equal(wrongRate.taxAmount, 'error');
  assert.deepEqual(wrongRateIssues.find(issue => issue.expected)?.expected, { field: 'taxAmount', value: 19 });

  // Ein Cent Rundungsabweichung bleibt zulässig.
  assert.equal(checkReceiptData({ netAmount: 8.39, taxAmount: 1.59, grossAmount: 9.98, taxRate: 19 }, today).some(issue => issue.expected), false);
});

test('Status richtet sich nach Erkennung und Verknüpfung', () => {
  assert.equal(receiptReviewState({ ocrStatus: 'failed', extractedData: {} }, today), 'failed');
  assert.equal(receiptReviewState({ ocrStatus: 'processing', extractedData: {} }, today), 'processing');
  assert.equal(receiptReviewState({ ocrStatus: 'completed', linkedEuerEntryId: 'x', extractedData: {} }, today), 'linked');
  assert.equal(receiptReviewState({ ocrStatus: 'completed', extractedData: { documentDate: '2027-01-01', grossAmount: 10, netAmount: 10, taxAmount: 0, taxRate: 0 } }, today), 'check');
});
