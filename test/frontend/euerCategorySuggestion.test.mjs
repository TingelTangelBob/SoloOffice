import test from 'node:test';
import assert from 'node:assert/strict';
import { counterpartyKey, keywordCategory, suggestBankCategory } from '../../.test-dist/utils/euerCategorySuggestion.js';

const tx = (amount, counterparty, purpose = '') => ({ amount, counterparty, purpose });
const entry = (extra) => ({ entryType: 'expense', entryDate: '2026-02-01', description: '', notes: '', category: 'other_expense', taxRate: 19, status: 'active', sourceType: 'manual', ...extra });
const expenseIds = ['materials', 'office', 'software', 'telecommunications', 'travel', 'vehicle', 'marketing', 'professional_services', 'insurance', 'bank_fees', 'rent', 'memberships', 'other_expense'];

test('Gegenstellen werden ohne Rechtsform, Ziffern und Großschreibung verglichen', () => {
  assert.equal(counterpartyKey('Telekom Deutschland GmbH'), 'telekom deutschland');
  assert.equal(counterpartyKey('TELEKOM DEUTSCHLAND 0815'), 'telekom deutschland');
});

test('Stichwörter: Sparkasse ist keine Parkgebühr, Mitgliedsbeitrag ist keine Versicherung', () => {
  assert.equal(keywordCategory('Sparkasse Musterstadt Kontoführung')?.category, 'bank_fees');
  assert.equal(keywordCategory('IHK Mitgliedsbeitrag 2026')?.category, 'memberships');
  assert.equal(keywordCategory('Parkhaus am Markt')?.category, 'vehicle');
  assert.equal(keywordCategory('Irgendwas'), null);
});

test('Frühere Buchung derselben Gegenstelle gibt Kategorie und Steuersatz vor', () => {
  const entries = [
    entry({ description: 'Hetzner Online GmbH', category: 'software', taxRate: 19, entryDate: '2026-01-05' }),
    entry({ description: 'Bäckerei Schmidt', category: 'travel', taxRate: 7, entryDate: '2026-03-02', notes: 'Kontoauszug: Baeckerei Schmidt – Bewirtung' }),
    entry({ description: 'Bäckerei Schmidt', category: 'materials', taxRate: 7, entryDate: '2026-01-02' }),
  ];
  const result = suggestBankCategory(tx(-12.4, 'Bäckerei Schmidt'), entries, { smallBusiness: false, allowed: expenseIds });
  assert.equal(result.source, 'history');
  assert.equal(result.category, 'travel', 'die jüngste Buchung zählt');
  assert.equal(result.taxRate, 7);
  assert.match(result.reason, /02\.03\.2026/);
});

test('Stornierte Buchungen, Einnahmen und Rechnungszahlungen zählen nicht als Vorbild', () => {
  const entries = [
    entry({ description: 'Musterfirma', category: 'rent', status: 'voided' }),
    entry({ description: 'Musterfirma', category: 'operating_income', entryType: 'income' }),
  ];
  const result = suggestBankCategory(tx(-50, 'Musterfirma'), entries, { smallBusiness: false, allowed: expenseIds });
  assert.equal(result.source, 'default');
  assert.equal(result.category, 'other_expense');

  const income = suggestBankCategory(tx(500, 'Kunde AG'), [entry({ entryType: 'income', description: 'Kunde AG', category: 'operating_income', sourceType: 'invoice_payment' })], { smallBusiness: false });
  assert.equal(income.source, 'default');
  assert.equal(income.category, 'other_income');
});

test('Stichwort-Vorschlag mit passendem Steuersatz; Kleinunternehmer immer ohne Steuer', () => {
  const fee = suggestBankCategory(tx(-9.9, 'Sparkasse', 'Kontoführungsentgelt'), [], { smallBusiness: false, allowed: expenseIds });
  assert.deepEqual([fee.category, fee.taxRate, fee.source], ['bank_fees', 0, 'keyword']);
  const fuel = suggestBankCategory(tx(-60, 'Shell', 'Tankstelle 1234'), [], { smallBusiness: true, allowed: expenseIds });
  assert.deepEqual([fuel.category, fuel.taxRate], ['vehicle', 0]);
  const history = suggestBankCategory(tx(-30, 'Hetzner Online'), [entry({ description: 'Hetzner Online GmbH', category: 'software', taxRate: 19 })], { smallBusiness: true, allowed: expenseIds });
  assert.deepEqual([history.category, history.taxRate, history.source], ['software', 0, 'history']);
});

test('Nicht angebotene Kategorien werden nicht vorgeschlagen', () => {
  const result = suggestBankCategory(tx(-100, 'Homeoffice-Pauschale'), [], { smallBusiness: false, allowed: expenseIds });
  assert.equal(result.category, 'other_expense');
});

test('Einnahmen: Honorar wird Betriebseinnahme', () => {
  const result = suggestBankCategory(tx(800, 'Max Muster', 'Honorar Mai'), [], { smallBusiness: false });
  assert.deepEqual([result.category, result.source], ['operating_income', 'keyword']);
});
