import test from 'node:test';
import assert from 'node:assert/strict';
import { depreciationForYear, depreciationTotalForYear } from '../shared/depreciation.js';

const linear = (extra = {}) => ({ acquisitionDate: '2026-03-15', acquisitionCost: 1200, usefulLifeYears: 3, depreciationMethod: 'linear', ...extra });

test('Abgang im Anschaffungsjahr: Monate bis Abgangsmonat und Restbuchwert', () => {
  const result = depreciationForYear(linear({ disposalDate: '2026-06-10', status: 'disposed' }), 2026);
  assert.deepEqual(result, { amount: 133.33, months: 4, residual: 1066.67 });
  assert.equal(depreciationTotalForYear([linear({ disposalDate: '2026-06-10' })], 2026), 1200);
  assert.deepEqual(depreciationForYear(linear({ disposalDate: '2026-06-10' }), 2027), { amount: 0, months: 0, residual: 0 });
});

test('Linear ohne Abgang: 333,33 / 400 / 400 / 66,67, Summe = Anschaffungskosten', () => {
  const years = [2025, 2026, 2027, 2028, 2029, 2030].map(y => depreciationForYear(linear(), y));
  assert.deepEqual(years.map(r => r.amount), [0, 333.33, 400, 400, 66.67, 0]);
  assert.deepEqual(years.map(r => r.months), [0, 10, 12, 12, 2, 0]);
  assert.equal(Math.round(years.reduce((s, r) => s + r.amount, 0) * 100), 120000);
});

test('Linear: Abgang in einem späteren Jahr', () => {
  const asset = linear({ disposalDate: '2027-09-30' });
  assert.deepEqual(depreciationForYear(asset, 2027), { amount: 300, months: 9, residual: 566.67 });
  assert.equal(depreciationTotalForYear([asset], 2026) + depreciationTotalForYear([asset], 2027), 1200);
  assert.equal(depreciationTotalForYear([asset], 2028), 0);
});

test('GWG: voller Abzug im Anschaffungsjahr', () => {
  const asset = { acquisitionDate: '2026-11-02', acquisitionCost: 700, usefulLifeYears: 3, depreciationMethod: 'gwg' };
  assert.equal(depreciationForYear(asset, 2026).amount, 700);
  assert.equal(depreciationForYear(asset, 2027).amount, 0);
  assert.equal(depreciationForYear(asset, 2025).amount, 0);
});

test('Digitales Wirtschaftsgut: voller Abzug im Anschaffungsjahr', () => {
  const asset = { acquisitionDate: '2026-05-02', acquisitionCost: 2400, usefulLifeYears: 1, depreciationMethod: 'digital' };
  assert.equal(depreciationForYear(asset, 2026).amount, 2400);
  assert.equal(depreciationForYear(asset, 2027).amount, 0);
});

test('Sammelposten: 20 % je Jahr über fünf Jahre, Abgang ohne Wirkung', () => {
  const asset = { acquisitionDate: '2026-12-31', acquisitionCost: 1000, usefulLifeYears: 5, depreciationMethod: 'pool', disposalDate: '2027-02-01' };
  for (const y of [2026, 2027, 2028, 2029, 2030]) assert.equal(depreciationForYear(asset, y).amount, 200);
  assert.equal(depreciationForYear(asset, 2031).amount, 0);
  assert.equal(depreciationForYear(asset, 2027).residual, 0);
});

test('Sammelposten: Rundungsrest im letzten Jahr', () => {
  const asset = { acquisitionDate: '2026-01-01', acquisitionCost: 333.33, usefulLifeYears: 5, depreciationMethod: 'pool' };
  const sum = [2026, 2027, 2028, 2029, 2030].reduce((s, y) => s + Math.round(depreciationForYear(asset, y).amount * 100), 0);
  assert.equal(sum, 33333);
});
