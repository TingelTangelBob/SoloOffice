import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestMissingAmounts } from '../../.test-dist/utils/receiptAmounts.js';

test('Brutto und Satz ergeben Netto und Steuer', () => {
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 119, taxRate: 19 }, ['grossAmount', 'taxRate']), { netAmount: 100, taxAmount: 19 });
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 10.71, taxRate: 0 }, ['grossAmount', 'taxRate']), { netAmount: 10.71, taxAmount: 0 });
});

test('Netto und Satz ergeben Steuer und Brutto', () => {
  assert.deepEqual(suggestMissingAmounts({ netAmount: 100, taxRate: 7 }, ['netAmount', 'taxRate']), { taxAmount: 7, grossAmount: 107 });
});

test('Netto und Brutto ergeben Steuer und üblichen Satz', () => {
  assert.deepEqual(suggestMissingAmounts({ netAmount: 100, grossAmount: 119 }, ['netAmount', 'grossAmount']), { taxAmount: 19, taxRate: 19 });
  assert.deepEqual(suggestMissingAmounts({ netAmount: 10.71, grossAmount: 10.71 }, ['netAmount', 'grossAmount']), { taxAmount: 0, taxRate: 0 });
});

test('Passt der Satz nicht zu einem üblichen Wert, wird nur die Steuer ergänzt', () => {
  assert.deepEqual(suggestMissingAmounts({ netAmount: 100, grossAmount: 112.5 }, ['netAmount', 'grossAmount']), { taxAmount: 12.5 });
});

test('Steuer mit Brutto oder Netto ergibt den Rest', () => {
  assert.deepEqual(suggestMissingAmounts({ taxAmount: 19, grossAmount: 119 }, ['taxAmount', 'grossAmount']), { netAmount: 100, taxRate: 19 });
  assert.deepEqual(suggestMissingAmounts({ taxAmount: 7, netAmount: 100 }, ['taxAmount', 'netAmount']), { grossAmount: 107, taxRate: 7 });
});

test('Eigene Werte werden nie überschrieben', () => {
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 119, taxRate: 19, netAmount: 99, taxAmount: 20 }, ['grossAmount', 'taxRate', 'netAmount', 'taxAmount']), {});
  // Nutzer setzt Brutto und Netto, Satz wurde nur erkannt: Satz wird nachgezogen, Netto bleibt.
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 119, netAmount: 100, taxRate: 7, taxAmount: 7 }, ['grossAmount', 'netAmount']), { taxAmount: 19, taxRate: 19 });
});

test('Ein einzelner Eintrag stützt sich auf erkannte Felder', () => {
  // Satz im Dialog von 0 auf 19 geändert, Brutto stammt aus der Erkennung.
  assert.deepEqual(suggestMissingAmounts({ taxRate: 19, grossAmount: 10.71, netAmount: 10.71, taxAmount: 0 }, ['taxRate']), { netAmount: 9, taxAmount: 1.71 });
  // Brutto geändert, Satz stammt aus der Erkennung.
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 238, taxRate: 19, netAmount: 100, taxAmount: 19 }, ['grossAmount']), { netAmount: 200, taxAmount: 38 });
});

test('Zu wenig Angaben liefern keinen Vorschlag', () => {
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 50 }, ['grossAmount']), {});
  assert.deepEqual(suggestMissingAmounts({}, ['grossAmount']), {});
  assert.deepEqual(suggestMissingAmounts({ taxRate: 19 }, ['taxRate']), {});
});

test('Cent-Rundung folgt der Brutto-Aufteilung der EÜR', () => {
  // 10,71 / 1,19 = 9,0 ; 100,00 / 1,07 = 93,457 -> 93,46
  assert.deepEqual(suggestMissingAmounts({ grossAmount: 100, taxRate: 7 }, ['grossAmount', 'taxRate']), { netAmount: 93.46, taxAmount: 6.54 });
});
