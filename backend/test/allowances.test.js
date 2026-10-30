import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWANCE_CATALOG, EUER_ALLOWANCE_KINDS, INCOME_TAX_ITEM_KINDS, calculatePerUnit, detectAllowanceIssues, dueSeriesMonths,
  formatMonthSet, getAllowanceDefinition, inferAllowanceKind, openSeriesMonths, splitAnnualAmount,
} from '../shared/allowances.js';
import { allowanceSeriesMonthEntry, validateAllowanceSeries } from '../shared/allowanceSeries.js';
import { scenarioA, scenarioD, TODAY } from './fixtures/euerScenarios.js';

const issuesFor = scenario => detectAllowanceIssues({ year: scenario.year, entries: scenario.entries, series: scenario.allowanceSeries,
  recurringExpenses: scenario.recurringExpenses, runs: scenario.runs, plans: scenario.plans });

test('Katalog liefert Rechenwege und amtliche Quellen, aber keine gesetzlichen Werte', () => {
  for (const item of ALLOWANCE_CATALOG) {
    assert.ok(item.label && item.calculation && item.hint, item.kind);
    assert.ok(item.methods.length > 0, item.kind);
    assert.ok(item.sources.length > 0 && item.sources.every(source => /^https:\/\/www\.(gesetze-im-internet|bundesfinanzministerium)\.de\//.test(source.url)), item.kind);
    assert.deepEqual(item.suggestions, [], `${item.kind}: Vorschlagswerte bleiben leer, bis Variante A/B/C entschieden ist`);
    assert.doesNotMatch(JSON.stringify(item), /\d+[,.]\d{2}\s*(€|EUR)|1\.260|210 Tage|0,38|0,30/, `${item.kind} darf keine Beträge vorgeben`);
  }
  assert.deepEqual([...EUER_ALLOWANCE_KINDS].sort(), ['business_trip_km', 'commute', 'custom', 'home_office_day', 'meals', 'work_room_flat']);
  assert.deepEqual([...INCOME_TAX_ITEM_KINDS].sort(), ['childcare', 'church_tax', 'donations', 'household_services', 'other_income_tax', 'provision']);
  assert.equal(getAllowanceDefinition('work_room_flat').methods[0], 'time_proportional');
  assert.deepEqual(getAllowanceDefinition('custom').methods, ['time_proportional', 'per_unit', 'one_time']);
  assert.ok(getAllowanceDefinition('home_office_day').excludes.includes('work_room_flat'));
  assert.equal(getAllowanceDefinition('nicht vorhanden'), null);
});

test('zeitanteilige Aufteilung: anteiliger Jahresbetrag, Restcent im letzten Monat', () => {
  const july = splitAnnualAmount(1260, 7, 12);
  assert.equal(july.total, 630);
  assert.deepEqual(july.months.map(item => item.amount), [105, 105, 105, 105, 105, 105]);
  const full = splitAnnualAmount(1000, 1, 12);
  assert.equal(full.total, 1000);
  assert.deepEqual(full.months.slice(0, 11).map(item => item.amount), Array(11).fill(83.33));
  assert.equal(full.months[11].amount, 83.37);
  const five = splitAnnualAmount(1000, 8, 12);
  assert.equal(five.total, 416.67);
  assert.equal(Math.round(five.months.reduce((sum, item) => sum + item.amount * 100, 0)), 41667);
  assert.equal(five.months.at(-1).amount, 83.35);
  const single = splitAnnualAmount(99.99, 3, 3);
  assert.deepEqual(single.months, [{ month: 3, amount: 8.33 }]);
  assert.throws(() => splitAnnualAmount(0, 1, 12), RangeError);
  assert.throws(() => splitAnnualAmount(100, 9, 3), RangeError);
});

test('Monatssumme entspricht für viele Beträge exakt dem anteiligen Jahresbetrag', () => {
  for (const annual of [0.01, 1, 7.77, 100.01, 1259.99, 1260, 4500, 12345.67]) {
    for (let from = 1; from <= 12; from += 1) {
      for (let to = from; to <= 12; to += 1) {
        const result = splitAnnualAmount(annual, from, to);
        const sum = result.months.reduce((total, item) => total + Math.round(item.amount * 100), 0);
        assert.equal(sum, Math.round(result.total * 100), `${annual} ${from}-${to}`);
        assert.equal(Math.round(result.total * 100), Math.round(Math.round(annual * 100) * (to - from + 1) / 12));
        assert.ok(result.months.every(item => item.amount >= 0));
      }
    }
  }
});

test('pro Einheit: Tage × Satz mit Jahresgrenze über mehrere Posten und Höchstbetrag', () => {
  assert.deepEqual(calculatePerUnit({ lines: [{ quantity: 12, rate: 6 }] }), { rawUnits: 12, countedUnits: 12, rawAmount: 72, amount: 72, cappedByUnits: false, cappedByAmount: false });
  const capped = calculatePerUnit({ lines: [{ quantity: 30, rate: 6 }], capUnits: 210, usedUnits: 190 });
  assert.equal(capped.countedUnits, 20);
  assert.equal(capped.amount, 120);
  assert.equal(capped.cappedByUnits, true);
  const commute = calculatePerUnit({ lines: [{ quantity: 15, multiplier: 8, rate: 0.38 }], capAmount: 50, usedAmount: 20 });
  assert.equal(commute.rawAmount, 45.6);
  assert.equal(commute.amount, 30);
  assert.equal(commute.cappedByAmount, true);
  const meals = calculatePerUnit({ lines: [{ quantity: 3, rate: 14 }, { quantity: 2, rate: 28 }] });
  assert.equal(meals.amount, 98);
  assert.throws(() => calculatePerUnit({ lines: [{ quantity: 1, rate: 1 }, { quantity: 1, rate: 1 }], capUnits: 1 }), RangeError);
  assert.throws(() => calculatePerUnit({ lines: [{ quantity: -1, rate: 1 }] }), RangeError);
});

test('offene und fällige Monatsanteile berücksichtigen gebuchte und stornierte Monate', () => {
  const series = { id: 's1', year: 2026, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer', annualAmount: 1260, fromMonth: 7, toMonth: 12, cancelledAt: null };
  const entries = [{ allowanceSeriesId: 's1', entryDate: '2026-07-31' }, { allowanceSeriesId: 's1', entryDate: '2026-08-31', status: 'voided' }];
  assert.deepEqual(openSeriesMonths(series, entries).map(item => item.month), [9, 10, 11, 12]);
  assert.deepEqual(dueSeriesMonths(series, entries, TODAY).map(item => item.date), ['2026-09-30']);
  assert.deepEqual(dueSeriesMonths(series, entries, '2026-10-31').map(item => item.month), [9, 10]);
  assert.deepEqual(openSeriesMonths({ ...series, cancelledAt: '2026-10-01' }, entries), []);
});

test('Monatsbuchung einer Reihe: Monatsende, keine USt, nachvollziehbare Notiz', () => {
  const series = { id: '11111111-1111-4111-8111-111111111111', year: 2026, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer-Jahrespauschale 2026',
    annualAmount: 1260, fromMonth: 7, toMonth: 12, details: { source: 'Mietvertrag, eigene Flächenberechnung' } };
  const entry = allowanceSeriesMonthEntry(series, 9, 105);
  assert.equal(entry.entryDate, '2026-09-30');
  assert.equal(entry.category, 'allowance');
  assert.equal(entry.vatTreatment, 'no_vat');
  assert.equal(entry.vatAmount, 0);
  assert.equal(entry.allowanceMethod, 'time_proportional');
  assert.match(entry.notes, /Jahresbetrag 1260\.00 EUR \(vom Nutzer erfasst\); Juli bis Dezember = 6 von 12 Monaten = 630\.00 EUR; dieser Monat 105\.00 EUR\./);
  assert.match(entry.notes, /Quelle: Mietvertrag/);
});

test('Eingaben einer zeitanteiligen Pauschale werden geprüft', () => {
  const valid = { year: 2026, allowanceKind: 'work_room_flat', description: 'Arbeitszimmer', annualAmount: 1260, fromMonth: 7, toMonth: 12, source: 'eigene Aufstellung' };
  assert.equal(typeof validateAllowanceSeries(valid), 'object');
  assert.match(validateAllowanceSeries({ ...valid, allowanceKind: 'home_office_day' }), /nicht zeitanteilig/);
  assert.match(validateAllowanceSeries({ ...valid, fromMonth: 9, toMonth: 3 }), /Zeitraum/);
  assert.match(validateAllowanceSeries({ ...valid, annualAmount: 10.001 }), /Jahresbetrag/);
  assert.match(validateAllowanceSeries({ ...valid, source: ' ' }), /Quelle/);
  assert.equal(validateAllowanceSeries({ ...valid, allowanceKind: 'custom' }).allowanceKind, 'custom');
});

test('ältere oder frei benannte Posten werden über die Bezeichnung zugeordnet', () => {
  assert.equal(inferAllowanceKind({ description: 'Homeoffice-Tagespauschale 2026' }), 'home_office_day');
  assert.equal(inferAllowanceKind({ description: 'Arbeitszimmer Pauschale' }), 'work_room_flat');
  assert.equal(inferAllowanceKind({ name: 'Spende Tierheim' }), 'donations');
  assert.equal(inferAllowanceKind({ description: 'Büromaterial' }), null);
  assert.equal(inferAllowanceKind({ description: 'Irgendwas', allowanceKind: 'meals' }), 'meals');
  assert.equal(formatMonthSet([7, 8, 9, 12]), 'Juli bis September, Dezember');
  assert.equal(formatMonthSet([3, 4]), 'März, April');
});

test('Szenario (d): doppelte und ausgeschlossene Pauschalen erzeugen ruhige Prüfhinweise', () => {
  const issues = issuesFor(scenarioD());
  const byType = type => issues.filter(issue => issue.type === type);
  assert.equal(byType('exclusion').length, 1);
  assert.match(byType('exclusion')[0].message, /Homeoffice-Tagespauschale und Arbeitszimmer-Jahrespauschale überschneiden sich \(Juli bis Dezember\)/);
  assert.equal(byType('duplicate').length, 1, 'ein zusammengefasster Hinweis je Art');
  assert.match(byType('duplicate')[0].message, /„Homeoffice-Pauschale 2026“ \(Jahresposten\)/);
  assert.match(byType('duplicate')[0].message, /„Homeoffice-Pauschale“ \(Fixkosten\)/);
  assert.match(byType('duplicate')[0].message, /Januar bis Dezember würde sie dadurch doppelt zählen/);
  assert.equal(byType('cap').length, 1);
  assert.match(byType('cap')[0].message, /230 Tage erfasst, Ihre eingetragene Obergrenze liegt bei 210 Tagen/);
  assert.equal(byType('income_tax_only').length, 1);
  assert.match(byType('income_tax_only')[0].message, /„Spende Tierheim“/);
  assert.ok(!issues.some(issue => issue.message.includes('Kilometerpauschale')), 'zwei Fahrten im selben Monat sind kein Doppel');
  for (const issue of issues) assert.doesNotMatch(issue.message, /!|Fehler|unzulässig|verboten/);
});

test('Steffens Fall: Homeoffice monatlich und jährlich je 105 € wird erkannt, stornierte Posten nicht', () => {
  const scenario = scenarioD();
  const monthlyAndYearly = { ...scenario, entries: scenario.entries.filter(entry => entry.description === 'Homeoffice-Pauschale 2026'), allowanceSeries: [] };
  const issues = issuesFor(monthlyAndYearly);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, 'duplicate');
  const voided = { ...monthlyAndYearly, entries: monthlyAndYearly.entries.map(entry => ({ ...entry, status: 'voided' })) };
  assert.deepEqual(issuesFor(voided), []);
  const archived = { ...monthlyAndYearly, recurringExpenses: monthlyAndYearly.recurringExpenses.map(expense => ({ ...expense, archivedAt: '2026-01-01T00:00:00Z' })) };
  assert.deepEqual(issuesFor(archived), []);
});

test('Szenario (a) ohne Konflikte: Homeoffice-Monatsposten unter der Jahresgrenze', () => {
  assert.deepEqual(issuesFor(scenarioA()), []);
});
