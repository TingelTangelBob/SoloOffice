import { isDay } from './schedule.js';
import { VAT_MODES } from './contributions.js';

export const COURSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-9a-f][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function reader(input) {
  const errors = [];
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const value = key => source[key] === '' || source[key] === undefined ? null : source[key];
  return {
    errors, value,
    text(key, label, max, required = false) {
      const raw = value(key);
      if (raw !== null && typeof raw !== 'string') { errors.push(`${label} ist ungültig.`); return ''; }
      const text = (raw || '').trim();
      if (required && !text) errors.push(`Bitte ${label} eingeben.`);
      if (text.length > max) errors.push(`${label} darf höchstens ${max} Zeichen haben.`);
      return text;
    },
    day(key, label, required = false) {
      const raw = value(key);
      if (raw === null) { if (required) errors.push(`Bitte ${label} angeben.`); return null; }
      if (!isDay(raw)) { errors.push(`${label} ist kein gültiges Datum.`); return null; }
      return raw;
    },
    int(key, label, min, max, fallback = null) {
      const raw = value(key);
      if (raw === null) return fallback;
      if (!Number.isInteger(raw) || raw < min || raw > max) { errors.push(`${label} muss zwischen ${min} und ${max} liegen.`); return fallback; }
      return raw;
    },
    time(key, label) {
      const raw = value(key);
      if (raw === null) return null;
      if (typeof raw !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) { errors.push(`${label} ist keine gültige Uhrzeit.`); return null; }
      return raw;
    },
    choice(key, label, options, fallback) {
      const raw = value(key) ?? fallback;
      if (!options.includes(raw)) errors.push(`${label} ist unbekannt.`);
      return raw;
    },
    id(key, message) {
      const raw = value(key);
      if (typeof raw !== 'string' || !COURSE_ID.test(raw)) errors.push(message);
      return raw;
    },
  };
}
const result = (fields, data) => fields.errors.length ? { error: fields.errors[0] } : { data };

export function validateGroup(input) {
  const f = reader(input);
  const data = {
    name: f.text('name', 'Name', 120, true), location: f.text('location', 'Ort', 200),
    startsOn: f.day('startsOn', 'Beginn', true), endsOn: f.day('endsOn', 'Ende'),
    weekday: f.int('weekday', 'Der Wochentag', 1, 7), startTime: f.time('startTime', 'Beginn'), endTime: f.time('endTime', 'Ende'),
    intervalWeeks: f.int('intervalWeeks', 'Der Abstand in Wochen', 1, 8, 1), capacity: f.int('capacity', 'Die Höchstzahl', 1, 1000),
    feeCents: f.int('feeCents', 'Der Beitrag in Cent', 0, 9_999_999, 0),
    billingMode: f.choice('billingMode', 'Die Beitragsart', ['monthly', 'once'], 'monthly'),
    vatMode: f.choice('vatMode', 'Die Umsatzsteuer', Object.keys(VAT_MODES), null),
    status: f.choice('status', 'Der Status', ['active', 'archived'], 'active'), notes: f.text('notes', 'Notiz', 2000),
  };
  if (data.endsOn && data.startsOn && data.endsOn < data.startsOn) f.errors.push('Das Ende darf nicht vor dem Beginn liegen.');
  if (data.startTime && data.endTime && data.endTime <= data.startTime) f.errors.push('Die Gruppe muss nach ihrem Beginn enden.');
  return result(f, data);
}

export function validateParticipant(input, today) {
  const f = reader(input);
  return result(f, {
    customerId: f.id('customerId', 'Bitte auswählen, wer die Rechnung bekommt.'),
    name: f.text('name', 'Name', 160, true),
    birthYear: f.int('birthYear', 'Das Geburtsjahr', 1900, Number(today.slice(0, 4))),
    notes: f.text('notes', 'Notiz', 1000),
  });
}

export function validateEnrollment(input) {
  const f = reader(input);
  const data = {
    groupId: f.id('groupId', 'Bitte eine Gruppe auswählen.'), participantId: f.id('participantId', 'Bitte einen Teilnehmer auswählen.'),
    startsOn: f.day('startsOn', 'Beginn', true), endsOn: f.day('endsOn', 'Ende'),
    feeCents: f.int('feeCents', 'Der Beitrag in Cent', 0, 9_999_999),
    status: f.choice('status', 'Der Status', ['active', 'waitlist'], 'active'),
  };
  if (data.endsOn && data.startsOn && data.endsOn < data.startsOn) f.errors.push('Das Ende darf nicht vor dem Beginn liegen.');
  return result(f, data);
}

export const ATTENDANCE_STATES = Object.freeze({ present: 'Da', absent: 'Fehlt', excused: 'Entschuldigt' });

export function validateSession(input) {
  const f = reader(input);
  const attendance = f.value('attendance') ?? [];
  if (!Array.isArray(attendance) || attendance.length > 1000
    || attendance.some(item => !COURSE_ID.test(String(item?.participantId)) || !Object.hasOwn(ATTENDANCE_STATES, item.state))
    || new Set(attendance.map(item => item.participantId)).size !== attendance.length) f.errors.push('Die Anwesenheit ist ungültig.');
  return result(f, {
    status: f.choice('status', 'Der Status', ['planned', 'cancelled'], 'planned'), note: f.text('note', 'Vermerk', 1000),
    startTime: f.time('startTime', 'Beginn'), endTime: f.time('endTime', 'Ende'),
    attendance: f.errors.length ? [] : attendance.map(({ participantId, state }) => ({ participantId, state })),
  });
}

/** Belegte Plätze zählen auch künftige Anmeldungen, beendete nicht. */
export function takenPlaces(enrollments, groupId, today, exceptId = null) {
  return enrollments.filter(item => item.groupId === groupId && item.id !== exceptId && item.status === 'active' && (!item.endsOn || item.endsOn >= today)).length;
}

/** Fachliche Prüfung einer Anmeldung gegen den Bestand; null heißt in Ordnung. */
export function enrollmentProblem(data, { group, enrollments, today, exceptId = null }) {
  if (group.status === 'archived') return 'Diese Gruppe ist archiviert.';
  if (group.endsOn && data.startsOn > group.endsOn) return 'Die Anmeldung beginnt nach dem Ende der Gruppe.';
  const overlap = enrollments.some(item => item.id !== exceptId && item.groupId === data.groupId && item.participantId === data.participantId
    && (!item.endsOn || item.endsOn >= data.startsOn) && (!data.endsOn || item.startsOn <= data.endsOn));
  if (overlap) return 'Dieser Teilnehmer ist in der Gruppe bereits angemeldet.';
  if (data.status === 'active' && group.capacity && (!data.endsOn || data.endsOn >= today) && takenPlaces(enrollments, group.id, today, exceptId) >= group.capacity) {
    return 'Die Gruppe ist voll. Setzen Sie den Teilnehmer auf die Warteliste oder erhöhen Sie die Höchstzahl.';
  }
  return null;
}
