import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerDirectory, planImport, reportRows, summariseImport, toPastTense } from '../utils/importPlanner.js';

const context = (overrides = {}) => ({
  entityLabel: 'Schüler',
  workLabel: 'Unterricht',
  today: '2026-09-22',
  customers: [],
  jobs: [],
  quotes: [],
  euerEntries: [],
  invoices: [],
  ...overrides,
});

// Die Beispieldaten aus der Nachhilfe-Tabelle: Datum, Schüler, Stunden, Preis pro Stunde.
const lessonRows = () => [
  { _rowNumber: 2, entryDate: '2021-09-15', customerName: 'Anna', quantity: 1, unitPrice: 5, entryType: 'income', taxRate: 0 },
  { _rowNumber: 3, entryDate: '2021-10-10', customerName: 'Anna', quantity: 1, unitPrice: 10, entryType: 'income', taxRate: 0 },
  { _rowNumber: 4, entryDate: '2021-10-21', customerName: 'Anna', quantity: 1, unitPrice: 10, entryType: 'income', taxRate: 0 },
  { _rowNumber: 5, entryDate: '2021-10-31', customerName: 'Anna', quantity: 1, unitPrice: 10, entryType: 'income', taxRate: 0 },
  { _rowNumber: 6, entryDate: '2021-11-11', customerName: 'Anna', quantity: 1, unitPrice: 10, entryType: 'income', taxRate: 0 },
];

test('Unterrichtsstunden werden als Einnahmen mit neuem Schüler und Monatssummen geplant', () => {
  const plan = planImport('euerEntries', lessonRows(), context(), { createMissingCustomers: true });
  const summary = summariseImport(plan, 5);
  assert.equal(summary.errors, 0);
  assert.equal(summary.valid, 5);
  assert.equal(plan.newCustomers.length, 1, 'Anna wird genau einmal angelegt');
  assert.equal(plan.newCustomers[0].name, 'Anna');
  assert.equal(plan.entries[0].status, 'valid', 'ein neu angelegter Schüler ist eine Information, keine Warnung');
  assert.match(plan.entries[0].message, /wird neu angelegt/);
  assert.ok(plan.entries.every(item => item.data.kind === 'manual' && item.data.entryType === 'income' && item.data.customerKey));
  assert.equal(plan.entries[0].data.amount, 5);
  assert.match(plan.entries[0].data.description, /Einnahme Anna \(1 × 5,00 €\)/);
  assert.deepEqual(plan.totals.byMonth.map(bucket => [bucket.month, bucket.income]), [['2021-09', 5], ['2021-10', 30], ['2021-11', 10]]);
  assert.equal(plan.totals.income, 45);
});

test('Ohne „Fehlende anlegen“ bleibt die Einnahme ohne Zuordnung, aber nicht fehlerhaft', () => {
  const plan = planImport('euerEntries', lessonRows().slice(0, 1), context(), {});
  assert.equal(plan.entries[0].status, 'warning');
  assert.match(plan.entries[0].message, /nicht gefunden – die Einnahme wird ohne Zuordnung gebucht/);
  assert.equal(plan.newCustomers.length, 0);
});

test('Einnahmen werden einer offenen Rechnung zugeordnet statt doppelt gezählt', () => {
  const customers = [{ id: 'c-anna', customerNumber: '1001', name: 'Anna Müller', email: '' }];
  const invoices = [{ id: 'i-1', invoiceNumber: 'RE-2021-001', customerId: 'c-anna', customerName: 'Anna Müller', issueDate: '2021-10-01', status: 'sent', total: 10, taxAmount: 0 }];
  const plan = planImport('euerEntries', lessonRows(), context({ customers, invoices }), {});
  const payment = plan.entries.find(item => item.data?.kind === 'payment');
  assert.equal(payment.rowNumbers[0], 3, 'die erste passende Einnahme nach dem Rechnungsdatum bezahlt die Rechnung');
  assert.equal(payment.data.invoiceId, 'i-1');
  assert.equal(payment.status, 'warning', 'automatische Zuordnung wird zur Prüfung markiert');
  assert.match(payment.message, /Namensteil|Kunde und Betrag/);
  assert.equal(plan.entries.filter(item => item.data?.kind === 'manual').length, 4);
  assert.equal(plan.totals.invoicePayments, 10);
  assert.equal(plan.totals.income, 35);
});

test('Erneuter Import derselben Datei erkennt jede Zeile als vorhanden', () => {
  const customers = [{ id: 'c-anna', customerNumber: '1001', name: 'Anna', email: '' }];
  const first = planImport('euerEntries', lessonRows(), context({ customers }), {});
  const imported = first.entries.map((item, index) => ({ id: `e-${index}`, sourceType: 'manual', status: 'active', ...item.data }));
  const second = planImport('euerEntries', lessonRows(), context({ customers, euerEntries: imported }), {});
  assert.ok(second.entries.every(item => item.status === 'duplicate'));
});

test('Gleiche Buchungen in der Datei werden gezählt und nur der fehlende Rest übernommen', () => {
  const row = { entryDate: '2025-01-05', description: 'Parken', amount: 3.5, entryType: 'expense', taxRate: 19 };
  const plan = planImport('euerEntries', [{ ...row, _rowNumber: 2 }, { ...row, _rowNumber: 3 }], context({
    euerEntries: [{ id: 'x', sourceType: 'manual', status: 'active', entryType: 'expense', entryDate: '2025-01-05', description: 'Parken', amount: 3.5 }],
  }), {});
  assert.deepEqual(plan.entries.map(item => item.status), ['duplicate', 'warning']);
});

test('Vorzeichen, Einnahmen-/Ausgabenspalten und fehlende Art', () => {
  const signed = planImport('euerEntries', [
    { _rowNumber: 2, entryDate: '2025-02-01', description: 'Kunde zahlt', amount: '120,00' },
    { _rowNumber: 3, entryDate: '2025-02-02', description: 'Druckerpapier', amount: '-19,99', category: 'Büromaterial', taxRate: 19 },
  ], context(), {});
  assert.deepEqual(signed.entries.map(item => [item.data.entryType, item.data.amount, item.data.category]), [['income', 120, 'other_income'], ['expense', 19.99, 'office']]);

  const columns = planImport('euerEntries', [
    { _rowNumber: 2, entryDate: '2025-02-01', description: 'Honorar', incomeAmount: '200' },
    { _rowNumber: 3, entryDate: '2025-02-02', description: 'Bahn', expenseAmount: '45,50', category: 'Fahrtkosten' },
  ], context(), {});
  assert.deepEqual(columns.entries.map(item => [item.data.entryType, item.data.amount, item.data.category]), [['income', 200, 'other_income'], ['expense', 45.5, 'travel']]);

  const unclear = planImport('euerEntries', [{ _rowNumber: 2, entryDate: '2025-02-01', description: 'Etwas', amount: '10' }], context(), {});
  assert.equal(unclear.entries[0].status, 'error');
  assert.match(unclear.entries[0].message, /Einnahme oder Ausgabe/);
});

test('Namensteile ordnen nur ganze Wörter und eindeutig zu', () => {
  const directory = createCustomerDirectory([
    { id: '1', name: 'Johanna Schmidt' },
    { id: '2', name: 'Anna Müller' },
    { id: '3', name: 'Paul Meier' },
    { id: '4', name: 'Paula Meier' },
  ]);
  assert.equal(directory.resolve({ customerName: 'Anna' }, 2).customer.id, '2');
  assert.equal(directory.resolve({ customerName: 'Mueller, Anna' }, 2).customer.id, '2', 'Reihenfolge und Umlautschreibweise spielen keine Rolle');
  assert.equal(directory.resolve({ customerName: 'Meier' }, 2).ambiguous, 2);
  assert.ok(directory.resolve({ customerName: 'Hanna' }, 2).notFound);
});

test('Kunden-Aktualisierung ändert nur zugeordnete Felder', () => {
  const customers = [{ id: 'c1', customerNumber: '1001', name: 'Anna Müller', email: 'anna@example.org', address: 'Weg 1', city: 'Köln', postalCode: '50667', phone: '' }];
  const plan = planImport('customers', [
    { _rowNumber: 2, customerNumber: '1001', name: 'Anna Müller', phone: '0221 123' },
    { _rowNumber: 3, customerNumber: '1001', name: 'Anna Müller' },
  ], context({ customers }), { duplicateMode: 'update' });
  assert.equal(plan.entries[0].status, 'update');
  assert.deepEqual(plan.entries[0].data, { phone: '0221 123' });
  assert.match(plan.entries[0].message, /Telefon/);
  assert.equal(plan.entries.length, 1, 'identische Wiederholung wird zur ersten Zeile zusammengefasst');
  assert.deepEqual(plan.entries[0].rowNumbers, [2, 3]);

  const unchanged = planImport('customers', [{ _rowNumber: 2, customerNumber: '1001', name: 'Anna Müller', email: 'anna@example.org' }], context({ customers }), { duplicateMode: 'update' });
  assert.equal(unchanged.entries[0].status, 'duplicate');
  assert.match(unchanged.entries[0].message, /bereits aktuell/);
});

test('Unterricht: Titel-Vorgabe, neue Schüler, Dublettenschutz und Serien', () => {
  const rows = [
    { _rowNumber: 2, date: '2021-09-15', customerName: 'Anna', hoursWorked: 1, hourlyRate: 5, status: 'abgerechnet' },
    { _rowNumber: 3, date: '2021-10-10', customerName: 'Anna', hoursWorked: 1, hourlyRate: 10, status: 'abgerechnet' },
  ];
  const plan = planImport('jobs', rows, context(), { createMissingCustomers: true });
  assert.ok(plan.entries.every(item => item.status === 'valid'), 'Titel-Vorgabe und neuer Schüler sind Informationen');
  assert.match(plan.entries[0].message, /Titel wird als „Unterricht“ übernommen/);
  assert.equal(plan.entries[0].data.title, 'Unterricht');
  assert.equal(plan.entries[0].data.status, 'invoiced');
  assert.equal(plan.newCustomers.length, 1);

  const existing = context({
    customers: [{ id: 'c-anna', name: 'Anna' }],
    jobs: [{ id: 'j1', customerId: 'c-anna', date: '2021-09-15', startTime: null, title: 'Unterricht' }],
  });
  const again = planImport('jobs', rows.map(row => ({ ...row, title: 'Unterricht' })), existing, {});
  assert.deepEqual(again.entries.map(item => item.status), ['duplicate', 'valid']);

  const series = planImport('jobs', [{ _rowNumber: 2, date: '2025-09-02', customerName: 'Anna', title: 'Mathe', startTime: '16:00', repeat: 'wöchentlich', repeatUntil: '30.09.2025', status: 'geplant' }], context({ customers: [{ id: 'c-anna', name: 'Anna' }] }), {});
  assert.equal(series.entries[0].status, 'valid');
  assert.deepEqual(series.entries[0].data.occurrenceDates, ['2025-09-02', '2025-09-09', '2025-09-16', '2025-09-23', '2025-09-30']);
  assert.match(series.entries[0].message, /Serie mit 5 Terminen/);

  const counted = planImport('jobs', [{ _rowNumber: 2, date: '2025-09-02', customerName: 'Anna', title: 'Mathe', repeat: '14-tägig', repeatCount: 3, status: 'geplant' }], context({ customers: [{ id: 'c-anna', name: 'Anna' }] }), {});
  assert.deepEqual(counted.entries[0].data.occurrenceDates, ['2025-09-02', '2025-09-16', '2025-09-30']);
});

test('Übernommene Rechnungen: Sammelposition, Zahlung, Teilzahlung und Prüfungen', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller' }];
  const plan = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: '2024-17', issueDate: '2024-03-01', customerName: 'Anna Müller', total: '100,00', taxRate: 19, paidDate: '2024-03-10' },
    { _rowNumber: 3, invoiceNumber: '2024-18', issueDate: '2024-03-02', customerName: 'Anna Müller', total: '50', taxRate: 0, paidAmount: 20, paidDate: '2024-03-20' },
    { _rowNumber: 4, invoiceNumber: '2024-19', issueDate: '2024-03-03', customerName: 'Anna Müller', total: '30', status: 'bezahlt' },
    { _rowNumber: 5, invoiceNumber: 'RE-1', issueDate: '2024-03-04', customerName: 'Anna Müller', total: '10' },
    { _rowNumber: 6, invoiceNumber: '2024-20', issueDate: '2024-03-05', customerName: 'Anna Müller', netto: '100', taxRate: 19, total: '120' },
  ], context({ customers, invoices: [{ id: 'x', invoiceNumber: 'RE-1', total: 10, status: 'sent' }] }), {});
  const [paid, partial, paidWithoutDate, duplicate, mismatch] = plan.entries;
  assert.equal(paid.status, 'valid');
  assert.equal(paid.data.total, 100);
  assert.equal(paid.data.taxAmount, 15.97);
  assert.equal(paid.data.items[0].unitPrice, 84.03);
  assert.equal(paid.data.status, 'paid');
  assert.deepEqual(paid.data.payment, { entryDate: '2024-03-10', amount: 100, taxRate: 19 });
  assert.equal(partial.data.status, 'overdue');
  assert.equal(partial.data.payment.amount, 20);
  assert.match(partial.message, /Teilzahlung 20,00 €/);
  assert.equal(paidWithoutDate.status, 'warning');
  assert.equal(paidWithoutDate.data.status, 'paid');
  assert.deepEqual(paidWithoutDate.data.payment, { entryDate: '2024-03-03', amount: 30, taxRate: 0 });
  assert.match(paidWithoutDate.message, /als Zahlungseingang gilt das Rechnungsdatum 03\.03\.2024/);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(mismatch.status, 'error');
  assert.equal(plan.totals.invoiced, 180);
  assert.equal(plan.totals.invoicePayments, 150);
  assert.equal(plan.totals.openAmount, 30);
});

test('Übernommene Bezahlt-Angaben ohne Zahlungsdatum zählen mit dem Rechnungsdatum als Zahlung (D-2)', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller' }];
  for (const paymentFields of [{ status: 'bezahlt' }, { paidAmount: '0,01' }]) {
    const plan = planImport('invoices', [{
      invoiceNumber: 'ALT-CENT', issueDate: '2025-12-31', customerName: 'Anna Müller',
      total: '0,01', taxRate: 0, ...paymentFields,
    }], context({ customers }), {});
    const imported = plan.entries[0];
    assert.equal(imported.status, 'warning');
    assert.equal(imported.data.status, 'paid');
    assert.equal(imported.data.total, 0.01);
    assert.deepEqual(imported.data.payment, { entryDate: '2025-12-31', amount: 0.01, taxRate: 0 });
    assert.match(imported.message, /Zahlungsdatum fehlt – als Zahlungseingang gilt das Rechnungsdatum 31\.12\.2025\. Bitte prüfen, für die EÜR zählt der tatsächliche Zahlungstag/);
    assert.equal(plan.totals.invoicePayments, 0.01);
    assert.equal(plan.totals.openAmount, 0);
    assert.deepEqual(plan.totals.byMonth.map(bucket => [bucket.month, bucket.invoicePayments]), [['2025-12', 0.01]]);
  }
});

test('Teilzahlung ohne Zahlungsdatum wird nicht mit falschem offenen Betrag übernommen', () => {
  const plan = planImport('invoices', [{
    _rowNumber: 2, invoiceNumber: 'ALT-TEIL', issueDate: '2025-12-31', customerName: 'Anna Müller',
    total: '100,00', taxRate: 0, paidAmount: '40,00',
  }], context({ customers: [{ id: 'c1', name: 'Anna Müller' }] }), {});
  const imported = plan.entries[0];
  assert.equal(imported.status, 'error');
  assert.match(imported.message, /Für eine Teilzahlung fehlt das Zahlungsdatum/);
  assert.equal(imported.data, null);
  assert.equal(plan.totals.invoiced, 0);
  assert.equal(plan.totals.invoicePayments, 0);
  assert.equal(plan.totals.openAmount, 0);
});

test('Übernommene Centzahlung behält ihr explizites Zahlungsdatum im Folgejahr', () => {
  const plan = planImport('invoices', [{
    invoiceNumber: 'ALT-CENT', issueDate: '2025-12-31', customerName: 'Anna Müller',
    total: '0,01', taxRate: 0, status: 'bezahlt', paidAmount: '0,01', paidDate: '2026-01-02',
  }], context({ customers: [{ id: 'c1', name: 'Anna Müller' }] }), {});
  const imported = plan.entries[0];
  assert.equal(imported.status, 'valid');
  assert.equal(imported.data.status, 'paid');
  assert.deepEqual(imported.data.payment, { entryDate: '2026-01-02', amount: 0.01, taxRate: 0 });
  assert.doesNotMatch(imported.message, /Zahlungsdatum fehlt/);
  assert.equal(plan.totals.invoicePayments, 0.01);
  assert.equal(plan.totals.openAmount, 0);
  assert.deepEqual(plan.totals.byMonth.map(bucket => [bucket.month, bucket.invoicePayments]), [['2025-12', 0], ['2026-01', 0.01]]);
});

test('Zahlungsimport bleibt kompatibel und verhindert Überzahlungen', () => {
  const invoices = [{ id: '11111111-1111-4111-8111-111111111111', invoiceNumber: 'RE-2025-001', customerId: 'c1', customerName: 'Anna', issueDate: '2025-01-01', status: 'sent', total: 100, taxAmount: 0 }];
  const plan = planImport('invoicePayments', [
    { _rowNumber: 2, invoiceNumber: 'RE-2025-001', entryDate: '10.01.2025', amount: '60,00' },
    { _rowNumber: 3, invoiceNumber: 'RE-2025-001', entryDate: '11.01.2025', amount: '50,00' },
  ], context({ invoices }), {});
  assert.deepEqual(plan.entries.map(item => item.status), ['valid', 'error']);
  assert.match(plan.entries[1].message, /offenen Betrag von 40,00 €/);
});

test('Erneut importierte Zahlungen werden unabhängig von Notizen als vorhanden erkannt', () => {
  const invoiceId = '11111111-1111-4111-8111-111111111111';
  const invoices = [{ id: invoiceId, invoiceNumber: 'RE-2025-001', customerId: 'c1', customerName: 'Anna', issueDate: '2025-01-01', status: 'sent', total: 100, taxAmount: 0 }];
  const euerEntries = [{ id: 'p1', sourceType: 'invoice_payment', sourceId: invoiceId, entryType: 'income', entryDate: '2025-01-10', amount: 60, notes: 'Datenübernahme: zahlungen.csv, Zeile 2', status: 'active' }];
  const plan = planImport('invoicePayments', [
    { _rowNumber: 2, invoiceNumber: 'RE-2025-001', entryDate: '10.01.2025', amount: '60,00' },
    { _rowNumber: 3, invoiceNumber: 'RE-2025-001', entryDate: '20.01.2025', amount: '40,00' },
  ], context({ invoices, euerEntries }), {});
  assert.deepEqual(plan.entries.map(item => item.status), ['duplicate', 'valid']);
});

test('Reportwerte zeigen die normalisierten bzw. gemappten Daten für alle Importkategorien', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller', email: 'anna@example.org', city: 'Köln' }];
  const invoices = [{ id: 'i1', invoiceNumber: 'RE-1', customerId: 'c1', customerName: 'Anna Müller', issueDate: '2025-01-01', status: 'sent', total: 100, taxAmount: 0 }];
  const cases = [
    ['customers', { name: 'Berta', city: 'Bonn', email: 'berta@example.org', customerType: 'company' }, {}, ['name', 'city', 'email', 'type']],
    ['jobs', { date: '2025-02-01', title: 'Beratung', customerName: 'Anna Müller', hoursWorked: 2, hourlyRate: 45 }, { customers }, ['date', 'title', 'customer', 'hours', 'rate']],
    ['quotes', { quoteNumber: 'AN-1', issueDate: '2025-02-01', customerName: 'Anna Müller', items: [{ description: 'Leistung', quantity: 1, unitPrice: 50, taxRate: 0 }] }, { customers }, ['number', 'date', 'customer', 'amount', 'itemCount']],
    ['positions', { name: 'Beratung', unitPrice: 50, taxRate: 19, unit: 'Stunde', isDefault: true }, {}, ['name', 'price', 'taxRate', 'unit', 'isDefault']],
    ['hourlyRates', { name: 'Einzelstunde', rate: 26, taxRate: 0 }, {}, ['name', 'price', 'taxRate']],
    ['materials', { name: 'Papier', unitPrice: 4.5, taxRate: 19, unit: 'Packung' }, {}, ['name', 'price', 'taxRate', 'unit']],
    ['euerEntries', { entryDate: '2025-02-01', entryType: 'expense', amount: 12.5, description: 'Büromaterial' }, {}, ['date', 'type', 'amount', 'description']],
    ['invoicePayments', { invoiceNumber: 'RE-1', entryDate: '2025-02-02', amount: 25 }, { invoices }, ['date', 'amount', 'invoice']],
    ['invoices', { invoiceNumber: 'ALT-1', issueDate: '2025-02-03', customerName: 'Anna Müller', total: 50, taxRate: 0 }, { customers }, ['number', 'date', 'customer', 'amount', 'itemCount']],
  ];
  for (const [resource, row, extra, expectedKeys] of cases) {
    const plan = planImport(resource, [{ _rowNumber: 2, ...row }], context(extra), { createMissingCustomers: resource === 'invoices' });
    const report = reportRows(plan)[0];
    for (const key of expectedKeys) assert.ok(report.values[key] !== undefined, `${resource}: ${key} fehlt`);
  }
  const position = reportRows(planImport('positions', [{ _rowNumber: 2, name: 'Einzelstunde', unitPrice: 26, taxRate: 19 }], context({ positionTemplates: [{ id: 'p1', name: 'Einzelstunde', unitPrice: 26 }] })))[0];
  assert.equal(position.conflict.kind, 'existing');
  assert.match(position.conflict.label, /Einzelstunde 26,00 €/);
  const repeated = reportRows(planImport('materials', [
    { _rowNumber: 2, name: 'Papier', unitPrice: 4 }, { _rowNumber: 4, name: 'Papier', unitPrice: 4 },
  ], context()))[1];
  assert.deepEqual(repeated.conflict, { kind: 'file', rowNumber: 2, label: 'doppelt in Datei, Zeile 2' });
});

test('Importplan übernimmt die Spalte „Stundensatz“ in den Preis von Stundensätzen und Positionsvorlagen', () => {
  const hourlyRate = planImport('hourlyRates', [{ _rowNumber: 2, Bezeichnung: 'Einzelunterricht', Stundensatz: '42,50' }], context());
  assert.equal(hourlyRate.entries[0].status, 'valid');
  assert.equal(hourlyRate.entries[0].data.name, 'Einzelunterricht');
  assert.equal(hourlyRate.entries[0].data.rate, 42.5);

  const position = planImport('positions', [{ _rowNumber: 2, Bezeichnung: 'Einzelunterricht', Stundensatz: '42,50' }], context());
  assert.equal(position.entries[0].status, 'valid');
  assert.equal(position.entries[0].data.name, 'Einzelunterricht');
  assert.equal(position.entries[0].data.unitPrice, 42.5);
  assert.equal(position.entries[0].data.unit, 'Stunde');
});

test('Rechnungsimport plant Kurse aus Stundenpositionen und ordnet nur eindeutige offene Kurse zu', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller' }];
  const jobs = [
    { id: 'j1', customerId: 'c1', title: 'Unterricht Mathe', date: '2025-02-03', status: 'completed' },
    { id: 'j2', customerId: 'c1', title: 'Abgerechnet', date: '2025-02-03', status: 'invoiced' },
    { id: 'j3', customerId: 'c1', title: 'Mehrdeutig', date: '2025-02-03', status: 'completed' },
    { id: 'j4', customerId: 'c1', title: 'Mehrdeutig', date: '2025-02-03', status: 'draft' },
  ];
  const plan = planImport('invoices', [{ _rowNumber: 2, invoiceNumber: 'ALT-1', issueDate: '2025-02-03', serviceDate: '2025-02-04', customerName: 'Anna Müller', taxRate: 0, items: [
    { description: 'Unterricht Mathe', quantity: 2, unitPrice: 45, unit: 'Std.' },
    { description: 'Material', quantity: 1, unitPrice: 8, unit: 'Pauschale' },
  ] }], context({ customers, jobs }), { createInvoiceCourses: true });
  assert.deepEqual(plan.courseSummary, { created: 1, assigned: 1 }, 'gleicher Kundenkurs wird auch bei abweichendem Datum zugeordnet');
  assert.equal(plan.entries[0].data.courseActions[0].date, '2025-02-04');
  assert.equal(plan.entries[0].data.courseActions[0].hoursWorked, 2);
  assert.equal(plan.entries[0].data.courseActions[0].hourlyRate, 45);

  const exact = planImport('invoices', [{ _rowNumber: 2, invoiceNumber: 'ALT-2', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, items: [
    { description: 'Unterricht Mathe', quantity: 2, unitPrice: 45, unit: 'h' },
    { description: 'Abgerechnet', quantity: 1, unitPrice: 20 },
    { description: 'Mehrdeutig', quantity: 1, unitPrice: 20 },
  ] }], context({ customers, jobs }), { createInvoiceCourses: true });
  assert.deepEqual(exact.entries[0].data.courseActions.map(action => action.action), ['assign', 'create', 'create']);
  assert.deepEqual(exact.courseSummary, { created: 2, assigned: 1 });
});

test('Kursname-Spalte steuert Kursnamen, leerer Wert fällt auf Position zurück, bestehende Kurse werden zugeordnet', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller' }];
  const rows = [
    { _rowNumber: 2, invoiceNumber: 'ALT-KURS', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Position A', courseName: '  Mathe  ', itemQuantity: 1, itemUnitPrice: 20 },
    { _rowNumber: 3, invoiceNumber: 'ALT-KURS', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Position B', courseName: 'mathe', itemQuantity: 1, itemUnitPrice: 20 },
    { _rowNumber: 4, invoiceNumber: 'ALT-KURS', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Fallback', courseName: '', itemQuantity: 1, itemUnitPrice: 20 },
  ];
  const selected = planImport('invoices', rows, context({ customers }), { createInvoiceCourses: true });
  assert.deepEqual(selected.entries[0].data.courseActions.map(action => action.title), ['Mathe', 'mathe', 'Fallback']);
  assert.deepEqual(selected.entries[0].data.courseActions.map(action => action.description), ['Position A', 'Position B', 'Fallback']);
  assert.deepEqual(selected.courseSummary, { created: 3, assigned: 0 });
  const again = planImport('invoices', rows, context({ customers }), { createInvoiceCourses: true });
  assert.deepEqual(again.entries[0].data.courseActions, selected.entries[0].data.courseActions, 'gleiche Eingabe ergibt dieselbe Planung');
  const withoutColumn = planImport('invoices', rows.map(({ courseName: _ignored, ...row }) => row), context({ customers }), { createInvoiceCourses: true });
  assert.deepEqual(withoutColumn.entries[0].data.courseActions.map(action => action.title), ['Position A', 'Position B', 'Fallback']);

  const existing = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-BESTAND', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Andere Position', courseName: '  MATHE  ', itemQuantity: 1, itemUnitPrice: 20 },
  ], context({ customers, jobs: [{ id: 'j1', customerId: 'c1', title: 'Mathe', date: '2025-02-03', status: 'completed' }] }), { createInvoiceCourses: true });
  assert.equal(existing.entries[0].data.courseActions[0].action, 'assign');
  assert.equal(existing.entries[0].data.courseActions[0].jobId, 'j1');
});

test('Nachschritt ordnet gleichnamigen manuellen Kurs desselben Kunden auch bei abweichendem Datum zu', () => {
  const plan = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-MANUELL', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Position A', courseName: '  Mathe  ', itemQuantity: 1, itemUnitPrice: 20 },
  ], context({
    customers: [{ id: 'c1', name: 'Anna Müller' }],
    jobs: [{ id: 'j-manual', customerId: 'c1', title: 'mathe', date: '2025-01-31', status: 'completed' }],
  }), { createInvoiceCourses: true });

  assert.equal(plan.entries[0].data.courseActions[0].action, 'assign');
  assert.equal(plan.entries[0].data.courseActions[0].jobId, 'j-manual');
});

test('erneuter Import derselben Altrechnung plant keine Kursanlage', () => {
  const plan = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'ALT-REIMPORT', issueDate: '2025-02-03', customerName: 'Anna Müller', taxRate: 0, itemDescription: 'Position A', courseName: 'Mathe', itemQuantity: 1, itemUnitPrice: 20 },
  ], context({
    customers: [{ id: 'c1', name: 'Anna Müller' }],
    invoices: [{ id: 'i-existing', invoiceNumber: 'ALT-REIMPORT', customerId: 'c1', customerName: 'Anna Müller', issueDate: '2025-02-03', status: 'sent', total: 20, taxAmount: 0 }],
  }), { createInvoiceCourses: true });

  assert.equal(plan.entries[0].status, 'duplicate');
  assert.equal(plan.entries[0].data, null);
  assert.deepEqual(plan.courseSummary, { created: 0, assigned: 0 });
});

// ---------------------------------------------------------------------------
// Regressionen aus der Importprüfung (FIX-2)
// ---------------------------------------------------------------------------

test('D-1: Rechnungsnummern mit verschiedenen Sonderzeichen bleiben getrennte Rechnungen', () => {
  const customers = [{ id: 'c1', name: 'Anna Muster' }, { id: 'c2', name: 'Bernd Beispiel' }];
  const plan = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-1', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '119,00', taxRate: 19 },
    { _rowNumber: 3, invoiceNumber: 'R/1', issueDate: '2026-03-05', customerName: 'Bernd Beispiel', total: '50,00', taxRate: 0 },
  ], context({ customers }), {});
  assert.equal(plan.entries.length, 2, 'R-1 und R/1 sind zwei Rechnungen');
  assert.deepEqual(plan.entries.map(item => item.rowNumbers), [[2], [3]]);
  assert.ok(plan.entries.every(item => item.status === 'valid'));
  assert.equal(plan.entries[0].data.total, 119);
  assert.equal(plan.entries[1].data.total, 50);

  const caseInsensitive = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: ' R-1', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '10', taxRate: 0 },
  ], context({ customers, invoices: [{ id: 'x', invoiceNumber: 'r-1', total: 10, status: 'sent' }] }), {});
  assert.equal(caseInsensitive.entries[0].status, 'duplicate', 'Groß-/Kleinschreibung und Leerraum zählen nicht');

  const existing = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-1', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '10', taxRate: 0 },
    { _rowNumber: 3, invoiceNumber: 'R/1', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '10', taxRate: 0 },
  ], context({ customers, invoices: [{ id: 'x', invoiceNumber: 'R/1', total: 10, status: 'sent' }] }), {});
  assert.deepEqual(existing.entries.map(item => item.status), ['valid', 'duplicate'], 'bestehende R/1 sperrt R-1 nicht');
});

test('D-1: Gleiche Rechnungsnummer mit unterschiedlichen Kunden oder Daten ist ein Fehler', () => {
  const customers = [{ id: 'c1', name: 'Anna Muster' }, { id: 'c2', name: 'Bernd Beispiel' }];
  const differentCustomers = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-1', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '119,00', taxRate: 19 },
    { _rowNumber: 5, invoiceNumber: 'R-1', issueDate: '2026-03-01', customerName: 'Bernd Beispiel', total: '50,00', taxRate: 0 },
  ], context({ customers }), {});
  assert.equal(differentCustomers.entries.length, 2, 'ein Fehlereintrag je Dateizeile');
  assert.deepEqual(differentCustomers.entries.map(item => item.rowNumbers), [[2], [5]]);
  assert.equal(differentCustomers.entries[0].status, 'error');
  assert.match(differentCustomers.entries[0].message, /Rechnung R-1 steht in den Zeilen 2 und 5 mit unterschiedlichen Kunden/);

  const differentDates = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-2', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '10', taxRate: 0 },
    { _rowNumber: 3, invoiceNumber: 'R-2', issueDate: '2026-04-01', customerName: 'Anna Muster', total: '10', taxRate: 0 },
  ], context({ customers }), {});
  assert.equal(differentDates.entries[0].status, 'error');
  assert.match(differentDates.entries[0].message, /Rechnung R-2 steht in den Zeilen 2 und 3 mit unterschiedlichen Daten/);

  const sameInvoice = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-3', issueDate: '2026-03-01', customerName: 'Anna Muster', itemDescription: 'A', itemQuantity: 1, itemUnitPrice: 10, taxRate: 0 },
    { _rowNumber: 3, invoiceNumber: 'R-3', issueDate: '2026-03-01', customerName: 'Anna Muster', itemDescription: 'B', itemQuantity: 1, itemUnitPrice: 20, taxRate: 0 },
  ], context({ customers }), {});
  assert.equal(sameInvoice.entries.length, 1);
  assert.notEqual(sameInvoice.entries[0].status, 'error', sameInvoice.entries[0].message);
  assert.equal(sameInvoice.entries[0].data.total, 30, 'mehrere Positionszeilen derselben Rechnung bleiben erlaubt');
});

test('Doppelte Rechnungsnummer: jede Fehlerzeile zeigt die Daten ihrer eigenen Dateizeile ohne Positionszahl', () => {
  const plan = planImport('invoices', [
    { _rowNumber: 2, invoiceNumber: 'R-5', issueDate: '2026-03-01', customerName: 'Anna Muster', total: '119,00', taxRate: 19 },
    { _rowNumber: 3, invoiceNumber: 'R-5', issueDate: '2026-04-15', customerName: 'Bernd Beispiel', total: '50,00', taxRate: 0 },
  ], context({ customers: [{ id: 'c1', name: 'Anna Muster' }, { id: 'c2', name: 'Bernd Beispiel' }] }), {});
  const rows = reportRows(plan);
  assert.deepEqual(rows.map(row => [row.rowNumber, row.status]), [[2, 'error'], [3, 'error']]);
  assert.equal(rows[0].values.customer, 'Anna Muster');
  assert.equal(rows[1].values.customer, 'Bernd Beispiel');
  assert.equal(rows[1].values.date, '2026-04-15');
  assert.equal(rows[0].values.itemCount, undefined);
  assert.equal(rows[1].values.itemCount, undefined);
  assert.equal(summariseImport(plan, 2).errors, 2);
});

test('D-1: Angebotsnummern und Zahlungszuordnung nutzen die Belegnummer ohne Sonderzeichenverlust', () => {
  const customers = [{ id: 'c1', name: 'Anna Muster' }];
  const quotes = planImport('quotes', [
    { _rowNumber: 2, quoteNumber: 'A-1', customerName: 'Anna Muster', total: '10', taxRate: 0 },
    { _rowNumber: 3, quoteNumber: 'A/1', customerName: 'Anna Muster', total: '20', taxRate: 0 },
  ], context({ customers, quotes: [{ id: 'q', quoteNumber: 'A.1' }] }), {});
  assert.equal(quotes.entries.length, 2);
  assert.ok(quotes.entries.every(item => item.status !== 'duplicate' && item.status !== 'error'), quotes.entries.map(item => item.message).join(' | '));

  const payments = planImport('invoicePayments', [
    { _rowNumber: 2, invoiceNumber: 'R/1', date: '2026-03-10', amount: '10' },
  ], context({ customers, invoices: [{ id: 'i-dash', invoiceNumber: 'R-1', total: 10, status: 'sent', customerId: 'c1' }, { id: 'i-slash', invoiceNumber: 'R/1', total: 10, status: 'sent', customerId: 'c1' }] }), {});
  assert.equal(payments.entries[0].status, 'valid');
  assert.equal(payments.entries[0].data.invoiceId, 'i-slash');
});

test('B-2: Nummer oder E-Mail eines anderen Namens ist ein sichtbarer Konflikt und überschreibt nichts', () => {
  const customers = [{ id: 'c1', customerNumber: '1001', name: 'Hanseatische Beratung', email: 'kontakt@hanse.example' }];
  for (const duplicateMode of ['skip', 'update']) {
    const plan = planImport('customers', [
      { _rowNumber: 2, customerNumber: '1001', name: 'Eva Schmidt', city: 'Hamburg' },
      { _rowNumber: 3, name: 'Eva Schmidt', email: 'kontakt@hanse.example' },
    ], context({ customers, entityLabel: 'Kunde' }), { duplicateMode });
    assert.deepEqual(plan.entries.map(item => item.status), ['duplicate', 'duplicate'], duplicateMode);
    assert.match(plan.entries[0].message, /Kundennummer 1001 gehört bereits zu „Hanseatische Beratung“ – in der Datei steht „Eva Schmidt“/);
    assert.match(plan.entries[1].message, /E-Mail-Adresse kontakt@hanse\.example gehört bereits zu „Hanseatische Beratung“/);
    assert.equal(plan.entries[0].conflict.kind, 'existing');
    assert.equal(plan.entries.filter(item => item.status === 'update').length, 0);
  }
  const rows = reportRows(planImport('customers', [{ _rowNumber: 2, customerNumber: '1001', name: 'Eva Schmidt', city: 'Hamburg' }], context({ customers }), {}));
  assert.equal(rows[0].values.name, 'Eva Schmidt', 'Vorschau zeigt den Namen aus der Datei auch bei Duplikaten');
  assert.equal(rows[0].values.city, 'Hamburg');

  const compatible = planImport('customers', [{ _rowNumber: 2, customerNumber: '1001', name: 'Beratung, Hanseatische', phone: '040 1' }], context({ customers }), { duplicateMode: 'update' });
  assert.equal(compatible.entries[0].status, 'update', 'abweichende Schreibweise desselben Namens ist kein Konflikt');
  assert.equal(compatible.entries[0].previewValues.name, 'Beratung, Hanseatische');
});

test('B-7: Wiederholter Kunde in mehreren Rechnungszeilen ist unauffällig, Widersprüche sind Konflikte', () => {
  const plan = planImport('customers', [
    { _rowNumber: 2, customerNumber: '7001', name: 'Anna Müller', email: 'anna@example.org' },
    { _rowNumber: 3, customerNumber: '7002', name: 'Bernd Beispiel', email: 'bernd@example.org' },
    { _rowNumber: 4, customerNumber: '7001', name: 'Anna Müller', email: 'anna@example.org' },
    { _rowNumber: 5, customerNumber: '7002', name: 'Carola Neu', email: 'bernd@example.org' },
  ], context({ entityLabel: 'Kunde' }), {});
  assert.deepEqual(plan.entries.map(item => [item.rowNumbers, item.status]), [[[2, 4], 'valid'], [[3], 'valid'], [[5], 'duplicate']]);
  assert.match(plan.entries[0].message, /Zeile 4 ist eine identische Wiederholung von Zeile 2/);
  assert.match(plan.entries[2].message, /Kundennummer 7002 steht in den Zeilen 3 und 5 mit unterschiedlichen Namen/);
  const summary = summariseImport(plan, 4);
  assert.equal(summary.duplicates, 1, 'nur der Widerspruch zählt als Duplikat');
  assert.equal(summary.records, 2);
  assert.equal(summary.valid, 3);
  assert.equal(summary.skipped, 1);
});

test('B-16: Adress- und E-Mail-Warnungen nur bei vorhandenen Spalten', () => {
  const noColumns = planImport('customers', [{ _rowNumber: 2, name: 'Anna' }, { _rowNumber: 3, name: 'Bernd' }], context(), {});
  assert.deepEqual(noColumns.entries.map(item => item.status), ['valid', 'valid']);

  const emailOnly = planImport('customers', [{ _rowNumber: 2, name: 'Anna', email: 'a@example.org' }, { _rowNumber: 3, name: 'Bernd', email: '' }], context(), {});
  assert.deepEqual(emailOnly.entries.map(item => item.status), ['valid', 'warning'], 'keine Adresswarnung ohne Adressspalte');
  assert.match(emailOnly.entries[1].message, /E-Mail fehlt/);
  assert.doesNotMatch(emailOnly.entries[1].message, /Adresse/);

  const withCity = planImport('customers', [{ _rowNumber: 2, name: 'Anna', city: 'Köln' }], context(), {});
  assert.equal(withCity.entries[0].status, 'warning');
  assert.match(withCity.entries[0].message, /Adresse ist nicht vollständig/);
  assert.doesNotMatch(withCity.entries[0].message, /E-Mail fehlt/);
});

test('das Protokoll eines abgeschlossenen Imports steht in der Vergangenheit, die Vorschau im Präsens', () => {
  const plan = planImport('customers', [{ _rowNumber: 2, name: 'Wird Werden', email: 'ww@example.de', street: 'A 1', zip: '10115', city: 'Berlin' }], context(), {});
  const preview = reportRows(plan)[0];
  const done = reportRows(plan, true)[0];
  assert.equal(done.status, 'imported');
  assert.equal(preview.status, plan.entries[0].status);
  assert.doesNotMatch(done.message, /\bwird\b/);
  assert.match(toPastTense('Titel wird als „Wird gut“ übernommen; Status wird auf Entwurf gesetzt'), /^Titel wurde als „Wird gut“ übernommen; Status wurde auf Entwurf gesetzt$/);
  const invoices = planImport('invoices', [{ _rowNumber: 2, invoiceNumber: 'R-9', issueDate: '2025-03-01', customerName: 'Neu GmbH', total: 50, taxRate: 0 }], context(), { createMissingCustomers: true });
  assert.match(reportRows(invoices)[0].message, /wird übernommen/);
  assert.match(reportRows(invoices, true)[0].message, /wurde übernommen/);
});

test('Bankzeilen ohne Steuersatz: Regelbesteuerung sperrt, Kleinunternehmer bucht 0 % ohne Hinweis', () => {
  const rows = [
    { _rowNumber: 2, entryDate: '2026-12-03', amount: '-39,95', description: 'Telekom' },
    { _rowNumber: 3, entryDate: '2026-12-04', amount: '-20,00', description: 'Porto', taxRate: '19' },
  ];
  const regular = planImport('euerEntries', rows, context({ isSmallBusiness: false }), {});
  assert.equal(regular.entries[0].status, 'error');
  assert.match(regular.entries[0].message, /MwSt\.-Satz fehlt/);
  assert.equal(regular.entries[1].status, 'warning');
  assert.equal(regular.entries[1].data.taxRate, 19);

  const small = planImport('euerEntries', rows.slice(0, 1), context({ isSmallBusiness: true }), {});
  assert.equal(small.entries[0].data.taxRate, 0);
  assert.doesNotMatch(small.entries[0].message, /MwSt/);

  // Ohne Angabe zum Steuerprofil bleibt der bisherige Hinweis.
  const unknown = planImport('euerEntries', rows.slice(0, 1), context(), {});
  assert.match(unknown.entries[0].message, /MwSt\.-Satz wird mit 0 % übernommen/);
});

test('Regelbesteuerung: Zahlung zu einer Rechnung übernimmt den Steuersatz der Rechnung auch ohne Spalte', () => {
  const customers = [{ id: 'c1', name: 'Anna Müller' }];
  const invoices = [{ id: '11111111-1111-4111-8111-111111111111', invoiceNumber: 'RE-2026-0042', customerId: 'c1', customerName: 'Anna Müller', issueDate: '2026-11-30', status: 'sent', total: 119, taxAmount: 19, itemTaxRates: [19] }];
  const plan = planImport('euerEntries', [{ _rowNumber: 2, entryDate: '2026-12-02', amount: '119,00', customerName: 'Anna Müller' }, { _rowNumber: 3, entryDate: '2026-12-03', amount: '-5,00', description: 'Kontoführung', taxRate: '0' }], context({ customers, invoices, isSmallBusiness: false }), {});
  assert.equal(plan.entries[0].data.kind, 'payment');
  assert.equal(plan.entries[0].data.taxRate, 19);
});

test('Kontoauszug: Privatbuchungen und Umbuchungen werden nicht als Betriebseinnahme oder -ausgabe übernommen', () => {
  const rows = [
    { _rowNumber: 2, entryDate: '2026-12-05', amount: '-500,00', description: 'Privatentnahme', taxRate: '0' },
    { _rowNumber: 3, entryDate: '2026-12-06', amount: '300,00', description: 'Privateinlage', taxRate: '0' },
    { _rowNumber: 4, entryDate: '2026-12-07', amount: '-200,00', description: 'Umbuchung Tagesgeld', taxRate: '0' },
    { _rowNumber: 5, entryDate: '2026-12-08', amount: '-39,95', description: 'Telekom', taxRate: '19' },
  ];
  const plan = planImport('euerEntries', rows, context(), {});
  assert.deepEqual(plan.entries.map(item => item.status), ['error', 'error', 'error', 'warning']);
  assert.match(plan.entries[0].message, /Privatentnahme/);
});

test('Stripe-Auszahlung auf dem Konto: gesperrt nach Stripe-Import, sonst Warnung', () => {
  const rows = [
    { _rowNumber: 2, entryDate: '2026-12-04', amount: '1.000,00', description: 'Auszahlung', customerName: 'STRIPE', taxRate: '19' },
    { _rowNumber: 3, entryDate: '2026-12-05', amount: '-5,00', description: 'Kontoführung', taxRate: '0' },
  ];
  const withPsp = planImport('euerEntries', rows, context({
    euerEntries: [{ id: 1, entryType: 'income', entryDate: '2026-11-02', amount: 119, description: 'Stripe', sourceType: 'manual', externalReference: 'psp:v1:stripe:ch_1:income', status: 'active' }],
  }), {});
  assert.equal(withPsp.entries[0].status, 'error');
  assert.match(withPsp.entries[0].message, /doppelt/);

  const without = planImport('euerEntries', rows, context(), {});
  assert.equal(without.entries[0].status, 'warning');
  assert.match(without.entries[0].message, /Auszahlung von Stripe/);
  assert.equal(without.entries[0].data.amount, 1000);
});
