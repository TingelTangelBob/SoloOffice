import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarToday } from '../shared/calendarToday.js';
import { invoiceDueDate, quoteValidUntil } from '../shared/documentDates.js';
import { invoiceDateKey, invoiceDateParts } from '../utils/invoiceNumberPattern.js';

test('Zahlungsziel und Angebotsfrist bleiben bei Zeitumstellung und Jahreswechsel volle Kalendertage', () => {
  assert.equal(invoiceDueDate('2027-03-01', 0), '2027-03-01');
  assert.equal(invoiceDueDate('2027-03-01', 30), '2027-03-31');
  assert.equal(invoiceDueDate('2027-12-31', 14), '2028-01-14');
  assert.equal(invoiceDueDate('2028-02-01'), '2028-03-02');
  assert.equal(quoteValidUntil('2027-03-01'), '2027-03-31');
  assert.equal(quoteValidUntil(''), '', 'Ein geleertes Datum löst keinen Fehler aus.');
});

test('das Kalenderjahr aus PostgreSQL-DATE bleibt an lokaler Mitternacht erhalten', () => {
  assert.deepEqual(invoiceDateParts(new Date(2027, 0, 1)), { year: 2027, month: '01' });
  assert.equal(invoiceDateKey('2027-03-01T00:00:00.000Z'), '2027-03-01');
  assert.equal(invoiceDateKey('2027-02-29'), null);
});

test('calendarToday: Berlin liegt kurz nach Mitternacht schon einen Tag vor UTC', () => {
  const now = new Date('2026-12-05T23:30:00Z');
  assert.equal(calendarToday('Europe/Berlin', now), '2026-12-06');
  assert.equal(calendarToday('UTC', now), '2026-12-05');
});

test('calendarToday: Sommerzeit und ungültige Zeitzone', () => {
  assert.equal(calendarToday('Europe/Berlin', new Date('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.equal(calendarToday('Kein/Ort', new Date('2026-12-05T23:30:00Z')), '2026-12-06');
  assert.equal(calendarToday(undefined, new Date('2026-12-05T10:00:00Z')), '2026-12-05');
});
