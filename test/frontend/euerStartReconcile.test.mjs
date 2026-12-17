import test from 'node:test';
import assert from 'node:assert/strict';
import { euerStartStatus, reconcileDecisions } from '../../.test-dist/utils/euerStart.js';
import { receiptOptionLabels, sortReceiptsForPicker } from '../../.test-dist/utils/receiptLabel.js';

const transaction = (id, date, amount) => ({ id, date, amount, counterparty: `Gegenstelle ${id}`, purpose: '' });
const entry = (id, extra = {}) => ({ id, entryType: 'expense', entryDate: '2026-03-01', amount: 10, status: 'active', ...extra });
const state = (transactions, decisions) => ({ year: 2026, step: 3, startedAt: '2026-01-01', completedAt: '2026-12-01', fileNames: [], transactions, decisions });

test('Gelöschte Buchungen öffnen den Kontoumsatz wieder, private bleiben erledigt', () => {
  const transactions = [transaction('a', '2026-03-01', -10), transaction('b', '2026-03-02', -20), transaction('c', '2026-03-03', -30)];
  const current = state(transactions, {
    a: { kind: 'manual', ref: 'e1' }, b: { kind: 'manual', ref: 'e2' }, c: { kind: 'ignored' },
  });
  const result = reconcileDecisions(current, { entries: [entry('e1')], receipts: [] });
  assert.deepEqual(Object.keys(result.decisions).sort(), ['a', 'c']);
  assert.deepEqual(result.reopened, ['b']);
});

test('Stornierte Buchungen zählen nicht als Deckung', () => {
  const current = state([transaction('a', '2026-03-01', -10)], { a: { kind: 'booked', ref: 'e1' } });
  assert.deepEqual(reconcileDecisions(current, { entries: [entry('e1', { status: 'voided' })], receipts: [] }).reopened, ['a']);
});

test('Ein Beleg bleibt nur zugeordnet, solange seine Buchung aktiv ist', () => {
  const current = state([transaction('a', '2026-03-01', -10), transaction('b', '2026-03-02', -10)], {
    a: { kind: 'receipt', ref: 'r1' }, b: { kind: 'receipt', ref: 'r2' },
  });
  const result = reconcileDecisions(current, {
    entries: [entry('e1')],
    receipts: [{ id: 'r1', linkedEuerEntryId: 'e1' }, { id: 'r2', linkedEuerEntryId: null }],
  });
  assert.deepEqual(Object.keys(result.decisions), ['a']);
  assert.deepEqual(result.reopened, ['b']);
});

test('Rechnungszahlungen: nur die gedeckten Umsätze bleiben zugeordnet', () => {
  const current = state([transaction('a', '2026-03-01', 100), transaction('b', '2026-03-05', 50)], {
    a: { kind: 'invoice', ref: 'inv' }, b: { kind: 'invoice', ref: 'inv' },
  });
  const paid = (id, amount) => entry(id, { entryType: 'income', amount, sourceType: 'invoice_payment', sourceId: 'inv' });
  assert.deepEqual(reconcileDecisions(current, { entries: [paid('p1', 100), paid('p2', 50)], receipts: [] }).reopened, []);
  assert.deepEqual(reconcileDecisions(current, { entries: [paid('p1', 100)], receipts: [] }).reopened, ['b']);
  assert.deepEqual(reconcileDecisions(current, { entries: [], receipts: [] }).reopened.sort(), ['a', 'b']);
  // Sammelzahlung: eine Buchung über beide Umsätze
  assert.deepEqual(reconcileDecisions(current, { entries: [paid('p', 150)], receipts: [] }).reopened, []);
});

test('Status zählt wieder geöffnete und offene Umsätze nur im gewählten Jahr', () => {
  const current = state([transaction('a', '2026-03-01', -10), transaction('b', '2026-03-02', -20), transaction('x', '2025-12-31', -5)], {
    a: { kind: 'manual', ref: 'e1' }, b: { kind: 'manual', ref: 'gone' }, x: { kind: 'manual', ref: 'gone' },
  });
  const status = euerStartStatus(current, { entries: [entry('e1')], receipts: [] });
  assert.equal(status.total, 2);
  assert.equal(status.done, 1);
  assert.equal(status.open, 1);
  assert.equal(status.reopened, 1);
  assert.deepEqual(status.openTransactions.map(item => item.id), ['b']);
});

const format = { money: amount => `${amount.toFixed(2)} €`, date: iso => iso.split('-').reverse().join('.') };
const receipt = (id, extra = {}) => ({ id, name: `${id}.pdf`, createdAt: '2026-04-01T10:00:00Z', extractedData: { vendorName: 'Hetzner', grossAmount: 12.5, ...extra } });

test('Belegauswahl: gleiche Aussteller werden über Datum und Nummer unterscheidbar', () => {
  const labels = receiptOptionLabels([
    receipt('r1', { documentDate: '2026-01-05', documentNumber: 'R-1' }),
    receipt('r2', { documentDate: '2026-02-05', documentNumber: 'R-2' }),
  ], format);
  assert.equal(labels.get('r1'), 'Hetzner · 05.01.2026 · Nr. R-1 · 12.50 €');
  assert.notEqual(labels.get('r1'), labels.get('r2'));
});

test('Belegauswahl: ohne Belegdatum zählt der Upload-Tag, bei völliger Gleichheit der Dateiname', () => {
  const labels = receiptOptionLabels([receipt('r1'), receipt('r2')], format);
  assert.match(labels.get('r1'), /hochgeladen 01\.04\.2026/);
  assert.notEqual(labels.get('r1'), labels.get('r2'));
  assert.match(labels.get('r2'), /r2\.pdf$/);
});

test('Belegauswahl wird nach Aussteller und Datum sortiert', () => {
  const sorted = sortReceiptsForPicker([
    receipt('b', { vendorName: 'Zeta', documentDate: '2026-01-01' }),
    receipt('a2', { documentDate: '2026-03-01' }),
    receipt('a1', { documentDate: '2026-02-01' }),
  ]);
  assert.deepEqual(sorted.map(item => item.id), ['a1', 'a2', 'b']);
});

test('Raten eines Belegs: jede Zahlung bleibt nur mit ihrer eigenen aktiven Buchung zugeordnet', () => {
  const current = state([transaction('a', '2026-03-01', -10), transaction('b', '2026-04-01', -10), transaction('c', '2026-05-01', -10)], {
    a: { kind: 'receipt', ref: 'r1', entryId: 'e1' }, b: { kind: 'receipt', ref: 'r1', entryId: 'e2' }, c: { kind: 'receipt', ref: 'r1' },
  });
  const receipts = [{ id: 'r1', linkedEuerEntryId: 'e1' }];
  // e2 storniert: nur Umsatz b wird wieder offen; c ohne eigene Buchung folgt dem Verweis des Belegs (e1).
  const result = reconcileDecisions(current, { entries: [entry('e1')], receipts });
  assert.deepEqual(Object.keys(result.decisions).sort(), ['a', 'c']);
  assert.deepEqual(result.reopened, ['b']);
});

test('Geldtransit bleibt erledigt, auch ohne Buchung (SO-105)', () => {
  const transactions = [transaction('a', '2026-03-01', 119), transaction('b', '2026-03-02', -20)];
  const current = state(transactions, { a: { kind: 'transit', provider: 'stripe' }, b: { kind: 'manual', ref: 'gelöscht' } });
  const result = reconcileDecisions(current, { entries: [], receipts: [] });
  assert.deepEqual(result.decisions, { a: { kind: 'transit', provider: 'stripe' } });
  assert.deepEqual(result.reopened, ['b']);
  const status = euerStartStatus(current, { entries: [], receipts: [] });
  assert.equal(status.done, 1);
  assert.deepEqual(status.openTransactions.map(item => item.id), ['b']);
});
