import test from 'node:test';
import assert from 'node:assert/strict';
import { projectEuerYear } from '../shared/forecast/euerProjection.js';
import { buildForecast } from '../shared/forecast/index.js';
import { scenarioA, scenarioB, scenarioC, scenarioD, scenarioE, TODAY } from './fixtures/euerScenarios.js';

const cents = value => Math.round(value * 100);

function assertMonthsMatchTotals(projection) {
  for (const part of ['actual', 'auto', 'manual', 'total']) {
    for (const key of ['income', 'expense', 'profit']) {
      const sum = projection.months.reduce((total, month) => total + cents(month[part][key]), 0);
      assert.equal(sum, cents(projection.totals[part][key]), `${part}.${key}`);
    }
  }
  for (const month of projection.months) {
    for (const key of ['income', 'expense']) {
      assert.equal(cents(month.total[key]), cents(month.actual[key]) + cents(month.auto[key]) + cents(month.manual[key]));
    }
  }
}

test('Szenario (a): Solo-Dienstleister, Hochrechnung standardmäßig aus', () => {
  const scenario = scenarioA();
  const projection = projectEuerYear(scenario);
  assert.deepEqual(projection.totals.actual, { income: 38500, expense: 1027.1, profit: 37472.9 });
  assert.deepEqual(projection.totals.auto, { income: 0, expense: 50, profit: -50 });
  // Regelbesteuerung: 29,75 € brutto = 25,00 € netto (19 % USt).
  assert.deepEqual(projection.autoItems.map(item => [item.date, item.description, item.amount, item.grossAmount]), [
    ['2026-11-15', 'Software-Abo', 25, 29.75], ['2026-12-15', 'Software-Abo', 25, 29.75],
  ]);
  assert.equal(projection.incomeBasis, null);
  assertMonthsMatchTotals(projection);
});

test('Szenario (a): eingeschaltete Hochrechnung nutzt den Ø der letzten drei abgeschlossenen Monate', () => {
  const projection = projectEuerYear({ ...scenarioA(), incomeProjection: { enabled: true, months: 3 } });
  assert.deepEqual(projection.incomeBasis, { months: [6, 7, 8], average: 4000, requestedMonths: 3 });
  const income = projection.autoItems.filter(item => item.source === 'income_average').map(item => [item.month, item.amount]);
  assert.deepEqual(income, [[9, 1500], [10, 4000], [11, 4000]], 'Oktober nur Rest bis Ø (2.500 € schon Ist)');
  assert.deepEqual(projection.totals.total, { income: 48000, expense: 1077.1, profit: 46922.9 });
  assertMonthsMatchTotals(projection);
  const january = projectEuerYear({ ...scenarioA(), today: '2026-01-10', incomeProjection: { enabled: true, months: 3 } });
  assert.equal(january.incomeBasis, null);
  assert.match(january.notes[0], /Januar/);
});

test('Szenario (b): Arbeitszimmer ab Juli – 3 Monate Ist, 3 Monate automatisch, zusammen 630 €', () => {
  const projection = projectEuerYear(scenarioB());
  assert.equal(projection.totals.actual.expense, 315);
  assert.equal(projection.totals.auto.expense, 315);
  assert.equal(projection.totals.total.expense, 630);
  assert.deepEqual(projection.autoItems.map(item => [item.month + 1, item.amount, item.due]), [[10, 105, false], [11, 105, false], [12, 105, false]]);
  assert.ok(projection.autoItems.every(item => item.vatAmount === 0));
  assertMonthsMatchTotals(projection);
  // Ein gebuchter Monat wird nicht zusätzlich prognostiziert.
  const october = projectEuerYear(scenarioB({ bookedMonths: [7, 8, 9, 10] }));
  assert.equal(october.totals.actual.expense, 420);
  assert.equal(october.totals.auto.expense, 210);
  assert.equal(october.totals.total.expense, 630);
  // Nach Monatsende ist der Oktober fällig, bleibt aber bis zur Buchung Prognose.
  const later = projectEuerYear({ ...scenarioB(), today: '2026-11-02' });
  assert.deepEqual(later.autoItems.filter(item => item.due).map(item => item.month + 1), [10]);
  assert.equal(later.totals.total.expense, 630);
});

test('Szenario (c): Kleinunternehmer § 19 – Brutto = Netto, keine USt in der Prognose', () => {
  const projection = projectEuerYear(scenarioC());
  assert.deepEqual(projection.totals.actual, { income: 18000, expense: 3399, profit: 14601 });
  assert.deepEqual(projection.totals.auto, { income: 0, expense: 679.8, profit: -679.8 });
  assert.deepEqual(projection.totals.manual, { income: 1200, expense: 899, profit: 301 });
  assert.deepEqual(projection.totals.total, { income: 19200, expense: 4977.8, profit: 14222.2 });
  assert.ok(projection.autoItems.every(item => item.vatAmount === 0 && item.netAmount === item.amount));
  assertMonthsMatchTotals(projection);
  assert.ok(projection.autoItems.every(item => item.amount === item.grossAmount), 'Kleinunternehmer: brutto');
  const regular = projectEuerYear(scenarioC({ smallBusiness: false }));
  const rent = regular.autoItems.find(item => item.description === 'Büromiete');
  assert.deepEqual([rent.amount, rent.grossAmount, rent.netAmount, rent.vatAmount], [252.1, 300, 252.1, 47.9]);
  const phone = regular.autoItems.find(item => item.description === 'Telefon und Internet');
  assert.equal(phone.amount, 33.53);
  assert.equal(regular.totals.auto.expense, Math.round(regular.autoItems.reduce((sum, item) => sum + item.amount * 100, 0)) / 100);
  assert.ok(regular.totals.auto.expense < projection.totals.auto.expense, 'Regelbesteuerung: netto ist kleiner als brutto');
  assertMonthsMatchTotals(regular);
});

test('Fixkosten ohne Steuersatz bleiben bei Regelbesteuerung unverändert; Pauschalen ohne USt', () => {
  const noRate = projectEuerYear({ ...scenarioE(), smallBusiness: false });
  assert.deepEqual(noRate.autoItems.map(item => item.amount), [250, 50, 9.9]);
  const allowances = projectEuerYear({ ...scenarioB(), smallBusiness: false });
  const baseline = projectEuerYear(scenarioB());
  assert.deepEqual(allowances.totals.auto, baseline.totals.auto);
});

test('Szenario (e): Vertragsende, Pause, Archiv, übersprungene und vorab bezahlte Läufe', () => {
  const projection = projectEuerYear(scenarioE());
  assert.deepEqual(projection.autoItems.map(item => [item.date, item.description, item.amount]), [
    ['2026-11-05', 'Coworking', 250],
    ['2026-12-20', 'Cloud-Speicher', 50],
    ['2026-12-25', 'Fachzeitschrift', 9.9],
  ]);
  assert.equal(projection.totals.auto.expense, 309.9);
  assert.equal(projection.totals.actual.expense, 12, 'vorab bezahlte Domain zählt nur im Ist');
  assert.equal(projection.totals.total.expense, 321.9);
  assertMonthsMatchTotals(projection);
});

test('Planwerte bleiben manuell; Doppel mit automatischem Posten wird benannt', () => {
  const scenario = scenarioB();
  const plans = [{ id: 'p1', entryType: 'expense', date: '2026-11-15', description: 'Arbeitszimmer November', category: 'allowance', amount: 105 }];
  const projection = projectEuerYear({ ...scenario, plans });
  assert.equal(projection.totals.manual.expense, 105);
  assert.equal(projection.overlaps.length, 1);
  assert.match(projection.overlaps[0].message, /Planwert „Arbeitszimmer November“ entspricht im November/);
  assertMonthsMatchTotals(projection);
});

test('Prognose ändert weder Ist noch Steuerschätzung und ignoriert private Abgaben', () => {
  const scenario = scenarioC();
  const privateLevy = { id: 'kv', name: 'Krankenversicherung', scope: 'private_levy', category: 'kv', amountGross: 400, startDate: '2026-01-01', intervalCount: 1, intervalUnit: 'months', pauses: [], priceChanges: [] };
  const projection = projectEuerYear({ ...scenario, recurringExpenses: [...scenario.recurringExpenses, privateLevy] });
  assert.ok(!projection.autoItems.some(item => item.description === 'Krankenversicherung'));
  const before = buildForecast({ year: 2026, entries: scenario.entries, now: TODAY });
  projectEuerYear(scenario);
  const after = buildForecast({ year: 2026, entries: scenario.entries, now: TODAY });
  assert.equal(after.profitYtd, before.profitYtd);
  assert.equal(after.revenueYtd, before.revenueYtd);
});

test('künftiges und vergangenes Jahr', () => {
  const future = projectEuerYear({ ...scenarioB(), year: 2027 });
  assert.equal(future.currentMonth, -1);
  assert.deepEqual(future.totals.total, { income: 0, expense: 0, profit: 0 });
  const past = projectEuerYear({ ...scenarioE(), today: '2027-02-01' });
  assert.equal(past.totals.auto.expense, 0, 'abgelaufene Fälligkeiten werden nicht erfunden');
});

test('Monatswerte und Jahressumme decken sich für alle Szenarien', () => {
  for (const scenario of [scenarioA(), scenarioB(), scenarioC(), scenarioD(), scenarioE()]) {
    assertMonthsMatchTotals(projectEuerYear({ ...scenario, incomeProjection: { enabled: true, months: 6 } }));
  }
});
