import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bankDayAfter, buildDirectDebitXml, collectionDateError, contributionInvoices, creditorIdError, enrollmentProblem, groupSessions, isBankDay, mandateProblem, netPrices, nextMandateReference,
  periodLabel, planContributions, regularDates, selectContributions, sepaText, validateGroup, validateMandate, validateParticipant, validateSession,
} from '../shared/courses/index.js';
import { calculateDocumentMoney } from '../utils/documentMoney.js';

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const group = (extra = {}) => ({ id: id(1), name: 'Gitarre', startsOn: '2027-01-01', endsOn: null, weekday: 1, startTime: '16:00', endTime: '17:00', intervalWeeks: 1, capacity: null, feeCents: 4500, billingMode: 'monthly', vatMode: 'standard', status: 'active', ...extra });
const participant = (number, customer) => ({ id: id(number), name: `Kind ${number}`, customerId: id(customer) });
const enrollment = (number, participantNumber, extra = {}) => ({ id: id(number), groupId: id(1), participantId: id(participantNumber), startsOn: '2027-01-01', endsOn: null, feeCents: null, status: 'active', ...extra });

test('Regeltermine: Wochentag, Rhythmus, Ende und Lücken im Abfragefenster', () => {
  assert.deepEqual(regularDates(group(), '2027-01-01', '2027-01-31'), ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']);
  // Der Zwei-Wochen-Rhythmus zählt ab dem ersten Termin, nicht ab dem Monatsanfang.
  assert.deepEqual(regularDates(group({ intervalWeeks: 2 }), '2027-02-01', '2027-02-28'), ['2027-02-01', '2027-02-15']);
  assert.deepEqual(regularDates(group({ endsOn: '2027-01-11' }), '2027-01-01', '2027-01-31'), ['2027-01-04', '2027-01-11']);
  assert.deepEqual(regularDates(group({ weekday: null }), '2027-01-01', '2027-01-31'), []);
  // Zeitumstellung verschiebt keinen Tag.
  assert.deepEqual(regularDates(group({ weekday: 7 }), '2027-03-20', '2027-04-05'), ['2027-03-21', '2027-03-28', '2027-04-04']);
});

test('Gespeicherte Termine ersetzen Regeltermine, zusätzliche kommen dazu', () => {
  const stored = [{ id: id(9), groupId: id(1), date: '2027-01-11', startTime: null, endTime: null, status: 'cancelled', extra: false, note: 'Ferien', attendance: [] },
    { id: id(8), groupId: id(1), date: '2027-01-13', startTime: '18:00', endTime: null, status: 'planned', extra: true, note: '', attendance: [] }];
  const sessions = groupSessions(group(), stored, '2027-01-04', '2027-01-18');
  assert.deepEqual(sessions.map(item => [item.date, item.status, item.startTime]), [['2027-01-04', 'planned', '16:00'], ['2027-01-11', 'cancelled', '16:00'], ['2027-01-13', 'planned', '18:00'], ['2027-01-18', 'planned', '16:00']]);
});

test('Anmeldungen: Höchstzahl, Warteliste und Doppelanmeldung', () => {
  const full = { group: group({ capacity: 1 }), enrollments: [enrollment(20, 2)], today: '2027-01-10' };
  assert.match(enrollmentProblem(enrollment(21, 3), full), /voll/);
  assert.equal(enrollmentProblem(enrollment(21, 3, { status: 'waitlist' }), full), null);
  assert.match(enrollmentProblem(enrollment(21, 2, { status: 'waitlist' }), full), /bereits angemeldet/);
  assert.equal(enrollmentProblem(enrollment(21, 3), { ...full, enrollments: [enrollment(20, 2, { endsOn: '2027-01-09' })] }), null);
});

test('Beitragsplan: Zeitraum, Warteliste, eigener Beitrag, Einmalbeitrag und Abgerechnetes', () => {
  const data = { groups: [group()], participants: [participant(2, 50), participant(3, 50)], charges: [], enrollments: [enrollment(20, 2), enrollment(21, 3, { feeCents: 3000 })] };
  assert.deepEqual(planContributions(data, '2027-02').map(line => line.amountCents), [4500, 3000]);
  assert.equal(planContributions(data, '2026-12').length, 0);
  assert.equal(planContributions({ ...data, enrollments: [enrollment(20, 2, { endsOn: '2027-01-31' }), enrollment(21, 3, { status: 'waitlist' })] }, '2027-02').length, 0);
  const charge = { enrollmentId: id(20), period: '2027-02', billedPeriod: '2027-02', amountCents: 4000 };
  const charged = planContributions({ ...data, charges: [charge] }, '2027-02');
  assert.deepEqual([charged[0].charge, charged[0].amountCents], [charge, 4000]);
  assert.match(selectContributions(charged, [{ enrollmentId: id(20) }]).error, /bereits abgerechnet/);
  assert.match(selectContributions(charged, [{ enrollmentId: id(99) }]).error, /neu laden/);
  const once = { ...data, groups: [group({ billingMode: 'once' })], enrollments: [enrollment(20, 2)] };
  assert.equal(planContributions(once, '2027-03')[0].period, 'once');
  const billed = { ...once, charges: [{ enrollmentId: id(20), period: 'once', billedPeriod: '2027-01', amountCents: 4500 }] };
  assert.deepEqual([planContributions(billed, '2027-01').length, planContributions(billed, '2027-03').length], [1, 0]);
  assert.equal(periodLabel('2027-03'), 'März 2027');
});

test('Eine Rechnung je Zahler und Steuerbehandlung', () => {
  const second = group({ id: id(7), name: 'Yoga', vatMode: 'exempt' });
  const lines = planContributions({ groups: [group(), second], participants: [participant(2, 50), participant(3, 50), participant(4, 51)], charges: [],
    enrollments: [enrollment(20, 2), enrollment(21, 3), enrollment(22, 4), enrollment(23, 2, { groupId: id(7) })] }, '2027-02');
  const drafts = contributionInvoices(lines, '2027-02');
  assert.deepEqual(drafts.map(draft => [draft.customerId, draft.vatMode, draft.items.length, draft.totalCents]).sort(), [[id(50), 'exempt', 1, 4500], [id(50), 'standard', 2, 9000], [id(51), 'standard', 1, 4500]].sort());
  assert.equal(drafts.find(draft => draft.vatMode === 'exempt').vatTreatment, 'exempt');
});

test('Vereinbarter Endpreis stimmt bei jedem Betrag auf den Cent', () => {
  for (const taxRate of [19, 7, 0]) {
    for (let cents = 50; cents <= 20_000; cents += 1) {
      const [net] = netPrices([cents], taxRate);
      const money = calculateDocumentMoney({ items: [{ description: 'Beitrag', quantity: 1, unitPrice: net / 100, taxRate }], agreedTotal: cents / 100 });
      assert.equal(Math.round(money.total * 100), cents, `${cents} Cent bei ${taxRate} %`);
      assert.equal(Math.round(money.subtotal * 100) + Math.round(money.taxAmount * 100), cents);
    }
  }
  const several = [4500, 3500, 3999, 1];
  const net = netPrices(several, 19);
  const money = calculateDocumentMoney({ items: net.map(value => ({ description: 'Beitrag', quantity: 1, unitPrice: value / 100, taxRate: 19 })), agreedTotal: 120 });
  assert.equal(money.total, 120);
});

test('Der vereinbarte Endpreis gleicht nie mehr als einen Cent aus', () => {
  const items = [{ description: 'Beitrag', quantity: 1, unitPrice: 100, taxRate: 19 }];
  assert.equal(calculateDocumentMoney({ items, agreedTotal: 119.01 }).total, 119.01);
  assert.equal(calculateDocumentMoney({ items, agreedTotal: 130 }).total, 119);
  assert.equal(calculateDocumentMoney({ items }).total, 119);
});

test('Bankarbeitstage kennen Wochenenden, Ostern und feste Feiertage', () => {
  for (const day of ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2028-05-01', '2028-12-25', '2028-12-26', '2027-02-06']) assert.equal(isBankDay(day), false, day);
  // Regionale Feiertage zählen im SEPA-Verkehr nicht.
  for (const day of ['2027-05-06', '2028-10-03', '2027-03-25']) assert.equal(isBankDay(day), true, day);
  assert.equal(bankDayAfter('2027-03-25', 1), '2027-03-30');
  assert.match(collectionDateError('2027-03-26', '2027-03-20'), /Bankarbeitstag/);
  assert.match(collectionDateError('2027-03-25', '2027-03-25'), /Zukunft/);
  assert.equal(collectionDateError('2027-03-30', '2027-03-25'), null);
});

test('Mandate: IBAN, Gläubiger-ID, Referenz und Ablauf', () => {
  assert.equal(creditorIdError('de98 zzz 0999 9999 999'), null);
  assert.match(creditorIdError('DE97ZZZ09999999999'), /Prüfziffer/);
  const input = { iban: 'DE89 3704 0044 0532 0130 00', accountHolder: 'Erika Muster', reference: 'M-2027-0001', signedOn: '2027-01-05' };
  assert.equal(validateMandate(input, '2027-01-10').data.iban, 'DE89370400440532013000');
  assert.ok(validateMandate({ ...input, iban: 'DE88370400440532013000' }, '2027-01-10').error);
  assert.match(validateMandate({ ...input, iban: 'CH9300762011623852957' }, '2027-01-10').error, /Wirtschaftsraum/);
  assert.ok(validateMandate({ ...input, signedOn: '2027-01-11' }, '2027-01-10').error);
  assert.ok(validateMandate({ ...input, reference: 'Müller' }, '2027-01-10').error);
  assert.equal(nextMandateReference(['M-2027-0009', 'M-2026-0044', 'ALT'], '2027'), 'M-2027-0010');
  const mandate = { signedOn: '2027-01-05', lastCollectedOn: null, status: 'active' };
  assert.equal(mandateProblem(mandate, '2030-01-05'), null);
  assert.match(mandateProblem(mandate, '2030-01-06'), /abgelaufen/);
  assert.equal(mandateProblem({ ...mandate, lastCollectedOn: '2029-06-01' }, '2030-01-06'), null);
  assert.match(mandateProblem({ ...mandate, status: 'revoked' }, '2027-02-01'), /widerrufen/);
});

test('Lastschriftdatei: Summen, Reihenfolge und Zeichensatz', () => {
  const item = { amountCents: 4505, mandateReference: 'M-2027-0001', mandateSignedOn: '2027-01-05', accountHolder: 'Jürgen Groß & Söhne <x>', iban: 'DE89370400440532013000', invoiceNumber: 'RE-2027-001' };
  const xml = buildDirectDebitXml({
    messageId: 'SO-20270110-ABCDEF12', createdAt: '2027-01-10T09:30:00.123Z', collectionDate: '2027-01-15',
    creditor: { name: 'Musikschule Übermut', iban: 'DE02 1203 0000 0000 2020 51', bic: '', creditorId: 'DE98ZZZ09999999999' }, items: [{ ...item, endToEndId: 'A-1' }, { ...item, endToEndId: 'A-2', amountCents: 7 }],
  });
  assert.match(xml, /urn:iso:std:iso:20022:tech:xsd:pain\.008\.001\.08/);
  assert.equal(xml.match(/<CtrlSum>45\.12<\/CtrlSum>/g).length, 2);
  assert.equal(xml.match(/<NbOfTxs>2<\/NbOfTxs>/g).length, 2);
  assert.match(xml, /<InstdAmt Ccy="EUR">0\.07<\/InstdAmt>/);
  assert.match(xml, /<CreDtTm>2027-01-10T09:30:00<\/CreDtTm>/);
  assert.match(xml, /<Nm>Juergen Gross \+ Soehne x<\/Nm>/);
  const order = ['<PmtInfId>', '<PmtMtd>', '<BtchBookg>', '<PmtTpInf>', '<ReqdColltnDt>', '<Cdtr>', '<CdtrAcct>', '<CdtrAgt>', '<ChrgBr>', '<CdtrSchmeId>', '<DrctDbtTxInf>'].map(tag => xml.indexOf(tag));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Jede geöffnete Klammer wird in richtiger Reihenfolge geschlossen.
  const stack = [];
  for (const [, closing, name] of xml.replace(/<\?.*?\?>/, '').matchAll(/<(\/?)([A-Za-z]+)[^>]*>/g)) closing ? assert.equal(stack.pop(), name) : stack.push(name);
  assert.deepEqual(stack, []);
  assert.equal(sepaText('Žofia Łuk – „Test“', 70), 'Zofia Luk - Test');
});

test('Eingaben werden geprüft', () => {
  assert.equal(validateGroup({ name: 'A', startsOn: '2027-01-01', vatMode: 'standard' }).data.billingMode, 'monthly');
  assert.ok(validateGroup({ name: '', startsOn: '2027-01-01', vatMode: 'standard' }).error);
  assert.ok(validateGroup({ name: 'A', startsOn: '2027-02-30', vatMode: 'standard' }).error);
  assert.ok(validateGroup({ name: 'A', startsOn: '2027-01-01' }).error);
  assert.ok(validateGroup({ name: 'A', startsOn: '2027-01-01', vatMode: 'standard', startTime: '17:00', endTime: '16:00' }).error);
  assert.ok(validateGroup({ name: 'A', startsOn: '2027-01-01', vatMode: 'standard', feeCents: 45.5 }).error);
  assert.ok(validateParticipant({ name: 'Mia', customerId: 'x' }, '2027-01-01').error);
  assert.ok(validateSession({ attendance: [{ participantId: id(2), state: 'late' }] }).error);
  assert.ok(validateSession({ attendance: [{ participantId: id(2), state: 'present' }, { participantId: id(2), state: 'absent' }] }).error);
});
