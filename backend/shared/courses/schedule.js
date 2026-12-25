/** Kalenderrechnung für Gruppen. Reine Funktionen auf `YYYY-MM-DD`, ohne Zeitzone. */
const DAY = 86_400_000;
const toTime = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const toDay = time => new Date(time).toISOString().slice(0, 10);

export function isDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(toTime(value)) && toDay(toTime(value)) === value;
}
export const addDays = (day, count) => toDay(toTime(day) + count * DAY);
/** 1 = Montag … 7 = Sonntag. */
export const isoWeekday = day => new Date(toTime(day)).getUTCDay() || 7;

export function monthRange(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period || '')) return null;
  const [year, month] = period.split('-').map(Number);
  return { from: `${period}-01`, to: toDay(Date.UTC(year, month, 0)) };
}

/** Regeltermine einer Gruppe zwischen `from` und `to` (jeweils einschließlich). */
export function regularDates(group, from, to) {
  if (!group.weekday || !isDay(group.startsOn)) return [];
  const first = addDays(group.startsOn, (group.weekday - isoWeekday(group.startsOn) + 7) % 7);
  const end = group.endsOn && group.endsOn < to ? group.endsOn : to;
  const step = 7 * (group.intervalWeeks || 1);
  const skipped = from > first ? Math.ceil((toTime(from) - toTime(first)) / (step * DAY)) : 0;
  const dates = [];
  for (let day = addDays(first, skipped * step); day <= end; day = addDays(day, step)) dates.push(day);
  return dates;
}

/**
 * Termine einer Gruppe. Gespeichert wird ein Termin erst, wenn etwas an ihm hängt
 * (Ausfall, Vermerk, Anwesenheit) oder wenn er zusätzlich zur Regel stattfindet.
 */
export function groupSessions(group, stored, from, to) {
  const byDate = new Map(stored.filter(item => item.groupId === group.id && item.date >= from && item.date <= to).map(item => [item.date, item]));
  for (const date of regularDates(group, from, to)) {
    if (!byDate.has(date)) byDate.set(date, { id: null, groupId: group.id, date, startTime: null, endTime: null, status: 'planned', extra: false, note: '', attendance: [] });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
    .map(item => ({ ...item, startTime: item.startTime || group.startTime || null, endTime: item.endTime || group.endTime || null }));
}

/** Ist die Anmeldung an diesem Tag aktiv? */
export const enrolledOn = (enrollment, day) => enrollment.status === 'active' && enrollment.startsOn <= day && (!enrollment.endsOn || enrollment.endsOn >= day);

function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return toDay(Date.UTC(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1));
}

/** Bankarbeitstag im SEPA-Zahlungsverkehr (TARGET-Kalender). */
export function isBankDay(day) {
  if (isoWeekday(day) > 5 || ['01-01', '05-01', '12-25', '12-26'].includes(day.slice(5))) return false;
  const easter = easterSunday(Number(day.slice(0, 4)));
  return day !== addDays(easter, -2) && day !== addDays(easter, 1);
}
/** Der `count`-te Bankarbeitstag nach `day`. */
export function bankDayAfter(day, count) {
  let result = day;
  for (let left = count; left > 0;) { result = addDays(result, 1); if (isBankDay(result)) left -= 1; }
  return result;
}
export const nextBankDay = day => isBankDay(day) ? day : bankDayAfter(day, 1);
