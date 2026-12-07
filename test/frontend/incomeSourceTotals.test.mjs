import test from 'node:test';
import assert from 'node:assert/strict';
import { incomeSourceTotals, WITHOUT_INCOME_SOURCE } from '../../.test-dist/utils/incomeSourceTotals.js';

const sources = [{ id: 's1', name: 'Website-Verkauf' }, { id: 's2', name: 'Beratung' }];
const options = {
  isIncome: row => row.type === 'income',
  sourceOf: row => row.source,
  sources,
  sum: subset => subset.reduce((total, row) => total + row.amount, 0),
};

test('Ohne zugeordnete Einnahme bleibt die Aufschlüsselung leer', () => {
  assert.deepEqual(incomeSourceTotals([{ type: 'income', amount: 100 }, { type: 'expense', amount: 50, source: 's1' }], options), []);
});

test('Einnahmen werden je Quelle summiert, „Ohne Einnahmequelle“ steht am Ende', () => {
  const rows = [
    { type: 'income', amount: 100, source: 's1' },
    { type: 'income', amount: 400, source: 's2' },
    { type: 'income', amount: 50.1, source: 's1' },
    { type: 'income', amount: 900 },
    { type: 'expense', amount: 70, source: 's2' },
    { type: 'income', amount: 10, source: 'gelöscht' },
  ];
  assert.deepEqual(incomeSourceTotals(rows, options), [
    { id: 's2', name: 'Beratung', amount: 400, count: 1 },
    { id: 's1', name: 'Website-Verkauf', amount: 150.1, count: 2 },
    { id: 'gelöscht', name: 'Unbekannte Einnahmequelle', amount: 10, count: 1 },
    { id: null, name: WITHOUT_INCOME_SOURCE, amount: 900, count: 1 },
  ]);
});
