import { pool, query } from '../database.js';
import { calendarToday } from '../shared/calendarToday.js';
import {
  COURSE_ID, collectionDateError, collectionNotice, contributionInvoices, enrolledOn, enrollmentProblem, groupSessions, isDay,
  addDays, mandateProblem, monthRange, periodLabel, planContributions, regularDates, selectContributions,
  validateEnrollment, validateGroup, validateParticipant, validateSession,
} from '../shared/courses/index.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import { createInvoice } from './invoiceService.js';

const fail = (message, statusCode = 400) => { throw invoiceError(message, statusCode); };
const checked = result => result.error ? fail(result.error) : result.data;
const id = value => COURSE_ID.test(String(value)) ? value : fail('Der Eintrag wurde nicht gefunden.', 404);

export async function companyToday(run = query) {
  const result = await run('SELECT time_zone FROM company LIMIT 1');
  return calendarToday(result.rows[0]?.time_zone);
}

export async function inTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const GROUP_COLUMNS = {
  name: 'name', location: 'location', startsOn: 'starts_on', endsOn: 'ends_on', weekday: 'weekday', startTime: 'start_time', endTime: 'end_time',
  intervalWeeks: 'interval_weeks', capacity: 'capacity', feeCents: 'fee_cents', billingMode: 'billing_mode', vatMode: 'vat_mode', status: 'status', notes: 'notes',
};
const PARTICIPANT_COLUMNS = { customerId: 'customer_id', name: 'name', birthYear: 'birth_year', notes: 'notes' };
const ENROLLMENT_COLUMNS = { groupId: 'group_id', participantId: 'participant_id', startsOn: 'starts_on', endsOn: 'ends_on', feeCents: 'fee_cents', status: 'status' };

async function save(client, table, columns, data, recordId = null) {
  const keys = Object.keys(columns);
  const values = keys.map(key => data[key]);
  const result = recordId
    ? await client.query(`UPDATE ${table} SET ${keys.map((key, index) => `${columns[key]} = $${index + 1}`).join(', ')} WHERE id = $${keys.length + 1} RETURNING id`, [...values, recordId])
    : await client.query(`INSERT INTO ${table} (${keys.map(key => columns[key]).join(', ')}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`, values);
  return result.rows[0]?.id || fail('Der Eintrag wurde nicht gefunden.', 404);
}

// Datumswerte als Text lesen: Hier zählt nur der Kalendertag.
const GROUP_SELECT = `SELECT id, name, location, starts_on::text AS "startsOn", ends_on::text AS "endsOn", weekday, start_time AS "startTime", end_time AS "endTime",
  interval_weeks AS "intervalWeeks", capacity, fee_cents AS "feeCents", billing_mode AS "billingMode", vat_mode AS "vatMode", status, notes FROM course_groups`;
const PARTICIPANT_SELECT = `SELECT p.id, p.customer_id AS "customerId", c.name AS "customerName", p.name, p.birth_year AS "birthYear", p.notes, p.anonymized_at IS NOT NULL AS anonymized
  FROM course_participants p JOIN customers c ON c.id = p.customer_id`;
const ENROLLMENT_SELECT = `SELECT id, group_id AS "groupId", participant_id AS "participantId", starts_on::text AS "startsOn", ends_on::text AS "endsOn", fee_cents AS "feeCents", status,
  created_at AS "createdAt" FROM course_enrollments`;
const CHARGE_SELECT = `SELECT ch.id, ch.enrollment_id AS "enrollmentId", ch.period, ch.billed_period AS "billedPeriod", ch.amount_cents AS "amountCents", ch.invoice_id AS "invoiceId",
  i.invoice_number AS "invoiceNumber", i.status AS "invoiceStatus",
  EXISTS (SELECT 1 FROM invoices n WHERE n.reference_invoice_id = i.id AND n.document_type = 'credit_note' AND n.status <> 'draft') AS credited
  FROM course_charges ch JOIN invoices i ON i.id = ch.invoice_id`;

async function rows(run, sql, params = []) { return (await run(sql, params)).rows; }
async function one(run, select, alias, recordId) {
  return (await rows(run, `${select} WHERE ${alias}id = $1`, [id(recordId)]))[0] || fail('Der Eintrag wurde nicht gefunden.', 404);
}

export async function courseOverview(run = query) {
  const [today, groups, participants, enrollments] = await Promise.all([
    companyToday(run), rows(run, `${GROUP_SELECT} ORDER BY status, lower(name)`), rows(run, `${PARTICIPANT_SELECT} ORDER BY lower(p.name)`),
    rows(run, `${ENROLLMENT_SELECT} ORDER BY created_at, id`),
  ]);
  return { today, groups, participants, enrollments };
}

export async function saveGroup(input, groupId = null) {
  const data = checked(validateGroup(input));
  return inTransaction(async client => {
    if (groupId) {
      const current = await one(client.query.bind(client), GROUP_SELECT, '', groupId);
      const charged = await client.query('SELECT 1 FROM course_charges ch JOIN course_enrollments e ON e.id = ch.enrollment_id WHERE e.group_id = $1 LIMIT 1', [groupId]);
      if (charged.rowCount && current.billingMode !== data.billingMode) fail('Die Beitragsart lässt sich nicht mehr ändern, weil für diese Gruppe schon Beiträge abgerechnet sind. Legen Sie dafür eine neue Gruppe an.', 409);
    }
    return one(client.query.bind(client), GROUP_SELECT, '', await save(client, 'course_groups', GROUP_COLUMNS, data, groupId));
  });
}

export async function deleteGroup(groupId) {
  await inTransaction(async client => {
    await one(client.query.bind(client), GROUP_SELECT, '', groupId);
    const used = await client.query('SELECT 1 FROM course_enrollments WHERE group_id = $1 LIMIT 1', [groupId]);
    if (used.rowCount) fail('Die Gruppe hat Anmeldungen. Archivieren Sie sie, damit Anwesenheit und Beiträge nachvollziehbar bleiben.', 409);
    await client.query('DELETE FROM course_groups WHERE id = $1', [groupId]);
  });
}

export async function saveParticipant(input, participantId = null) {
  return inTransaction(async client => {
    const run = client.query.bind(client);
    const data = checked(validateParticipant(input, await companyToday(run)));
    const customer = await client.query('SELECT 1 FROM customers WHERE id = $1', [data.customerId]);
    if (!customer.rowCount) fail('Der Rechnungsempfänger wurde nicht gefunden.');
    if (participantId && (await one(run, PARTICIPANT_SELECT, 'p.', participantId)).anonymized) fail('Dieser Teilnehmer wurde anonymisiert.', 409);
    return one(run, PARTICIPANT_SELECT, 'p.', await save(client, 'course_participants', PARTICIPANT_COLUMNS, data, participantId));
  });
}

/** Ohne Beiträge wird gelöscht, sonst anonymisiert. Rechnungen bleiben unverändert. */
export async function removeParticipant(participantId) {
  return inTransaction(async client => {
    const run = client.query.bind(client);
    await one(run, PARTICIPANT_SELECT, 'p.', participantId);
    const charged = await client.query('SELECT 1 FROM course_charges ch JOIN course_enrollments e ON e.id = ch.enrollment_id WHERE e.participant_id = $1 LIMIT 1', [participantId]);
    if (!charged.rowCount) {
      await client.query('DELETE FROM course_participants WHERE id = $1', [participantId]);
      return { result: 'deleted' };
    }
    const today = await companyToday(run);
    await client.query("UPDATE course_participants SET name = 'Gelöschter Teilnehmer', birth_year = NULL, notes = '', anonymized_at = NOW() WHERE id = $1", [participantId]);
    await client.query('DELETE FROM course_attendance WHERE participant_id = $1', [participantId]);
    await client.query("DELETE FROM course_enrollments e WHERE participant_id = $1 AND NOT EXISTS (SELECT 1 FROM course_charges ch WHERE ch.enrollment_id = e.id)", [participantId]);
    await client.query('UPDATE course_enrollments SET ends_on = GREATEST(starts_on, $2::date) WHERE participant_id = $1 AND (ends_on IS NULL OR ends_on > $2::date)', [participantId, today]);
    return { result: 'anonymized' };
  });
}

export async function saveEnrollment(input, enrollmentId = null) {
  const data = checked(validateEnrollment(input));
  return inTransaction(async client => {
    const run = client.query.bind(client);
    // Die Gruppe sperren, damit zwei Anmeldungen nicht denselben letzten Platz bekommen.
    await client.query('SELECT id FROM course_groups WHERE id = $1 FOR UPDATE', [data.groupId]);
    const [group, participant, today] = [await one(run, GROUP_SELECT, '', data.groupId), await one(run, PARTICIPANT_SELECT, 'p.', data.participantId), await companyToday(run)];
    if (participant.anonymized) fail('Dieser Teilnehmer wurde anonymisiert.', 409);
    if (enrollmentId) {
      const current = await one(run, ENROLLMENT_SELECT, '', enrollmentId);
      if (current.groupId !== data.groupId || current.participantId !== data.participantId) fail('Gruppe und Teilnehmer einer Anmeldung lassen sich nicht ändern.', 409);
      const charged = await client.query('SELECT 1 FROM course_charges WHERE enrollment_id = $1 LIMIT 1', [enrollmentId]);
      if (charged.rowCount && data.status === 'waitlist') fail('Für diese Anmeldung sind schon Beiträge abgerechnet. Beenden Sie sie stattdessen.', 409);
    }
    const enrollments = await rows(run, `${ENROLLMENT_SELECT} WHERE group_id = $1`, [data.groupId]);
    // Beenden und Bearbeiten geht auch, wenn die Gruppe archiviert oder überbucht ist.
    const previous = enrollments.find(item => item.id === enrollmentId);
    const sameSeat = previous?.status === 'active' && data.status === 'active';
    const problem = enrollmentProblem(data, { group: previous ? { ...group, status: 'active', capacity: sameSeat ? null : group.capacity } : group, enrollments, today, exceptId: enrollmentId });
    if (problem) fail(problem, 409);
    return one(run, ENROLLMENT_SELECT, '', await save(client, 'course_enrollments', ENROLLMENT_COLUMNS, data, enrollmentId));
  });
}

export async function deleteEnrollment(enrollmentId) {
  await inTransaction(async client => {
    await one(client.query.bind(client), ENROLLMENT_SELECT, '', enrollmentId);
    const charged = await client.query('SELECT 1 FROM course_charges WHERE enrollment_id = $1 LIMIT 1', [enrollmentId]);
    if (charged.rowCount) fail('Für diese Anmeldung sind schon Beiträge abgerechnet. Tragen Sie stattdessen ein Ende ein.', 409);
    await client.query('DELETE FROM course_enrollments WHERE id = $1', [enrollmentId]);
  });
}

function range(from, to) {
  if (!isDay(from) || !isDay(to) || to < from || to > addDays(from, 400)) fail('Bitte einen Zeitraum von höchstens 400 Tagen angeben.');
}

export async function listSessions({ groupId = null, from, to }, run = query) {
  range(from, to);
  const groups = groupId ? [await one(run, GROUP_SELECT, '', groupId)] : await rows(run, `${GROUP_SELECT} WHERE status = 'active'`);
  const stored = await rows(run, `SELECT s.id, s.group_id AS "groupId", s.session_date::text AS date, s.start_time AS "startTime", s.end_time AS "endTime", s.status, s.extra, s.note,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('participantId', a.participant_id, 'state', a.state)) FROM course_attendance a WHERE a.session_id = s.id), '[]'::jsonb) AS attendance
    FROM course_sessions s WHERE s.session_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR s.group_id = $3::uuid)`, [from, to, groupId]);
  return groups.flatMap(group => groupSessions(group, stored, from, to).map(session => ({ ...session, groupName: group.name, location: group.location })))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.startTime).localeCompare(String(b.startTime)));
}

async function upsertSession(client, group, day, data) {
  const extra = !regularDates(group, day, day).length;
  // Uhrzeiten nur speichern, wenn sie von der Gruppe abweichen.
  const start = data.startTime === group.startTime ? null : data.startTime;
  const end = data.endTime === group.endTime ? null : data.endTime;
  const result = await client.query(`INSERT INTO course_sessions (group_id, session_date, start_time, end_time, status, extra, note) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (group_id, session_date) DO UPDATE SET start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, status = EXCLUDED.status, note = EXCLUDED.note RETURNING id`,
  [group.id, day, start, end, data.status, extra, data.note]);
  return result.rows[0].id;
}

export async function saveSession(groupId, day, input) {
  if (!isDay(day)) fail('Bitte ein gültiges Datum angeben.');
  const data = checked(validateSession(input));
  await inTransaction(async client => {
    const run = client.query.bind(client);
    const group = await one(run, GROUP_SELECT, '', groupId);
    const enrollments = await rows(run, `${ENROLLMENT_SELECT} WHERE group_id = $1`, [groupId]);
    const allowed = new Set(enrollments.filter(item => enrolledOn(item, day)).map(item => item.participantId));
    if (data.attendance.some(item => !allowed.has(item.participantId))) fail('Mindestens ein Teilnehmer ist an diesem Tag nicht angemeldet. Bitte die Liste neu laden.', 409);
    const sessionId = await upsertSession(client, group, day, data);
    await client.query('DELETE FROM course_attendance WHERE session_id = $1', [sessionId]);
    if (data.status === 'planned') {
      for (const item of data.attendance) await client.query('INSERT INTO course_attendance (session_id, participant_id, state) VALUES ($1,$2,$3)', [sessionId, item.participantId, item.state]);
    }
  });
  return (await listSessions({ groupId, from: day, to: day }))[0];
}

export async function deleteExtraSession(groupId, day) {
  if (!isDay(day)) fail('Bitte ein gültiges Datum angeben.');
  const result = await query('DELETE FROM course_sessions WHERE group_id = $1 AND session_date = $2 AND extra = TRUE', [id(groupId), day]);
  if (!result.rowCount) fail('Nur zusätzliche Termine lassen sich löschen. Regeltermine können ausfallen.', 409);
}

/** Lässt alle Regeltermine eines Zeitraums ausfallen, etwa in den Ferien. */
export async function cancelSessions(groupId, { from, to, note = '' } = {}) {
  range(from, to);
  const { note: text } = checked(validateSession({ note }));
  return inTransaction(async client => {
    const run = client.query.bind(client);
    const group = await one(run, GROUP_SELECT, '', groupId);
    const taken = new Set((await rows(run, `SELECT DISTINCT s.session_date::text AS date FROM course_sessions s JOIN course_attendance a ON a.session_id = s.id
      WHERE s.group_id = $1 AND s.session_date BETWEEN $2 AND $3`, [groupId, from, to])).map(row => row.date));
    const dates = regularDates(group, from, to).filter(day => !taken.has(day));
    for (const day of dates) await upsertSession(client, group, day, { status: 'cancelled', note: text, startTime: group.startTime, endTime: group.endTime });
    return { cancelled: dates.length, kept: taken.size };
  });
}

const MANDATE_SELECT = `SELECT id, customer_id AS "customerId", reference, signed_on::text AS "signedOn", last_collected_on::text AS "lastCollectedOn", status FROM sepa_mandates`;

export async function contributionPreview(period, run = query) {
  if (!monthRange(period)) fail('Bitte einen Monat auswählen.');
  const [groups, participants, enrollments, charges, mandates, company] = await Promise.all([
    rows(run, GROUP_SELECT), rows(run, PARTICIPANT_SELECT), rows(run, ENROLLMENT_SELECT), rows(run, `${CHARGE_SELECT} WHERE ch.period = $1 OR ch.period = 'once'`, [period]),
    rows(run, `${MANDATE_SELECT} WHERE status = 'active'`), rows(run, 'SELECT sepa_creditor_id FROM company LIMIT 1'),
  ]);
  const customerNames = new Map(participants.map(item => [item.customerId, item.customerName]));
  const mandateByCustomer = new Map(mandates.map(item => [item.customerId, item]));
  const today = await companyToday(run);
  return {
    period, creditorId: company[0]?.sepa_creditor_id || null, mandateByCustomer,
    lines: planContributions({ groups, participants, enrollments, charges }, period).map(line => ({
      ...line, customerName: customerNames.get(line.customerId), directDebit: !mandateProblem(mandateByCustomer.get(line.customerId), today),
    })),
  };
}

/**
 * Erstellt die Rechnungsentwürfe eines Monats. Jede Rechnung ist eine eigene
 * Transaktion: Scheitert eine, bleiben die anderen bestehen, und ein zweiter Lauf
 * holt nur das Fehlende nach. Die Eindeutigkeit in `course_charges` verhindert,
 * dass zwei gleichzeitige Läufe denselben Beitrag zweimal berechnen.
 */
export async function runContributions(input = {}) {
  const preview = await contributionPreview(input.period);
  const selection = selectContributions(preview.lines, input.lines);
  if (selection.error) fail(selection.error, 409);
  const today = await companyToday();
  const issueDate = input.issueDate || today;
  if (!isDay(issueDate)) fail('Bitte ein gültiges Rechnungsdatum angeben.');
  const collectionDate = input.collectionDate || null;
  if (collectionDate) {
    const problem = collectionDateError(collectionDate, today) || (collectionDate < issueDate ? 'Der Einzugstermin darf nicht vor dem Rechnungsdatum liegen.' : null);
    if (problem) fail(problem);
    if (!preview.creditorId) fail('Bitte zuerst die Gläubiger-ID unter „Lastschriften“ hinterlegen.', 409);
  }
  const invoices = [];
  const failed = [];
  for (const draft of contributionInvoices(selection.lines, input.period)) {
    const customerName = draft.lines[0].customerName;
    const mandate = collectionDate ? preview.mandateByCustomer.get(draft.customerId) : null;
    const debit = mandate && !mandateProblem(mandate, collectionDate);
    try {
      const invoice = await createInvoice({
        customerId: draft.customerId, items: draft.items, vatTreatment: draft.vatTreatment, agreedTotal: draft.totalCents / 100, issueDate,
        ...(debit ? { dueDate: collectionDate, notes: collectionNotice({ collectionDate, mandateReference: mandate.reference, creditorId: preview.creditorId }) } : {}),
      }, async (client, created) => {
        // Stimmt der Endbetrag nicht auf den Cent, entsteht die Rechnung gar nicht erst.
        if (Math.round(Number(created.total) * 100) !== draft.totalCents) fail('Der Endbetrag weicht vom vereinbarten Beitrag ab.', 409);
        for (const line of draft.lines) {
          await client.query('INSERT INTO course_charges (enrollment_id, period, billed_period, amount_cents, invoice_id) VALUES ($1,$2,$3,$4,$5)',
            [line.enrollmentId, line.period, input.period, line.amountCents, created.id]);
        }
      });
      invoices.push({ id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerName, total: invoice.total });
    } catch (error) {
      if (error.code === 'COMPANY_DATA_INCOMPLETE') throw error;
      const duplicate = error.code === '23505' && error.constraint === 'course_charges_once_per_period';
      if (!duplicate && !(error.statusCode >= 400 && error.statusCode < 500)) throw error;
      failed.push({ customerName, error: duplicate ? 'Mindestens ein Beitrag wurde gerade schon abgerechnet.' : error.message });
    }
  }
  return { period: input.period, label: periodLabel(input.period), invoices, failed };
}

/** Nach einer Stornogutschrift entscheidet der Nutzer, ob der Beitrag wieder offen ist. */
export async function releaseCharge(chargeId) {
  await inTransaction(async client => {
    const charge = await one(client.query.bind(client), CHARGE_SELECT, 'ch.', chargeId);
    if (!charge.credited) fail('Der Beitrag lässt sich erst wieder freigeben, wenn die Rechnung per Gutschrift storniert ist.', 409);
    await client.query('DELETE FROM course_charges WHERE id = $1', [chargeId]);
  });
}

