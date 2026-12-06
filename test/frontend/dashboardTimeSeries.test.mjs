import test from 'node:test';
import assert from 'node:assert/strict';
import {
  breakdownByCategory,
  buildAllTimeSeries,
  buildYearSeries,
  entriesToRecords,
  limitCategoryRows,
  parseResolutionPreference,
  resolveChartResolution,
} from '../../.test-dist/utils/dashboardTimeSeries.js';

const at = (iso, amount, year) => ({ date: new Date(`${iso}T00:00:00`), amount, ...(year ? { year } : {}) });

test('Auflösung folgt der Zahl der Monate: bis 36 monatlich, bis 120 quartalsweise, darüber jährlich', () => {
  assert.equal(resolveChartResolution('auto', 12), 'month');
  assert.equal(resolveChartResolution('auto', 36), 'month');
  assert.equal(resolveChartResolution('auto', 37), 'quarter');
  assert.equal(resolveChartResolution('auto', 120), 'quarter');
  assert.equal(resolveChartResolution('auto', 121), 'year');
  assert.equal(resolveChartResolution('year', 6), 'year');
  assert.equal(parseResolutionPreference('quatsch'), 'auto');
  assert.equal(parseResolutionPreference('quarter'), 'quarter');
});

test('Zwei Jahre ergeben 24 Monatspunkte mit Jahr in der Achsenbeschriftung, nicht zwei Jahressummen', () => {
  const income = [at('2025-03-10', 100), at('2026-03-12', 50), at('2026-03-20', 25)];
  const expenses = [at('2025-11-02', 40)];
  const { resolution, series } = buildAllTimeSeries([income, expenses], 'auto');
  assert.equal(resolution, 'month');
  assert.equal(series[0].length, 24);
  assert.equal(series[1].length, 24);
  assert.equal(series[0][0].key, '2025-01');
  assert.equal(series[0][2].value, 100);
  assert.equal(series[0][14].value, 75);
  assert.equal(series[1][10].value, 40);
  assert.match(series[0][2].shortLabel, /^Mär 25$/);
  assert.match(series[0][14].label, /März 2026/);
});

test('Ein einzelnes Jahr bleibt bei zwölf Monaten ohne Jahreszahl in der Kurzform', () => {
  const { series } = buildAllTimeSeries([[at('2026-06-01', 10)]], 'auto');
  assert.equal(series[0].length, 12);
  assert.equal(series[0][5].shortLabel, 'Jun');
});

test('Fünf Jahre werden quartalsweise, zwölf Jahre jährlich gebündelt; die Summe bleibt gleich', () => {
  const five = [at('2022-02-01', 10), at('2022-05-01', 20), at('2026-12-31', 5)];
  const quarterly = buildAllTimeSeries([five], 'auto');
  assert.equal(quarterly.resolution, 'quarter');
  assert.equal(quarterly.series[0].length, 20);
  assert.equal(quarterly.series[0][0].value, 10);
  assert.equal(quarterly.series[0][1].value, 20);
  assert.equal(quarterly.series[0][1].label, '2. Quartal 2022');
  assert.equal(quarterly.series[0].at(-1).value, 5);
  const twelve = [at('2015-01-05', 1), at('2026-12-31', 2)];
  const yearly = buildAllTimeSeries([twelve], 'auto');
  assert.equal(yearly.resolution, 'year');
  assert.deepEqual(yearly.series[0].map(point => point.key).slice(0, 2), ['2015', '2016']);
  assert.equal(yearly.series[0].reduce((sum, point) => sum + point.value, 0), 3);
});

test('Feste Auswahl überstimmt die Automatik', () => {
  const data = [at('2025-01-05', 10), at('2026-01-05', 20)];
  const yearly = buildAllTimeSeries([data], 'year');
  assert.deepEqual(yearly.series[0].map(point => [point.key, point.value]), [['2025', 10], ['2026', 20]]);
  const quarterly = buildAllTimeSeries([data], 'quarter');
  assert.equal(quarterly.series[0].length, 8);
});

test('Ohne Buchungen gibt es keine Punkte', () => {
  const { series } = buildAllTimeSeries([[], []], 'auto');
  assert.deepEqual(series, [[], []]);
});

test('Jahresansicht ordnet Buchungen dem EÜR-Jahr zu, den Monat bestimmt das Zahlungsdatum', () => {
  const records = [at('2026-01-08', 40, 2025), at('2026-02-01', 15), at('2025-12-30', 99)];
  const y2025 = buildYearSeries(records, 2025);
  assert.equal(y2025.length, 12);
  assert.equal(y2025[0].value, 40, 'verschobene Zahlung zählt im Zahlungsmonat des EÜR-Jahres 2025');
  assert.equal(y2025[11].value, 99);
  const y2026 = buildYearSeries(records, 2026);
  assert.equal(y2026[1].value, 15);
  assert.equal(y2026[0].value, 0);
});

test('Ausgaben- und Einnahmenreihe schließen stornierte Buchungen aus', () => {
  const entries = [
    { entryType: 'expense', entryDate: '2026-03-01', amount: 100, status: 'active' },
    { entryType: 'expense', entryDate: '2026-03-02', amount: 50, status: 'voided' },
    { entryType: 'income', entryDate: '2026-03-03', amount: 70, status: 'active' },
  ];
  assert.deepEqual(entriesToRecords(entries, 'expense').map(record => record.amount), [100]);
  assert.deepEqual(entriesToRecords(entries, 'income').map(record => record.amount), [70]);
});

test('Kategorien: Summen, Anteile, Sortierung und Zeitraum', () => {
  const labels = { office: 'Bürobedarf', software: 'Software', other_expense: 'Sonstige' };
  const entries = [
    { entryType: 'expense', category: 'office', entryDate: '2026-03-01', amount: 30 },
    { entryType: 'expense', category: 'office', entryDate: '2026-04-01', amount: 20 },
    { entryType: 'expense', category: 'software', entryDate: '2026-04-02', amount: 50 },
    { entryType: 'expense', category: 'software', entryDate: '2025-04-02', amount: 999 },
    { entryType: 'expense', category: 'software', entryDate: '2026-05-02', amount: 7, status: 'voided' },
    { entryType: 'expense', entryDate: '2026-06-02', amount: 10 },
    { entryType: 'income', category: 'other_income', entryDate: '2026-06-02', amount: 500 },
  ];
  const year = breakdownByCategory(entries, { entryType: 'expense', year: 2026, labels });
  assert.equal(year.total, 110);
  assert.equal(year.count, 4);
  assert.deepEqual(year.rows.map(row => [row.label, row.amount]), [['Bürobedarf', 50], ['Software', 50], ['Sonstige', 10]]);
  assert.ok(Math.abs(year.rows.reduce((sum, row) => sum + row.share, 0) - 1) < 1e-9);
  const month = breakdownByCategory(entries, { entryType: 'expense', year: 2026, month: '2026-04', labels });
  assert.equal(month.total, 70);
  const all = breakdownByCategory(entries, { entryType: 'expense', year: 'all', labels });
  assert.equal(all.total, 1109);
  assert.equal(breakdownByCategory(entries, { entryType: 'income', year: 2025, labels }).rows.length, 0);
});

test('Kategorien folgen dem EÜR-Jahr, wenn es vom Zahlungsjahr abweicht', () => {
  const entries = [{ entryType: 'expense', category: 'rent', entryDate: '2026-01-08', euerYear: 2025, amount: 40 }];
  assert.equal(breakdownByCategory(entries, { entryType: 'expense', year: 2025, labels: {} }).total, 40);
  assert.equal(breakdownByCategory(entries, { entryType: 'expense', year: 2026, labels: {} }).total, 0);
});

test('Lange Kategorielisten werden zu „Weitere“ gekürzt, ohne Summe oder Anteil zu verlieren', () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({ key: `k${index}`, label: `K${index}`, amount: 80 - index * 10, share: (80 - index * 10) / 360, count: 1 }));
  const limited = limitCategoryRows(rows, 5);
  assert.equal(limited.length, 5);
  assert.equal(limited.at(-1).label, 'Weitere');
  assert.equal(limited.reduce((sum, row) => sum + row.amount, 0), rows.reduce((sum, row) => sum + row.amount, 0));
  assert.equal(limitCategoryRows(rows.slice(0, 5), 5).length, 5);
});

test('Einnahmen und Ausgaben für den gesamten Zeitraum teilen Achse und Summe', async () => {
  const { buildAllIncomeExpensePoints } = await import('../../.test-dist/utils/dashboardTimeSeries.js');
  const entries = [
    { entryType: 'income', entryDate: '2024-02-01', amount: 100 },
    { entryType: 'expense', entryDate: '2026-12-30', amount: 40, euerYear: 2027 },
    { entryType: 'expense', entryDate: '2025-05-01', amount: 10, status: 'voided' },
  ];
  const result = buildAllIncomeExpensePoints(entries, 'auto');
  assert.equal(result.resolution, 'quarter');
  assert.equal(result.points.length, 16);
  assert.equal(result.points.reduce((sum, point) => sum + point.income, 0), 100);
  assert.equal(result.points.reduce((sum, point) => sum + point.expenses, 0), 40);
  const yearly = buildAllIncomeExpensePoints(entries, 'year');
  assert.deepEqual(yearly.points.at(-1), { key: '2027', label: '2027', shortLabel: '2027', income: 0, expenses: 40 });
});

test('Rechnungszahlungen zählen als Betriebseinnahmen, andere Einnahmen nach ihrer Kategorie', () => {
  const entries = [
    { entryType: 'income', sourceType: 'invoice_payment', category: 'other_income', entryDate: '2026-02-01', amount: 100 },
    { entryType: 'income', sourceType: 'invoice_payment', category: 'operating_income', entryDate: '2026-03-01', amount: 50 },
    { entryType: 'income', sourceType: 'manual', category: 'other_income', entryDate: '2026-03-02', amount: 25 },
  ];
  const result = breakdownByCategory(entries, { entryType: 'income', year: 2026, labels: { operating_income: 'Rechnungen', other_income: 'Sonstige' } });
  assert.deepEqual(result.rows.map(row => [row.label, row.amount, row.count]), [['Rechnungen', 150, 2], ['Sonstige', 25, 1]]);
});
