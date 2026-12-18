import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast } from '../shared/forecast/index.js';
import { defaultTaxProfile } from '../shared/financeDefaults.js';
import {
  isPartnershipLegalForm, normalizePartners, partnersValidationError, partnershipFilingDeadline,
  partnershipProblems, splitByShares,
} from '../shared/partnership.js';
import companyRouter from '../routes/company.js';

const profile = extra => ({ ...defaultTaxProfile(2026), businessKind: 'commercial', tradeMultiplier: 400, startedOn: '2024-01-01',
  vatStatus: 'regular', birthYear: 1980, healthInsurance: 'family', pensionStatus: 'none', pensionMode: 'income', ...extra });
// 100.000 € Einnahmen bis 10.01. ergeben einen Jahresgewinn von 108.955,22 € (lineare Hochrechnung).
const entries = [{ entryType: 'income', entryDate: '2026-01-10', amount: 100000, taxRate: 0, status: 'active' }];
const run = extra => buildForecast({ year: 2026, profile: profile(extra), now: '2026-12-01', entries });
const half = [{ name: 'Anna', sharePercent: 50, isSelf: true }, { name: 'Ben', sharePercent: 50 }];

test('Rechtsformen GbR und Personengesellschaft werden als Gesellschaft erkannt', () => {
  assert.equal(isPartnershipLegalForm('gbr'), true);
  assert.equal(isPartnershipLegalForm('partnership'), true);
  assert.equal(isPartnershipLegalForm('sole_proprietorship'), false);
  assert.equal(isPartnershipLegalForm(null), false);
});

test('Gesellschafter werden beim Speichern geprüft', () => {
  assert.equal(partnersValidationError(half), null);
  assert.equal(partnersValidationError(undefined), null);
  assert.match(partnersValidationError('x'), /Liste/);
  assert.match(partnersValidationError([{ name: ' ', sharePercent: 50 }]), /Namen/);
  assert.match(partnersValidationError([{ name: 'A', sharePercent: 0 }]), /größer als 0/);
  assert.match(partnersValidationError([{ name: 'A', sharePercent: 33.333 }]), /zwei Nachkommastellen/);
  assert.match(partnersValidationError([{ name: 'A', isSelf: true }, { name: 'B', isSelf: true }]), /Nur ein Gesellschafter/);
  // Eine noch unvollständige Verteilung bleibt speicherbar.
  assert.equal(partnersValidationError([{ name: 'A', sharePercent: 60 }]), null);
});

test('Unvollständige Gewinnverteilungen werden benannt', () => {
  assert.deepEqual(partnershipProblems(half), []);
  assert.ok(partnershipProblems([{ name: 'A', sharePercent: 100, isSelf: true }]).some(item => item.includes('zwei Gesellschafter')));
  assert.ok(partnershipProblems([{ name: 'A', sharePercent: 60, isSelf: true }, { name: 'B', sharePercent: 30 }])
    .some(item => item.includes('90 % statt 100 %')));
  assert.ok(partnershipProblems([{ name: 'A', sharePercent: 50 }, { name: 'B', sharePercent: 50 }]).some(item => item.includes('selbst')));
  assert.ok(partnershipProblems([{ name: 'A', isSelf: true }, { name: 'B', sharePercent: 50 }]).some(item => item.includes('Gewinnanteil')));
});

test('Gewinn wird centgenau nach Anteilen verteilt', () => {
  const parts = splitByShares(100, [{ name: 'A', sharePercent: 33.33 }, { name: 'B', sharePercent: 33.33 }, { name: 'C', sharePercent: 33.34 }]);
  assert.deepEqual(parts.map(item => item.amount), [33.33, 33.33, 33.34]);
  assert.deepEqual(normalizePartners('[{"name":" A ","sharePercent":"40"}]'), [{ id: 'partner-1', name: 'A', sharePercent: 40, isSelf: false }]);
});

test('Frist der Feststellungserklärung verschiebt sich vom Wochenende auf Montag', () => {
  assert.equal(partnershipFilingDeadline(2025), '2026-07-31');
  assert.equal(partnershipFilingDeadline(2026), '2027-08-02');
});

test('GbR: Gewerbesteuer einmal auf den Gesellschaftsgewinn, Einkommensteuer auf den eigenen Anteil', () => {
  const sole = run({});
  const gbr = run({ legalForm: 'gbr', partners: half });
  assert.equal(gbr.profitAnnual, sole.profitAnnual);
  // Freibetrag 24.500 € einmal für die Gesellschaft: (108.900 − 24.500) × 3,5 % × 400 %.
  assert.equal(gbr.taxes.tradeAssessment, 2954);
  assert.equal(gbr.taxes.tradeTax, 11816);
  assert.equal(gbr.taxes.tradeTax, sole.taxes.tradeTax);
  // § 35 EStG: halber Messbetrag × 4,0, gedeckelt durch die halbe Gewerbesteuer.
  assert.equal(gbr.taxes.tradeCredit, 5908);
  assert.ok(gbr.taxes.taxableIncome < sole.taxes.taxableIncome / 2 + 1000);
  assert.ok(gbr.taxes.incomeTax < sole.taxes.incomeTax);
  assert.equal(gbr.partnership.complete, true);
  assert.equal(gbr.partnership.ownSharePercent, 50);
  assert.equal(gbr.partnership.ownProfit, 54477.61);
  assert.deepEqual(gbr.partnership.partners.map(item => item.profit), [54477.61, 54477.61]);
  assert.equal(gbr.partnership.filingDeadline, '2027-08-02');
  assert.ok(gbr.calculationSteps.some(step => step.label === 'Davon Ihr Gewinnanteil' && step.amount === 54477.61));
  assert.ok(gbr.warnings.some(item => item.includes('Gewinnanteil von 50 %')));
  assert.ok(gbr.warnings.some(item => item.includes('Gewerbesteuer schuldet die Gesellschaft')));
  assert.equal(sole.partnership, null);
});

test('GbR: Sozialbeiträge und KV/RV-Schwellen richten sich nach dem eigenen Anteil', () => {
  const gkv = { healthInsurance: 'gkv_voluntary', healthNoticeMonthly: 0, careNoticeMonthly: 0 };
  const sole = run(gkv);
  const gbr = run({ ...gkv, legalForm: 'partnership', partners: [{ name: 'A', sharePercent: 25, isSelf: true }, { name: 'B', sharePercent: 75 }] });
  assert.ok(gbr.social.total < sole.social.total);
  const kv = gbr.thresholds.find(item => item.id === 'kv');
  const trade = gbr.thresholds.find(item => item.id === 'trade');
  assert.equal(kv.value, gbr.partnership.ownProfit);
  assert.equal(trade.value, gbr.profitAnnual);
});

test('GbR ohne vollständige Verteilung rechnet wie bisher und weist darauf hin', () => {
  const sole = run({});
  const gbr = run({ legalForm: 'gbr', partners: [{ name: 'Anna', sharePercent: 100, isSelf: true }] });
  assert.equal(gbr.taxes.total, sole.taxes.total);
  assert.equal(gbr.partnership.complete, false);
  assert.equal(gbr.partnership.ownProfit, null);
  assert.ok(gbr.partnership.problems.length > 0);
  assert.ok(gbr.warnings.some(item => item.includes('ohne vollständige Gewinnverteilung')));
});

test('Freiberufliche GbR zahlt keine Gewerbesteuer und erhält den Abfärbe-Hinweis', () => {
  const gbr = run({ businessKind: 'freelance', legalForm: 'gbr', partners: half });
  assert.equal(gbr.taxes.tradeTax, 0);
  assert.ok(gbr.warnings.some(item => item.includes('§ 15 Abs. 3 Nr. 1 EStG')));
});

test('Company-API weist ungültige Gesellschafter vor Datenbankzugriff ab', async () => {
  const handlers = companyRouter.stack.find(layer => layer.route?.path === '/' && layer.route.methods.put)?.route.stack;
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  const request = { body: { partners: [{ name: 'A', isSelf: true }, { name: 'B', isSelf: true }] }, auth: { workspaceId: 'w', userId: 'u' }, get: () => undefined };
  const next = async (index = 0) => { if (handlers[index]) await handlers[index].handle(request, response, () => next(index + 1)); };
  await next();
  assert.equal(response.statusCode, 400);
  assert.match(response.payload.fieldErrors.partners, /Nur ein Gesellschafter/);
});
