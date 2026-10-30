import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowanceDescription, allowancePeriodDate, buildOneTimePayload, buildPerUnitPayload, calculatePerUnitDraft, usedAllowanceTotals,
} from '../../.test-dist/utils/euerAllowanceDraft.js';
import { projectEuerYear } from '../../backend/shared/forecast/euerProjection.js';

const draft = overrides => ({
  kind: 'home_office_day', year: 2026, period: 'month', month: 9, date: '2026-09-15', capUnits: '', capAmount: '', source: 'eigene Aufstellung',
  lines: [{ key: 'days', label: 'Tage', quantity: 12, rate: 6 }], ...overrides,
});

test('Zuordnung: Jahresposten zum 31.12., Monatsposten zum Monatsende, sonst Datum', () => {
  assert.equal(allowancePeriodDate(2026, 'year', 1, ''), '2026-12-31');
  assert.equal(allowancePeriodDate(2026, 'month', 2, ''), '2026-02-28');
  assert.equal(allowancePeriodDate(2028, 'month', 2, ''), '2028-02-29');
  assert.equal(allowancePeriodDate(2026, 'date', 1, '2026-06-03'), '2026-06-03');
  assert.equal(allowanceDescription('home_office_day', 2026, 'year', 1, ''), 'Homeoffice-Tagespauschale 2026', 'bisheriger Jahresname bleibt erkennbar');
  assert.equal(allowanceDescription('meals', 2026, 'month', 3, ''), 'Verpflegungsmehraufwand März 2026');
  assert.equal(allowanceDescription('custom', 2026, 'date', 1, '2026-06-03', 'Telefonpauschale'), 'Telefonpauschale 03.06.2026');
});

test('Homeoffice-Monatsposten: Tage × eigener Satz, ohne USt, mit Rechenweg', () => {
  const payload = buildPerUnitPayload(draft());
  assert.equal(payload.amount, 72);
  assert.equal(payload.entryDate, '2026-09-30');
  assert.equal(payload.category, 'allowance');
  assert.equal(payload.vatTreatment, 'no_vat');
  assert.equal(payload.allowanceKind, 'home_office_day');
  assert.equal(payload.allowanceMethod, 'per_unit');
  assert.deepEqual([payload.allowanceDetails.period, payload.allowanceDetails.month, payload.allowanceDetails.units], ['month', 9, 12]);
  assert.match(payload.notes, /Tage: 12 × 6\.00 EUR; Betrag 72\.00 EUR/);
  assert.match(payload.notes, /Quelle: eigene Aufstellung/);
});

test('Jahresgrenze wirkt über bereits erfasste Monatsposten', () => {
  const result = calculatePerUnitDraft(draft({ capUnits: 210, usedUnits: 200 }));
  assert.equal(result.countedUnits, 10);
  assert.equal(result.amount, 60);
  const payload = buildPerUnitPayload(draft({ capUnits: 210, usedUnits: 210 }));
  assert.equal(payload, null, 'nichts mehr anzusetzen');
  const entries = [
    { id: 'a', entryDate: '2026-03-31', category: 'allowance', status: 'active', amount: 72, allowanceKind: 'home_office_day', allowanceDetails: { units: 12 } },
    { id: 'b', entryDate: '2026-04-30', category: 'allowance', status: 'voided', amount: 72, allowanceKind: 'home_office_day', allowanceDetails: { units: 12 } },
    { id: 'c', entryDate: '2025-04-30', category: 'allowance', status: 'active', amount: 72, allowanceKind: 'home_office_day', allowanceDetails: { units: 12 } },
  ];
  assert.deepEqual(usedAllowanceTotals(entries, 'home_office_day', 2026), { units: 12, amount: 72 });
  assert.deepEqual(usedAllowanceTotals(entries, 'home_office_day', 2026, 'a'), { units: 0, amount: 0 });
});

test('Fahrten mit Arbeitstagen als Faktor und Verpflegung mit zwei Stufen', () => {
  const commute = buildPerUnitPayload(draft({ kind: 'commute', lines: [{ key: 'km', label: 'Entfernungs-km', quantity: 15, multiplier: 8, rate: 0.38 }] }));
  assert.equal(commute.amount, 45.6);
  assert.match(commute.notes, /Entfernungs-km: 15 × 8 × 0\.38 EUR/);
  const meals = buildPerUnitPayload(draft({ kind: 'meals', period: 'date', lines: [
    { key: 'partial', label: 'Tage über 8 Std.', quantity: 2, rate: 14 }, { key: 'full', label: 'Tage mit 24 Std.', quantity: 1, rate: 28 },
  ] }));
  assert.equal(meals.amount, 56);
  assert.equal(meals.entryDate, '2026-09-15');
  assert.equal(buildPerUnitPayload(draft({ lines: [{ key: 'days', label: 'Tage', quantity: '', rate: 6 }] })), null);
});

test('Einmalige eigene Pauschale', () => {
  const payload = buildOneTimePayload({ year: 2026, date: '2026-05-04', amount: 120, label: 'Reinigungspauschale', basis: 'Vertrag' });
  assert.deepEqual([payload.description, payload.allowanceKind, payload.allowanceMethod, payload.entryDate], ['Reinigungspauschale 2026', 'custom', 'one_time', '2026-05-04']);
});

test('EÜR-Monatsansicht und Jahressumme inkl. Prognose stammen aus denselben Werten', () => {
  const projection = projectEuerYear({
    year: 2026, today: '2026-10-30',
    entries: [{ id: 'e', entryType: 'income', entryDate: '2026-03-10', amount: 1000.1, status: 'active' }],
    allowanceSeries: [{ id: 's', year: 2026, allowanceKind: 'custom', description: 'Eigene', annualAmount: 1000, fromMonth: 1, toMonth: 12, cancelledAt: null }],
    plans: [{ id: 'p', entryType: 'income', date: '2026-12-01', description: 'Plan', category: null, amount: 0.07 }],
  });
  const monthSum = key => Math.round(projection.months.reduce((sum, month) => sum + month.total[key] * 100, 0));
  assert.equal(monthSum('income'), Math.round(projection.totals.total.income * 100));
  assert.equal(monthSum('expense'), Math.round(projection.totals.total.expense * 100));
  assert.equal(projection.totals.total.expense, 1000);
  assert.equal(projection.months[11].auto.expense, 83.37);
});
