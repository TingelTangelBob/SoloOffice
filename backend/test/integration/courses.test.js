import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool, query } from '../../database.js';
import backupRouter from '../../routes/backup.js';
import coursesRouter from '../../routes/courses.js';
import directDebitsRouter, { settlementRouter } from '../../routes/directDebits.js';
import { readBackupSnapshot } from '../../services/backupExport.js';
import { deleteInvoice, updateInvoice } from '../../services/invoiceService.js';
import {
  cancelSessions, contributionPreview, courseOverview, deleteEnrollment, listSessions, removeParticipant, runContributions, saveEnrollment, saveGroup, saveParticipant, saveSession,
} from '../../services/courses.js';
import {
  batchFile, cancelBatch, confirmBatch, createBatch, createMandate, directDebitOverview, returnItem, revokeMandate, saveCreditorId,
} from '../../services/directDebits.js';
import { addDays, bankDayAfter, isoWeekday } from '../../shared/courses/index.js';
import { createBackupManifest } from '../../utils/backupIntegrity.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Kurs-Tests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const inA = work => runWithRequestContext({ workspaceId: workspaceA, userId: null }, work);
const inB = work => runWithRequestContext({ workspaceId: workspaceB, userId: null }, work);
const status = code => error => { assert.equal(error.statusCode, code, error.message); return true; };
let today;
let period;
let mother;
let father;
let group;
let children;

const addCustomer = async (number, name) => (await query("INSERT INTO customers (customer_number,name,address,city,postal_code,country) VALUES ($1,$2,'Weg 1','Köln','50667','Deutschland') RETURNING id", [number, name])).rows[0].id;
const groupInput = (extra = {}) => ({ name: 'Gitarre', location: 'Raum 1', startsOn: addDays(today, -60), weekday: isoWeekday(today), startTime: '16:00', endTime: '17:00', capacity: 2, feeCents: 4500, billingMode: 'monthly', vatMode: 'standard', ...extra });
const enroll = (participantId, extra = {}) => saveEnrollment({ groupId: group.id, participantId, startsOn: addDays(today, -60), ...extra });
const openLines = async () => (await contributionPreview(period)).lines.filter(line => !line.charge).map(line => ({ enrollmentId: line.enrollmentId }));
const send = invoiceId => updateInvoice(invoiceId, { status: 'sent' });

before(async () => {
  for (const [id, name] of [[workspaceA, 'Kurse A'], [workspaceB, 'Kurse B']]) {
    await query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3)', [id, name, `courses-${id}`]);
    await runWithRequestContext({ workspaceId: id }, async () => {
      await query(`INSERT INTO company (name,address,city,postal_code,country,phone,email,tax_id,bank_account)
        VALUES ('Musikschule Übermut','Weg 2','Köln','50667','Deutschland','0123','test@example.invalid','DE123456789','DE02120300000000202051')`);
    });
  }
  await inA(async () => {
    ({ today } = await courseOverview());
    period = today.slice(0, 7);
    mother = await addCustomer('K-1', 'Erika Berger');
    father = await addCustomer('K-2', 'Paul Sommer');
    group = await saveGroup(groupInput());
    children = [];
    for (const [customerId, name] of [[mother, 'Mia'], [mother, 'Ben'], [father, 'Emil']]) children.push(await saveParticipant({ customerId, name, birthYear: 2015 }));
  });
});
after(() => cleanupFinanceWorkspaces([workspaceA, workspaceB]));

test('Der letzte Platz geht auch bei gleichzeitigen Anmeldungen nur einmal weg', () => inA(async () => {
  await enroll(children[0].id);
  const results = await Promise.allSettled([enroll(children[1].id), enroll(children[2].id)]);
  assert.deepEqual(results.map(item => item.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(item => item.status === 'rejected').reason.statusCode, 409);
  group = await saveGroup(groupInput({ capacity: 3 }), group.id);
  const { enrollments } = await courseOverview();
  const missing = children.find(child => !enrollments.some(item => item.participantId === child.id));
  await enroll(missing.id);
}));

test('Termine: Anwesenheit, Ausfall und fremde Teilnehmer', () => inA(async () => {
  const session = await saveSession(group.id, today, { status: 'planned', note: '', startTime: '16:00', endTime: '17:00', attendance: [{ participantId: children[0].id, state: 'present' }] });
  assert.deepEqual([session.attendance, session.extra], [[{ participantId: children[0].id, state: 'present' }], false]);
  await assert.rejects(saveSession(group.id, today, { attendance: [{ participantId: randomUUID(), state: 'present' }] }), status(409));
  assert.deepEqual(await cancelSessions(group.id, { from: today, to: addDays(today, 14), note: 'Ferien' }), { cancelled: 2, kept: 1 });
  assert.deepEqual((await listSessions({ groupId: group.id, from: today, to: addDays(today, 21) })).map(item => item.status), ['planned', 'cancelled', 'cancelled', 'planned']);
}));

test('Workspaces sehen nichts voneinander', () => inB(async () => {
  assert.deepEqual((await courseOverview()).groups, []);
  await assert.rejects(saveGroup(groupInput(), group.id), status(404));
  await assert.rejects(saveParticipant({ customerId: mother, name: 'Fremd' }), status(400));
  await assert.rejects(createMandate({ customerId: mother, iban: 'DE89370400440532013000', accountHolder: 'X', reference: 'M-1', signedOn: today }), status(400));
}));

test('Beitragslauf: exakter Endpreis, eine Rechnung je Zahler, nie doppelt', () => inA(async () => {
  const lines = await openLines();
  assert.equal(lines.length, 3);
  const results = await Promise.all([runContributions({ period, lines }), runContributions({ period, lines }).catch(error => { assert.equal(error.statusCode, 409); return { invoices: [], failed: [] }; })]);
  const invoices = results.flatMap(result => result.invoices);
  assert.deepEqual(invoices.map(item => [item.customerName, item.total]).sort(), [['Erika Berger', 90], ['Paul Sommer', 45]]);
  assert.equal((await query('SELECT COUNT(*)::int AS count FROM invoices')).rows[0].count, 2);
  assert.equal((await query('SELECT COUNT(*)::int AS count FROM course_charges')).rows[0].count, 3);
  const amounts = (await query('SELECT total, subtotal, tax_amount FROM invoices WHERE customer_id = $1', [father])).rows[0];
  assert.equal(Math.round(Number(amounts.subtotal) * 100) + Math.round(Number(amounts.tax_amount) * 100), 4500);

  // Ein gelöschter Entwurf gibt den Beitrag wieder frei.
  await deleteInvoice(invoices.find(item => item.customerName === 'Paul Sommer').id);
  const again = await openLines();
  assert.equal(again.length, 1);
  await runContributions({ period, lines: again });
  // Bearbeiten ohne Änderung am Inhalt behält den vereinbarten Betrag.
  const draft = (await query('SELECT id FROM invoices WHERE customer_id = $1', [father])).rows[0].id;
  assert.equal((await updateInvoice(draft, { notes: 'Danke' })).total, 45);
  await assert.rejects(deleteEnrollment(again[0].enrollmentId), status(409));
}));

test('Lastschrift: verschlüsselte IBAN, Datei, Bestätigung und Rückgabe', () => inA(async () => {
  await assert.rejects(saveCreditorId('DE97ZZZ09999999999'), status(400));
  await saveCreditorId('DE98ZZZ09999999999');
  const input = { customerId: mother, iban: 'DE89 3704 0044 0532 0130 00', accountHolder: 'Erika Berger', reference: 'M-1', signedOn: addDays(today, -30) };
  const mandate = await createMandate(input);
  assert.equal(mandate.ibanLast4, '3000');
  assert.ok(!JSON.stringify(await directDebitOverview()).includes('DE89370400440532013000'));
  assert.ok(!(await query('SELECT iban_encrypted FROM sepa_mandates')).rows[0].iban_encrypted.includes('0532013000'));
  await assert.rejects(createMandate({ ...input, reference: 'M-2' }), status(409));
  await createMandate({ ...input, customerId: father, accountHolder: 'Paul Sommer', reference: 'M-2' });

  const ids = (await query('SELECT id, customer_id FROM invoices ORDER BY total')).rows;
  const collectionDate = bankDayAfter(today, 3);
  await assert.rejects(createBatch({ collectionDate, invoiceIds: [ids[0].id] }), status(409));
  for (const { id } of ids) await send(id);
  assert.equal((await directDebitOverview()).invoices.length, 2);

  const invoiceIds = ids.map(row => row.id);
  const attempts = await Promise.allSettled([createBatch({ collectionDate, invoiceIds }), createBatch({ collectionDate, invoiceIds })]);
  assert.deepEqual(attempts.map(item => item.status).sort(), ['fulfilled', 'rejected']);
  let batch = attempts.find(item => item.status === 'fulfilled').value;
  await cancelBatch(batch.id);
  await assert.rejects(batchFile(batch.id), status(409));
  batch = await createBatch({ collectionDate, invoiceIds });
  const { xml } = await batchFile(batch.id);
  assert.match(xml, /<CtrlSum>135\.00<\/CtrlSum>/);
  assert.match(xml, /<IBAN>DE89370400440532013000<\/IBAN>/);
  assert.equal((await batchFile(batch.id)).xml, xml);

  // Vor dem Einzugstermin gibt es keinen Eingang.
  await assert.rejects(confirmBatch(batch.id, { paidOn: today }), status(400));
  const paidOn = addDays(today, -1);
  await query('UPDATE direct_debit_batches SET collection_date = $2 WHERE id = $1', [batch.id, paidOn]);
  assert.deepEqual(await confirmBatch(batch.id, { paidOn }), { booked: 2, skipped: [] });
  assert.deepEqual((await query('SELECT DISTINCT status FROM invoices')).rows, [{ status: 'paid' }]);
  await assert.rejects(confirmBatch(batch.id, { paidOn }), status(409));

  const item = (await directDebitOverview()).batches.find(entry => entry.id === batch.id).items.find(entry => entry.customerName === 'Paul Sommer');
  await returnItem(item.id, { returnedOn: today, reason: 'Konto nicht gedeckt', feeCents: 350 });
  const reopened = (await query('SELECT status FROM invoices WHERE id = $1', [item.invoiceId])).rows[0];
  assert.notEqual(reopened.status, 'paid');
  const booked = (await query("SELECT category, amount::float FROM euer_entries WHERE entry_type = 'expense' AND status = 'active'")).rows;
  assert.deepEqual(booked, [{ category: 'bank_fees', amount: 3.5 }]);
  const income = (await query("SELECT SUM(amount)::float AS total FROM euer_entries WHERE entry_type = 'income' AND status = 'active'")).rows[0].total;
  assert.equal(income, 90);
  await assert.rejects(returnItem(item.id, { returnedOn: today }), status(409));
  await revokeMandate((await directDebitOverview()).mandates.find(entry => entry.reference === 'M-2').id);
  assert.equal((await directDebitOverview()).invoices.length, 0);
}));

test('Teilnehmer mit Rechnungen werden anonymisiert, andere gelöscht', () => inA(async () => {
  assert.deepEqual(await removeParticipant(children[2].id), { result: 'anonymized' });
  const other = await saveParticipant({ customerId: father, name: 'Nur kurz da' });
  assert.deepEqual(await removeParticipant(other.id), { result: 'deleted' });
  const { participants } = await courseOverview();
  assert.equal(participants.find(item => item.id === children[2].id).name, 'Gelöschter Teilnehmer');
}));

test('Ohne Freischaltung gesperrt, Abschluss laufender Einzüge bleibt möglich', async () => {
  for (const router of [coursesRouter, directDebitsRouter]) {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
    await inB(() => router.stack.find(layer => !layer.route).handle({ method: 'GET', auth: { workspaceId: workspaceB } }, response, () => { response.passed = true; }));
    assert.deepEqual([response.statusCode, response.passed], [403, undefined]);
  }
  assert.ok(settlementRouter.stack.every(layer => layer.route));
});

test('Backup und Wiederherstellung behalten Kurse, Mandate und Einzüge', () => inA(async () => {
  const tables = ['company', 'customers', 'invoices', 'invoice_items', 'euer_entries', 'course_groups', 'course_participants', 'course_enrollments', 'course_sessions', 'course_attendance', 'course_charges', 'sepa_mandates', 'direct_debit_batches', 'direct_debit_items'];
  const client = await pool.connect();
  let data;
  try { ({ data } = await readBackupSnapshot(client, tables)); } finally { client.release(); }
  const counts = async () => Object.fromEntries(await Promise.all(tables.map(async table => [table, (await query(`SELECT COUNT(*)::int AS count FROM ${table}`)).rows[0].count])));
  const before = await counts();
  const overviewBefore = await directDebitOverview();
  for (const table of tables.slice(5)) assert.ok(before[table] > 0, `${table} ist leer`);
  const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
  const restore = backupRouter.stack.find(layer => layer.route?.path === '/restore').route.stack.at(-1).handle;
  await restore({ auth: { workspaceId: workspaceA }, body: { backupData: { version: '3.0', workspaceId: workspaceA, data, manifest: createBackupManifest(data) } }, requestId: 'courses-test' }, response);
  assert.equal(response.statusCode, 200, response.payload?.message);
  assert.deepEqual(await counts(), before);
  assert.deepEqual(await directDebitOverview(), overviewBefore);
}));
