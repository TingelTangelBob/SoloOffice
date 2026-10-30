import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeAllowanceFields } from '../routes/euerEntries.js';
import { mapIncomeTaxItem, validateIncomeTaxItem } from '../routes/incomeTaxItems.js';
import { mapSeries, todayInBerlin } from '../services/euerAllowances.js';
import * as migration062 from '../migrations/062_euer_allowance_series.js';
import * as migration063 from '../migrations/063_income_tax_items.js';
import { WORKSPACE_BUSINESS_DATA_DELETE_ORDER } from '../services/workspaceData.js';

const seriesId = '11111111-1111-4111-8111-111111111111';

test('Rechenweg-Felder an EÜR-Buchungen sind optional und nur bei Pauschalen zulässig', () => {
  assert.equal(normalizeAllowanceFields({ category: 'office', entryType: 'expense' }), null, 'Altbestand ohne Angaben bleibt gültig');
  const base = { category: 'allowance', entryType: 'expense', allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', units: 12 } };
  assert.deepEqual(normalizeAllowanceFields(base), { kind: 'home_office_day', method: 'per_unit', details: base.allowanceDetails, seriesId: null });
  assert.match(normalizeAllowanceFields({ ...base, category: 'office' }), /nur bei Pauschalen/);
  assert.match(normalizeAllowanceFields({ ...base, entryType: 'income' }), /nur bei Pauschalen/);
  assert.match(normalizeAllowanceFields({ ...base, allowanceKind: 'donations' }), /Ungültige Art/, 'ESt-Posten gehören nicht in die EÜR');
  assert.match(normalizeAllowanceFields({ ...base, allowanceMethod: 'one_time' }), /passt nicht/);
  assert.match(normalizeAllowanceFields({ ...base, allowanceKind: 'work_room_flat', allowanceMethod: 'time_proportional' }), /über „Pauschale erfassen“/);
  assert.match(normalizeAllowanceFields({ ...base, allowanceSeriesId: seriesId }), /über die Pauschale selbst/);
  assert.equal(normalizeAllowanceFields({ ...base, allowanceKind: 'work_room_flat', allowanceMethod: 'time_proportional', allowanceSeriesId: seriesId }, { seriesAllowed: true }).seriesId, seriesId);
  assert.match(normalizeAllowanceFields({ ...base, allowanceDetails: [] }), /Berechnungsgrundlage/);
  assert.match(normalizeAllowanceFields({ ...base, allowanceDetails: { text: 'x'.repeat(9000) } }), /zu umfangreich/);
  assert.equal(normalizeAllowanceFields({ ...base, allowanceKind: 'custom', allowanceMethod: 'one_time' }).method, 'one_time');
});

test('Posten nur für die Einkommensteuer werden geprüft und getrennt abgebildet', () => {
  const valid = validateIncomeTaxItem({ year: 2026, kind: 'donations', description: 'Spende Tierheim', amount: '50.005', paidOn: '2026-05-10' });
  assert.deepEqual(valid, { year: 2026, kind: 'donations', description: 'Spende Tierheim', amount: 50.01, paidOn: '2026-05-10', notes: '' });
  assert.match(validateIncomeTaxItem({ ...valid, kind: 'home_office_day' }), /Ungültige Art/);
  assert.match(validateIncomeTaxItem({ ...valid, paidOn: '2025-12-31' }), /im Steuerjahr/);
  assert.match(validateIncomeTaxItem({ ...valid, amount: -1 }), /Betrag/);
  assert.equal(validateIncomeTaxItem({ ...valid, paidOn: '' }).paidOn, null);
  const mapped = mapIncomeTaxItem({ id: 'x', tax_year: 2026, item_kind: 'childcare', description: 'Kita', amount: '120.50', paid_on: new Date(2026, 2, 1), notes: null });
  assert.equal(mapped.paidOn, '2026-03-01');
  assert.equal(mapped.amount, 120.5);
});

test('Reihenabbildung und Bezugsdatum in Deutschland', () => {
  const mapped = mapSeries({ id: seriesId, tax_year: 2026, allowance_kind: 'work_room_flat', description: 'Arbeitszimmer', annual_amount: '1260.00', from_month: 7, to_month: 12, details: { source: 'x' }, cancelled_at: null });
  assert.deepEqual([mapped.year, mapped.annualAmount, mapped.fromMonth, mapped.toMonth, mapped.cancelledAt], [2026, 1260, 7, 12, null]);
  assert.equal(todayInBerlin(new Date('2026-10-30T23:30:00Z')), '2026-10-31');
  assert.equal(todayInBerlin(new Date('2026-10-30T10:00:00Z')), '2026-10-30');
});

test('Migrationen 062/063 sind rückwärtskompatibel, RLS-geschützt und registriert', async () => {
  const statements = [];
  const client = { query: async sql => { statements.push(String(sql)); return { rows: [] }; } };
  await migration062.up(client);
  const sql062 = statements.join('\n');
  assert.match(sql062, /CREATE TABLE euer_allowance_series/);
  assert.match(sql062, /ALTER TABLE euer_allowance_series FORCE ROW LEVEL SECURITY/);
  assert.match(sql062, /ADD COLUMN allowance_kind VARCHAR\(40\),/);
  const alter = statements.find(statement => statement.includes('ALTER TABLE euer_entries\n    ADD COLUMN'));
  assert.ok(alter);
  assert.doesNotMatch(alter, /NOT NULL|DEFAULT/, 'neue EÜR-Spalten sind optional und schreiben Altbestände nicht um');
  assert.match(sql062, /category = 'allowance' AND entry_type = 'expense'/);
  assert.match(sql062, /CREATE UNIQUE INDEX euer_entries_allowance_series_month_idx/);
  statements.length = 0;
  await migration063.up(client);
  assert.match(statements.join('\n'), /CREATE TABLE income_tax_items[\s\S]*FORCE ROW LEVEL SECURITY/);
  const index = await readFile(new URL('../migrations/index.js', import.meta.url), 'utf8');
  assert.match(index, /migration061,\n\s+migration062,\n\s+migration063,/);
  assert.ok(WORKSPACE_BUSINESS_DATA_DELETE_ORDER.includes('euer_allowance_series'));
  assert.ok(WORKSPACE_BUSINESS_DATA_DELETE_ORDER.includes('income_tax_items'));
  const backup = await readFile(new URL('../routes/backup.js', import.meta.url), 'utf8');
  assert.equal(backup.match(/'euer_allowance_series', 'income_tax_items'/g).length, 4, 'Backup, Leeren, Reihenfolge und Workspace-Bezug');
  assert.match(backup, /'euer_entries': \['allowance_details'\]/);
});
