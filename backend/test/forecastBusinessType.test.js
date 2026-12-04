import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast } from '../shared/forecast/index.js';
import { defaultTaxProfile } from '../shared/financeDefaults.js';

const profile = extra => ({ ...defaultTaxProfile(2026), businessKind: 'commercial', tradeMultiplier: 400, startedOn: '2024-01-01',
  vatStatus: 'regular', birthYear: 1980, healthInsurance: 'family', pensionStatus: 'none', pensionMode: 'income', ...extra });
const entries = [{ entryType: 'income', entryDate: '2026-01-10', amount: 90000, taxRate: 0, status: 'active' }];
const run = extra => buildForecast({ year: 2026, profile: profile(extra), now: '2026-12-01', entries });
const has = (result, part) => result.warnings.some(w => w.includes(part));

test('Widerspruch zwischen Betriebsart und Tätigkeitsprofil warnt', () => {
  const result = run({ businessType: 'freelance' });
  assert.ok(has(result, 'Betriebsart in den Firmendaten (Freiberuflich)'));
  assert.ok(!has(run({ businessType: 'commercial' }), 'passen nicht zusammen'));
});

test('Gemeinnützig schaltet die Steuerschätzung aus', () => {
  for (const extra of [{ businessType: 'nonprofit' }, { legalForm: 'nonprofit' }]) {
    const result = run(extra);
    assert.ok(has(result, 'gemeinnützige Körperschaften'));
    assert.equal(result.taxes.tradeTax, 0);
    assert.equal(result.taxes.total, 0);
  }
});

test('Land- und Forstwirtschaft rechnet keine Gewerbesteuer', () => {
  assert.ok(run({}).taxes.tradeTax > 0);
  const result = run({ businessType: 'agriculture' });
  assert.equal(result.taxes.tradeTax, 0);
  assert.ok(has(result, 'Land- und Forstwirtschaft ist nicht abgebildet'));
});

test('Betriebsart Sonstige warnt', () => {
  assert.ok(has(run({ businessType: 'other' }), 'Betriebsart ‚Sonstige‘'));
});

test('Hebesatz unter 200 % wird wie 200 % gerechnet', () => {
  const low = run({ tradeMultiplier: 50 });
  const min = run({ tradeMultiplier: 200 });
  assert.equal(low.taxes.tradeTax, min.taxes.tradeTax);
  assert.ok(low.taxes.tradeTax > 0);
  assert.ok(has(low, 'Mindesthebesatz von 200 %'));
  assert.ok(!has(min, 'Mindesthebesatz'));
});
