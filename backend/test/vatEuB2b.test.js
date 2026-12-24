import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVat } from '../shared/vat/index.js';
import { countryCodeOf, invoiceVatTreatmentInfo, invoiceVatTreatmentProblems, resolveInvoiceVatTreatment, splitVatId, suggestInvoiceVatTreatment } from '../shared/vat/treatment.js';
import { computeZm, zmCsv, zmDueDate } from '../shared/vat/zm.js';

const profile = (overrides = {}) => ({ vatStatus: 'regular', vatAccounting: 'accrual', vatPeriod: 'quarterly', ...overrides });
const at = { name: 'Wien GmbH', country: 'Österreich', taxId: 'ATU 123 456 78' };
const zeroInvoice = (overrides = {}) => ({ id: 'inv-eu', invoiceNumber: 'RE-EU', documentType: 'invoice', status: 'sent', issueDate: '2026-03-28',
  serviceDate: '2026-03-20', total: 1000.4, taxAmount: 0, items: [{ description: 'Beratung', quantity: 1, unitPrice: 1000.4, taxRate: 0 }],
  vatTreatment: 'eu_service', customer: at, ...overrides });
const period = (result, key) => result.periods.find(item => item.key === key);

test('erkennt Länder und USt-IdNr. aus Freitext, Griechenland als EL', () => {
  assert.equal(countryCodeOf('Österreich'), 'AT');
  assert.equal(countryCodeOf('Griechenland'), 'GR');
  assert.equal(countryCodeOf('Schweiz'), 'CH');
  assert.equal(countryCodeOf(''), null);
  assert.deepEqual(splitVatId('ATU 123 456 78'), { prefix: 'AT', country: 'AT', number: 'U12345678', formatted: 'ATU12345678' });
  assert.equal(splitVatId('EL123456789').country, 'GR');
  assert.equal(splitVatId('CHE-123.456.789'), null);
});

test('schlägt die Behandlung nach Kundenland vor und nur bei reinen 0-%-Rechnungen', () => {
  assert.equal(suggestInvoiceVatTreatment({ country: 'Deutschland' }), 'domestic_reverse_charge');
  assert.equal(suggestInvoiceVatTreatment({ country: 'Frankreich' }), 'eu_service');
  assert.equal(suggestInvoiceVatTreatment({ country: 'USA' }), 'third_country');
  const items = [{ taxRate: 0 }];
  assert.equal(resolveInvoiceVatTreatment({ items, customer: at }), 'eu_service');
  assert.equal(resolveInvoiceVatTreatment({ items, customer: at, vatTreatment: 'eu_goods' }), 'eu_goods');
  assert.equal(resolveInvoiceVatTreatment({ items: [{ taxRate: 19 }], customer: at }), null);
  assert.equal(resolveInvoiceVatTreatment({ items, customer: at, isSmallBusiness: true }), null);
});

test('Pflichthinweis und Kennzeichen je Behandlung', () => {
  assert.match(invoiceVatTreatmentInfo('eu_service').clause, /Steuerschuldnerschaft des Leistungsempfängers/);
  assert.equal(invoiceVatTreatmentInfo('eu_service').kennzahl, 'kz21');
  assert.equal(invoiceVatTreatmentInfo('eu_goods').xmlCategory, 'K');
  assert.equal(invoiceVatTreatmentInfo('third_country').zmType, null);
  assert.equal(invoiceVatTreatmentInfo('unbekannt'), null);
});

test('meldet fehlende oder unpassende Angaben vor dem Versand', () => {
  assert.deepEqual(invoiceVatTreatmentProblems('eu_service', { customer: at, company: { taxId: 'DE123456789' } }), []);
  const missing = invoiceVatTreatmentProblems('eu_service', { customer: { country: 'Österreich' }, company: {} });
  assert.ok(missing.length >= 2);
  assert.ok(invoiceVatTreatmentProblems('eu_service', { customer: { country: 'Frankreich', taxId: 'ATU12345678' }, company: { taxId: 'DE1' } }).length > 0);
});

test('UStVA: EU-Dienstleistung in Kz 21, Lieferung Kz 41, Drittland Kz 45, Inland § 13b Kz 60', () => {
  const invoices = [
    zeroInvoice(),
    zeroInvoice({ id: 'g', vatTreatment: 'eu_goods', serviceDate: '2026-02-01' }),
    zeroInvoice({ id: 't', vatTreatment: 'third_country', customer: { country: 'USA' } }),
    zeroInvoice({ id: 'd', vatTreatment: 'domestic_reverse_charge', customer: { country: 'Deutschland' } }),
  ];
  const result = computeVat({ year: 2026, profile: profile(), now: '2027-01-01', invoices });
  const q1 = period(result, '2026-Q1');
  assert.equal(q1.kennzahlen.kz21, 1000.4);
  assert.equal(q1.kennzahlen.kz41, 1000.4);
  assert.equal(q1.kennzahlen.kz45, 1000.4);
  assert.equal(q1.kennzahlen.kz60, 1000.4);
  assert.equal(q1.kennzahlen.kz81, 0);
  assert.equal(q1.outputTax, 0);
});

test('UStVA nach Leistungsdatum auch bei Ist-Versteuerung, Gutschrift mindert', () => {
  const invoices = [zeroInvoice(), zeroInvoice({ id: 'cn', documentType: 'credit_note', issueDate: '2026-04-05',
    items: [{ description: 'Gutschrift', quantity: 1, unitPrice: 200, taxRate: 0 }], total: 200 })];
  const result = computeVat({ year: 2026, profile: profile({ vatAccounting: 'cash' }), now: '2027-01-01', invoices });
  assert.equal(period(result, '2026-Q1').kennzahlen.kz21, 1000.4);
  assert.equal(period(result, '2026-Q2').kennzahlen.kz21, -200);
});

test('ZM: Quartalsfrist am 25., Summe je USt-IdNr. und Art in vollen Euro', () => {
  assert.equal(zmDueDate(2026, 1), '2026-04-25');
  assert.equal(zmDueDate(2026, 4), '2027-01-25');
  const zm = computeZm({ year: 2026, now: '2026-12-17', invoices: [
    zeroInvoice(),
    zeroInvoice({ id: 'b', invoiceNumber: 'RE-B', serviceDate: '2026-02-10', total: 0.6, items: [{ description: 'Kleinbetrag', quantity: 1, unitPrice: 0.6, taxRate: 0 }] }),
    zeroInvoice({ id: 'g', vatTreatment: 'eu_goods', customer: { name: 'Athen AE', country: 'Griechenland', taxId: 'EL123456789' } }),
    zeroInvoice({ id: 'x', vatTreatment: 'third_country', customer: { country: 'USA' } }),
    zeroInvoice({ id: 'draft', status: 'draft' }),
  ] });
  const q1 = zm.quarters[0];
  assert.equal(zm.applicable, true);
  assert.equal(q1.state, 'closed');
  assert.equal(q1.rows.length, 2);
  const at = q1.rows.find(row => row.vatId === 'ATU12345678');
  assert.equal(at.amount, 1001);
  assert.equal(at.type, 'S');
  assert.deepEqual(at.invoiceNumbers, ['RE-EU', 'RE-B']);
  assert.equal(q1.rows.find(row => row.vatId === 'EL123456789').type, 'L');
  assert.equal(zmCsv(q1), '#v3.0\r\nUmsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung\r\nATU12345678,1001,S\r\nEL123456789,1000,L\r\n');
});

test('ZM: fehlende USt-IdNr. wird gemeldet, Kleinunternehmer melden nicht', () => {
  const zm = computeZm({ year: 2026, now: '2026-12-17', invoices: [zeroInvoice({ customer: { country: 'Österreich' } })] });
  assert.equal(zm.quarters[0].rows.length, 0);
  assert.equal(zm.quarters[0].problems.length, 1);
  const small = computeZm({ year: 2026, vatStatus: 'small_business', invoices: [zeroInvoice()] });
  assert.equal(small.applicable, false);
});

test('Ist-Versteuerung: versendete EU-Gutschrift zählt in Kz 21 und löst keinen Korrekturhinweis aus', () => {
  const credit = zeroInvoice({ id: 'cn', documentType: 'credit_note', issueDate: '2026-04-05', total: -200,
    items: [{ description: 'Gutschrift', quantity: 1, unitPrice: -200, taxRate: 0 }] });
  const result = computeVat({ year: 2026, profile: profile({ vatAccounting: 'cash' }), now: '2027-01-01', invoices: [zeroInvoice(), credit] });
  assert.equal(period(result, '2026-Q2').kennzahlen.kz21, -200);
  assert.ok(!result.warnings.some(warning => /versendete Gutschrift/.test(warning)));
});

test('0-%-Rechnungen: Ausfuhr Kz 43, steuerfrei Kz 48, Nullsteuersatz Kz 87, ohne Meldung in der ZM', () => {
  const invoices = [
    zeroInvoice({ id: 'a', vatTreatment: 'export_goods', customer: { country: 'Schweiz' } }),
    zeroInvoice({ id: 'b', vatTreatment: 'exempt', customer: { country: 'Deutschland' } }),
    zeroInvoice({ id: 'c', vatTreatment: 'zero_rate', customer: { country: 'Deutschland' } }),
  ];
  const result = computeVat({ year: 2026, profile: profile(), now: '2027-01-01', invoices });
  const { kennzahlen } = period(result, '2026-Q1');
  assert.deepEqual([kennzahlen.kz43, kennzahlen.kz48, kennzahlen.kz87], [1000.4, 1000.4, 1000.4]);
  assert.deepEqual([kennzahlen.kz21, kennzahlen.kz45, kennzahlen.kz60, kennzahlen.kz83], [0, 0, 0, 0]);
  assert.equal(result.annual.kennzahlen.kz43, 1000.4);
  assert.ok(!result.warnings.some(warning => /keiner steuerlichen Behandlung/.test(warning)));
  assert.ok(computeZm({ year: 2026, now: '2027-01-01', invoices }).quarters.every(quarter => quarter.rows.length === 0 && quarter.problems.length === 0));
});

test('Ist-Versteuerung: Ausfuhr, steuerfrei und Nullsteuersatz zählen erst mit der Zahlung', () => {
  for (const [vatTreatment, key] of [['export_goods', 'kz43'], ['exempt', 'kz48'], ['zero_rate', 'kz87']]) {
    const input = { year: 2026, profile: profile({ vatAccounting: 'cash' }), now: '2027-01-01', invoices: [zeroInvoice({ vatTreatment, total: 1000, items: [{ description: 'x', quantity: 1, unitPrice: 1000, taxRate: 0 }] })] };
    const open = computeVat(input);
    assert.equal(open.annual.kennzahlen[key], 0, vatTreatment);
    const paid = computeVat({ ...input, entries: [{ id: 'e', entryType: 'income', sourceType: 'invoice_payment', sourceId: 'inv-eu', entryDate: '2026-05-02', amount: 400, status: 'active' }] });
    assert.equal(period(paid, '2026-Q1').kennzahlen[key], 0, vatTreatment);
    assert.equal(period(paid, '2026-Q2').kennzahlen[key], 400, vatTreatment);
  }
});

test('meldet fehlende Angaben für Reverse Charge im Inland und Ausfuhr', () => {
  assert.equal(invoiceVatTreatmentProblems('domestic_reverse_charge', { customer: { country: 'Deutschland' }, company: {} }).length, 1);
  assert.deepEqual(invoiceVatTreatmentProblems('domestic_reverse_charge', { customer: { taxId: 'DE123456789' }, company: {} }), [], 'ohne Land kein Hinweis');
  assert.deepEqual(invoiceVatTreatmentProblems('domestic_reverse_charge', { customer: { country: 'Deutschland', taxId: 'DE123456789' }, company: {} }), []);
  const abroad = invoiceVatTreatmentProblems('domestic_reverse_charge', { customer: at, company: { taxId: 'DE123456789' } });
  assert.equal(abroad.length, 1);
  assert.match(abroad[0], /Der Kunde sitzt im Ausland/);
  assert.equal(invoiceVatTreatmentProblems('export_goods', { customer: { country: 'Österreich' }, company: {} }).length, 2);
  assert.deepEqual(invoiceVatTreatmentProblems('exempt', { customer: {}, company: {} }), []);
});
