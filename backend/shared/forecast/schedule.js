import { assertDateOnly, nextOccurrence, occurrenceOnOrAfter, isRecurringExpenseDue } from '../recurrence.js';

const amount = value => Number.isFinite(Number(value)) ? Number(value) : 0;
// PostgreSQL DATE ist lokale Mitternacht und darf nicht über UTC den Kalendertag wechseln.
const datePart = value => value instanceof Date ? assertDateOnly(value) : String(value || '').slice(0, 10);

/** Gültiger Fixkostenpreis an einem Fälligkeitstag inklusive Preisänderungen. */
export function expensePrice(expense, date) {
  let price = { amount: amount(expense.amountGross ?? expense.amount), taxRate: expense.taxRate == null ? null : amount(expense.taxRate) };
  for (const change of expense.priceChanges || expense.price_changes || []) {
    if (String(change.validFrom) <= date) price = { amount: amount(change.amountGross ?? change.amount), taxRate: change.taxRate == null ? price.taxRate : amount(change.taxRate) };
  }
  return price;
}

/** Alle zulässigen Fälligkeiten einer Fixkostenvorlage im Jahr ab `fromDate`. */
export function dueDates(expense, year, fromDate) {
  const start = datePart(expense.startDate ?? expense.start_date);
  const interval = Math.max(1, Number(expense.intervalCount ?? expense.intervalValue ?? expense.interval_value) || 1);
  const unit = expense.intervalUnit ?? expense.interval_unit ?? (expense.interval === 'yearly' ? 'year' : 'month');
  const recurrenceUnit = unit === 'weeks' ? 'week' : unit === 'months' ? 'month' : unit;
  let due = occurrenceOnOrAfter(start, `${year}-01-01`, interval, recurrenceUnit);
  const list = [];
  for (let count = 0; count < 500 && due.slice(0, 4) === String(year); count += 1) {
    if (due >= fromDate && isRecurringExpenseDue(expense, due)) list.push(due);
    due = nextOccurrence(start, due, interval, recurrenceUnit);
  }
  return list;
}
