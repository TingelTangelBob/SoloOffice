/**
 * „Kurse & Unterricht“ im Demo-Modus. Regeln und Berechnungen kommen aus
 * `backend/shared/courses`, hier liegt nur die Ablage im Browser.
 */
import {
  addDays, buildDirectDebitXml, collectionDateError, collectionNotice, contributionInvoices, creditorIdError, creditorProblem, enrolledOn, enrollmentProblem,
  groupSessions, isDay, isoWeekday, mandateExpiresOn, mandateProblem, monthRange, nextMandateReference, periodLabel, planContributions, regularDates, selectContributions,
  validateEnrollment, validateGroup, validateMandate, validateParticipant, validateSession,
  type CourseCharge, type CourseEnrollment, type CourseGroup, type CourseGroupInput, type CourseParticipant, type CourseSession, type CourseSessionInput, type Creditor,
} from '../../backend/shared/courses/index.js';
import { generateUUID } from '../utils/uuid';
import type { DirectDebitItem, Mandate } from './coursesApi';

type Row = Record<string, unknown>;
type DemoMandate = Omit<Mandate, 'customerName' | 'expiresOn'> & { iban: string };
type DemoItem = Omit<DirectDebitItem, 'invoiceNumber' | 'customerName'> & { endToEndId: string; mandateId: string; mandateSignedOn: string; accountHolder: string; iban: string; paymentEntryId: string | null };
export interface DemoCourses {
  groups: CourseGroup[]; participants: CourseParticipant[]; enrollments: CourseEnrollment[]; sessions: CourseSession[]; charges: CourseCharge[];
  creditorId: string; mandates: DemoMandate[];
  batches: Array<{ id: string; messageId: string; collectionDate: string; createdAt: string; creditor: Creditor; items: DemoItem[] }>;
}

interface Context {
  courses: DemoCourses | undefined;
  today: string;
  enabled: boolean;
  customers: Row[];
  invoices: Row[];
  company: Row;
  store: (courses: DemoCourses) => void;
  fail: (message: string, status?: number) => never;
  createInvoice: (data: Row) => Row;
  openCents: (invoice: Row) => number;
  pay: (invoice: Row, amountCents: number, day: string) => string;
  voidPayment: (entryId: string, reason: string) => void;
  bookFee: (cents: number, day: string, invoiceNumber: string) => void;
}

function seed(ctx: Context): DemoCourses {
  const { today, customers } = ctx;
  const small = Boolean(ctx.company.isSmallBusiness);
  const start = addDays(today, -70);
  const nextWeekday = (offset: number) => isoWeekday(addDays(today, offset));
  const group = (name: string, location: string, weekday: number, startTime: string, endTime: string, capacity: number | null, feeCents: number): CourseGroup => ({
    id: generateUUID(), name, location, startsOn: start, endsOn: null, weekday, startTime, endTime, intervalWeeks: 1, capacity, feeCents, billingMode: 'monthly',
    vatMode: small ? 'small_business' : 'standard', status: 'active', notes: '',
  });
  const groups = [
    group('Gitarre Anfänger', 'Raum 2', nextWeekday(0), '16:00', '16:45', 5, 4500),
    group('Englisch am Abend', 'Raum 1', nextWeekday(2), '18:30', '20:00', 10, 6900),
    group('Yoga für den Rücken', 'Gemeindesaal', nextWeekday(4), '09:00', '10:15', null, 3900),
  ];
  const names: Array<[string, number | null, number]> = [
    ['Mia Berger', 2015, 0], ['Ben Berger', 2017, 0], ['Emil Sommer', 2014, 1], ['Lina Vogt', 2016, 2], ['Oskar Brandt', 2015, 3], ['Clara Winter', 2016, 4],
    ['Marta Lehmann', null, 5], ['Jakob Seidel', null, 6], ['Helene Roth', null, 7],
  ];
  const participants = names.map(([name, birthYear, index]): CourseParticipant => ({ id: generateUUID(), customerId: String(customers[index % customers.length].id), name, birthYear, notes: '' }));
  const enroll = (participant: number, target: number, status: CourseEnrollment['status'] = 'active', feeCents: number | null = null): CourseEnrollment => ({
    id: generateUUID(), groupId: groups[target].id, participantId: participants[participant].id, startsOn: start, endsOn: null, feeCents, status, createdAt: `${start}T10:00:00.000Z`,
  });
  const enrollments = [enroll(0, 0), enroll(1, 0, 'active', 3500), enroll(2, 0), enroll(3, 0), enroll(4, 0), enroll(5, 0, 'waitlist'), enroll(6, 1), enroll(7, 1), enroll(2, 1), enroll(8, 2), enroll(6, 2)];
  const sessions = groups.flatMap(item => regularDates(item, addDays(today, -28), addDays(today, -1)).map((date, index): CourseSession => ({
    id: generateUUID(), groupId: item.id, date, startTime: null, endTime: null, status: 'planned', extra: false, note: '',
    attendance: enrollments.filter(entry => entry.groupId === item.id && entry.status === 'active').map((entry, position) => ({ participantId: entry.participantId, state: (index + position) % 6 === 5 ? 'excused' : 'present' })),
  })));
  const mandate = (index: number, number: number): DemoMandate => ({
    id: generateUUID(), customerId: String(customers[index % customers.length].id), reference: `M-${today.slice(0, 4)}-${String(number).padStart(4, '0')}`, signedOn: start,
    accountHolder: String(customers[index % customers.length].name), iban: 'DE89370400440532013000', ibanLast4: '3000', status: 'active', revokedOn: null, lastCollectedOn: null,
  });
  return { groups, participants, enrollments, sessions, charges: [], creditorId: 'DE98ZZZ09999999999', mandates: customers.length > 2 ? [mandate(0, 1), mandate(1, 2), mandate(2, 3)] : [], batches: [] };
}

/** Die vollständige IBAN verlässt die Ablage nur in der Datei für die Bank. */
function withoutIban<T extends { iban: string }>(item: T): Omit<T, 'iban'> {
  const result: Partial<T> = { ...item };
  delete result.iban;
  return result as Omit<T, 'iban'>;
}

const sameId = (id: string | undefined) => (item: { id: string | null }) => item.id === id;
const find = <T extends { id: string }>(ctx: Context, list: T[], id: string | undefined): T => list.find(sameId(id)) ?? ctx.fail('Der Eintrag wurde nicht gefunden.', 404);
function checked<T>(ctx: Context, result: { data?: T; error?: string }): T { return result.data ?? ctx.fail(result.error || 'Ungültige Angaben.'); }

export function handleDemoCourses(ctx: Context, method: string, parts: string[], params: URLSearchParams, data: Row): unknown {
  const { fail } = ctx;
  const state = ctx.courses ?? seed(ctx);
  const settling = parts[0] === 'direct-debits' && ['revoke', 'confirm', 'cancel', 'return'].includes(parts[3]);
  if (!ctx.enabled && !settling) fail('Diese Erweiterung ist nicht aktiviert.', 403);
  // Wie im Backend verschwinden Beiträge mit ihrem Entwurf.
  state.charges = state.charges.filter(charge => ctx.invoices.some(invoice => invoice.id === charge.invoiceId));
  const result = parts[0] === 'courses' ? courses(ctx, state, method, parts, params, data) : directDebits(ctx, state, method, parts, data);
  ctx.store(state);
  return result;
}

function courses(ctx: Context, state: DemoCourses, method: string, [, resource, id, sub, day]: string[], params: URLSearchParams, data: Row): unknown {
  const { today, fail } = ctx;
  const customerName = (customerId: string) => String(ctx.customers.find(item => item.id === customerId)?.name ?? '–');
  const withCustomer = (item: CourseParticipant) => ({ ...item, customerName: customerName(item.customerId) });
  const chargedEnrollments = new Set(state.charges.map(item => item.enrollmentId));
  const put = <T extends { id: string }>(list: T[], values: Omit<T, 'id'>): T => {
    if (!id) { const created = { ...values, id: generateUUID() } as T; list.push(created); return created; }
    return Object.assign(find(ctx, list, id), values);
  };

  if (!resource) return { today, groups: state.groups, participants: state.participants.map(withCustomer), enrollments: state.enrollments };

  if (resource === 'sessions' || (resource === 'groups' && sub)) {
    const groupId = resource === 'sessions' ? params.get('groupId') : id;
    const sessionsOf = (from: string, to: string) => state.groups.filter(group => groupId ? group.id === groupId : group.status === 'active')
      .flatMap(group => groupSessions(group, state.sessions, from, to).map(session => ({ ...session, groupName: group.name, location: group.location })))
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.startTime).localeCompare(String(b.startTime)));
    if (resource === 'sessions') return sessionsOf(params.get('from') ?? today, params.get('to') ?? today);
    const group = find(ctx, state.groups, id);
    const write = (date: string, values: CourseSessionInput) => {
      const session: CourseSession = {
        ...values, groupId: group.id, date, extra: !regularDates(group, date, date).length, id: generateUUID(),
        startTime: values.startTime === group.startTime ? null : values.startTime, endTime: values.endTime === group.endTime ? null : values.endTime,
        attendance: values.status === 'planned' ? values.attendance : [],
      };
      state.sessions = [...state.sessions.filter(item => item.groupId !== group.id || item.date !== date), session];
    };
    if (sub === 'cancel-sessions') {
      const from = String(data.from); const to = String(data.to);
      if (!isDay(from) || !isDay(to) || to < from) fail('Bitte einen gültigen Zeitraum angeben.');
      const kept = state.sessions.filter(item => item.groupId === group.id && item.date >= from && item.date <= to && item.attendance.length).map(item => item.date);
      const dates = regularDates(group, from, to).filter(date => !kept.includes(date));
      dates.forEach(date => write(date, { status: 'cancelled', note: String(data.note || ''), startTime: null, endTime: null, attendance: [] }));
      return { cancelled: dates.length, kept: kept.length };
    }
    if (method === 'DELETE') { state.sessions = state.sessions.filter(item => item.groupId !== group.id || item.date !== day || !item.extra); return undefined; }
    const values = checked(ctx, validateSession(data));
    if (values.attendance.some(item => !state.enrollments.some(entry => entry.groupId === group.id && entry.participantId === item.participantId && enrolledOn(entry, day)))) fail('Mindestens ein Teilnehmer ist an diesem Tag nicht angemeldet.', 409);
    write(day, values);
    return sessionsOf(day, day)[0];
  }

  if (resource === 'groups') {
    if (method === 'DELETE') {
      if (state.enrollments.some(item => item.groupId === id)) fail('Die Gruppe hat Anmeldungen. Archivieren Sie sie, damit Anwesenheit und Beiträge nachvollziehbar bleiben.', 409);
      state.groups = state.groups.filter(item => item.id !== id); state.sessions = state.sessions.filter(item => item.groupId !== id);
      return undefined;
    }
    const values: CourseGroupInput = checked(ctx, validateGroup(data));
    if (id && find(ctx, state.groups, id).billingMode !== values.billingMode && state.enrollments.some(item => item.groupId === id && chargedEnrollments.has(item.id))) fail('Die Beitragsart lässt sich nicht mehr ändern, weil für diese Gruppe schon Beiträge abgerechnet sind. Legen Sie dafür eine neue Gruppe an.', 409);
    return put(state.groups, values);
  }

  if (resource === 'participants') {
    if (method !== 'DELETE') return withCustomer(put(state.participants, checked(ctx, validateParticipant(data, today))));
    const participant = find(ctx, state.participants, id);
    const charged = state.enrollments.some(item => item.participantId === id && chargedEnrollments.has(item.id));
    state.enrollments = state.enrollments.filter(item => item.participantId !== id || chargedEnrollments.has(item.id));
    state.sessions = state.sessions.map(item => ({ ...item, attendance: item.attendance.filter(entry => entry.participantId !== id) }));
    if (!charged) { state.participants = state.participants.filter(item => item.id !== id); return { result: 'deleted' }; }
    Object.assign(participant, { name: 'Gelöschter Teilnehmer', birthYear: null, notes: '', anonymized: true });
    state.enrollments.filter(item => item.participantId === id && (!item.endsOn || item.endsOn > today)).forEach(item => { item.endsOn = item.startsOn > today ? item.startsOn : today; });
    return { result: 'anonymized' };
  }

  if (resource === 'enrollments') {
    if (method === 'DELETE') {
      if (chargedEnrollments.has(id)) fail('Für diese Anmeldung sind schon Beiträge abgerechnet. Tragen Sie stattdessen ein Ende ein.', 409);
      state.enrollments = state.enrollments.filter(item => item.id !== id);
      return undefined;
    }
    const values = checked(ctx, validateEnrollment(data));
    const group = find(ctx, state.groups, values.groupId);
    const previous = id ? find(ctx, state.enrollments, id) : null;
    if (previous && chargedEnrollments.has(previous.id) && values.status === 'waitlist') fail('Für diese Anmeldung sind schon Beiträge abgerechnet. Beenden Sie sie stattdessen.', 409);
    const sameSeat = previous?.status === 'active' && values.status === 'active';
    const problem = enrollmentProblem(values, { group: previous ? { ...group, status: 'active', capacity: sameSeat ? null : group.capacity } : group, enrollments: state.enrollments, today, exceptId: id ?? null });
    if (problem) fail(problem, 409);
    return put(state.enrollments, { ...values, createdAt: previous?.createdAt ?? new Date().toISOString() });
  }

  const invoiceOf = (charge: CourseCharge) => ctx.invoices.find(item => item.id === charge.invoiceId);
  const credited = (invoiceId: string) => ctx.invoices.some(item => item.documentType === 'credit_note' && item.referenceInvoiceId === invoiceId && item.status !== 'draft');
  if (resource === 'charges') {
    const charge = find(ctx, state.charges, id);
    if (!credited(charge.invoiceId)) fail('Der Beitrag lässt sich erst wieder freigeben, wenn die Rechnung per Gutschrift storniert ist.', 409);
    state.charges = state.charges.filter(item => item !== charge);
    return undefined;
  }

  if (resource === 'contributions') {
    const period = String(method === 'GET' ? params.get('period') : data.period);
    if (!monthRange(period)) fail('Bitte einen Monat auswählen.');
    const charges = state.charges.map(charge => ({ ...charge, invoiceNumber: String(invoiceOf(charge)?.invoiceNumber ?? ''), credited: credited(charge.invoiceId) }));
    const mandateOf = (customerId: string) => state.mandates.find(item => item.customerId === customerId && item.status === 'active');
    const lines = planContributions({ groups: state.groups, participants: state.participants, enrollments: state.enrollments, charges }, period)
      .map(line => ({ ...line, customerName: customerName(line.customerId), directDebit: !mandateProblem(mandateOf(line.customerId), today) }));
    if (method === 'GET') return { period, creditorId: state.creditorId || null, lines };
    const selection = selectContributions(lines, data.lines);
    if (!selection.lines) return fail(selection.error, 409);
    const collectionDate = data.collectionDate ? String(data.collectionDate) : null;
    const dateProblem = collectionDate && collectionDateError(collectionDate, today);
    if (dateProblem) fail(dateProblem);
    const invoices = contributionInvoices(selection.lines, period).map(draft => {
      const mandate = collectionDate ? mandateOf(draft.customerId) : undefined;
      const invoice = ctx.createInvoice({
        customerId: draft.customerId, items: draft.items, vatTreatment: draft.vatTreatment, agreedTotal: draft.totalCents / 100, issueDate: data.issueDate || today,
        ...(collectionDate && mandate && !mandateProblem(mandate, collectionDate) ? { dueDate: collectionDate, notes: collectionNotice({ collectionDate, mandateReference: mandate.reference, creditorId: state.creditorId }) } : {}),
      });
      draft.lines.forEach(line => state.charges.push({ id: generateUUID(), enrollmentId: line.enrollmentId, period: line.period, billedPeriod: period, amountCents: line.amountCents, invoiceId: String(invoice.id) }));
      return { id: invoice.id, invoiceNumber: invoice.invoiceNumber, customerName: customerName(draft.customerId), total: invoice.total };
    });
    return { period, label: periodLabel(period), invoices, failed: [] };
  }
  return fail('Diese Funktion gibt es nicht.', 404);
}

function directDebits(ctx: Context, state: DemoCourses, method: string, [, resource, id, action]: string[], data: Row): unknown {
  const { today, fail } = ctx;
  const customerName = (customerId: unknown) => String(ctx.customers.find(item => item.id === customerId)?.name ?? '–');
  const creditor: Creditor = { name: String(ctx.company.name || ''), iban: String(ctx.company.bankAccount || ''), bic: String(ctx.company.bic || ''), creditorId: state.creditorId };
  const invoiceOf = (invoiceId: string) => ctx.invoices.find(item => item.id === invoiceId) ?? {};
  const mandateOf = (customerId: unknown) => state.mandates.find(item => item.customerId === customerId && item.status === 'active');
  const show = (item: DemoMandate) => ({ ...withoutIban(item), customerName: customerName(item.customerId), expiresOn: mandateExpiresOn(item) });

  if (!resource) {
    const submitted = new Set(state.batches.flatMap(batch => batch.items).filter(item => item.status === 'submitted').map(item => item.invoiceId));
    return {
      today, creditor: { ...creditor, problem: creditorProblem(creditor) }, encryptionReady: true, nextReference: nextMandateReference(state.mandates.map(item => item.reference), today.slice(0, 4)),
      mandates: state.mandates.map(show),
      invoices: ctx.invoices.filter(item => item.documentType !== 'credit_note' && !['draft', 'paid'].includes(String(item.status)) && mandateOf(item.customerId) && !submitted.has(String(item.id))
        && !ctx.invoices.some(note => note.documentType === 'credit_note' && note.referenceInvoiceId === item.id && note.status !== 'draft'))
        .map(item => ({ id: item.id, invoiceNumber: item.invoiceNumber, customerId: item.customerId, customerName: item.customerName, dueDate: String(item.dueDate).slice(0, 10), amountCents: ctx.openCents(item), problem: mandateProblem(mandateOf(item.customerId), today) }))
        .filter(item => item.amountCents > 0),
      batches: state.batches.map(batch => ({ ...batch, items: batch.items.map(item => ({ ...withoutIban(item), invoiceNumber: invoiceOf(item.invoiceId).invoiceNumber, customerName: invoiceOf(item.invoiceId).customerName })) })),
    };
  }
  if (resource === 'creditor-id') {
    const problem = creditorIdError(data.creditorId);
    if (problem) fail(problem);
    state.creditorId = String(data.creditorId).replace(/\s/g, '').toUpperCase();
    return undefined;
  }
  if (resource === 'mandates') {
    if (action === 'revoke') { Object.assign(find(ctx, state.mandates, id), { status: 'revoked', revokedOn: today }); return undefined; }
    const values = checked(ctx, validateMandate(data, today));
    if (mandateOf(data.customerId)) fail('Dieser Zahler hat bereits ein Mandat. Widerrufen Sie es zuerst.', 409);
    if (state.mandates.some(item => item.reference === values.reference)) fail('Diese Mandatsreferenz gibt es schon.', 409);
    const mandate: DemoMandate = { ...values, id: generateUUID(), customerId: String(data.customerId), ibanLast4: values.iban.slice(-4), status: 'active', revokedOn: null, lastCollectedOn: null };
    state.mandates.push(mandate);
    return show(mandate);
  }
  if (resource === 'batches' && !id) {
    const collectionDate = String(data.collectionDate);
    const problem = creditorProblem(creditor) || collectionDateError(collectionDate, today);
    if (problem) fail(problem);
    const messageId = `SO-${today.replaceAll('-', '')}-${generateUUID().slice(0, 8).toUpperCase()}`;
    const items = (data.invoiceIds as string[]).map((invoiceId, index): DemoItem => {
      const mandate = mandateOf(invoiceOf(invoiceId).customerId);
      if (!mandate) return fail('Mindestens ein Zahler hat kein Mandat.', 409);
      return {
        id: generateUUID(), invoiceId, amountCents: ctx.openCents(invoiceOf(invoiceId)), ibanLast4: mandate.ibanLast4, mandateReference: mandate.reference, status: 'submitted', paidOn: null, returnedOn: null, returnReason: '',
        endToEndId: `${messageId}-${index + 1}`, mandateId: mandate.id, mandateSignedOn: mandate.signedOn, accountHolder: mandate.accountHolder, iban: mandate.iban, paymentEntryId: null,
      };
    });
    const batch = { id: generateUUID(), messageId, collectionDate, createdAt: new Date().toISOString(), creditor, items };
    state.batches.unshift(batch);
    return { id: batch.id, messageId };
  }
  if (resource === 'batches') {
    const batch = find(ctx, state.batches, id);
    const open = batch.items.filter(item => item.status === 'submitted');
    if (action === 'file' && method === 'GET') return { filename: `lastschrift-${batch.messageId}.xml`, xml: buildDirectDebitXml({ ...batch, items: batch.items.map(item => ({ ...item, invoiceNumber: String(invoiceOf(item.invoiceId).invoiceNumber) })) }) };
    if (!open.length) fail('In dieser Datei ist kein Einzug mehr offen.', 409);
    if (action === 'cancel') { open.forEach(item => { item.status = 'cancelled'; }); return undefined; }
    const paidOn = String(data.paidOn);
    if (!isDay(paidOn) || paidOn < batch.collectionDate || paidOn > today) fail('Das Datum des Zahlungseingangs muss zwischen dem Einzugstermin und heute liegen.');
    const skipped: string[] = [];
    let booked = 0;
    for (const item of open) {
      const invoice = invoiceOf(item.invoiceId);
      const cents = Math.min(ctx.openCents(invoice), item.amountCents);
      if (cents < item.amountCents) skipped.push(String(invoice.invoiceNumber));
      if (cents) { item.paymentEntryId = ctx.pay(invoice, cents, paidOn); booked += 1; }
      Object.assign(item, { status: 'paid', paidOn });
      const mandate = state.mandates.find(sameId(item.mandateId));
      if (mandate) mandate.lastCollectedOn = batch.collectionDate;
    }
    return { booked, skipped };
  }
  if (resource === 'items') {
    const item = find(ctx, state.batches.flatMap(batch => batch.items), id);
    const returnedOn = String(data.returnedOn);
    if (!['submitted', 'paid'].includes(item.status)) fail('Dieser Einzug ist bereits abgeschlossen.', 409);
    if (!isDay(returnedOn) || returnedOn > today || (item.paidOn && returnedOn < item.paidOn)) fail('Das Datum der Rücklastschrift ist ungültig.');
    if (item.paymentEntryId) ctx.voidPayment(item.paymentEntryId, `Rücklastschrift vom ${returnedOn}`);
    if (Number(data.feeCents) > 0) ctx.bookFee(Number(data.feeCents), returnedOn, String(invoiceOf(item.invoiceId).invoiceNumber));
    const previousYear = Boolean(item.paymentEntryId && item.paidOn && item.paidOn.slice(0, 4) !== returnedOn.slice(0, 4));
    Object.assign(item, { status: 'returned', returnedOn, returnReason: String(data.reason || '') });
    return { previousYear };
  }
  return fail('Diese Funktion gibt es nicht.', 404);
}

