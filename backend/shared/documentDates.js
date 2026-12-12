import { addDays } from './recurrence.js';

// Kalendertage addieren, damit die Zeitumstellung die Frist nicht verändert.
export function invoiceDueDate(issueDate, defaultPaymentDays) {
  const days = Number(defaultPaymentDays ?? 30);
  return addDays(issueDate, Number.isInteger(days) && days >= 0 && days <= 3650 ? days : 30);
}

export function quoteValidUntil(issueDate) {
  return issueDate ? addDays(issueDate, 30) : '';
}
