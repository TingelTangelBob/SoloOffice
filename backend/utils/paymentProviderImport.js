/**
 * Payment-provider adapters describe source data, not tax treatment or bookings.
 * Add another adapter only for a documented and tested export format.
 */
const STRIPE_COLUMNS = [
  'id', 'Created date (UTC)', 'Amount', 'Amount Refunded', 'Currency', 'Captured',
  'Converted Amount', 'Converted Amount Refunded', 'Converted Currency', 'Fee',
  'Refunded date (UTC)', 'Status', 'Taxes On Fee',
];

const value = (row, key) => String(row[key] ?? '').trim();

// Stripe's export contains decimal money values. Reject grouping separators,
// exponents and extra decimal places rather than silently rounding or guessing.
function cents(input) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(input);
  if (!match) return null;
  const result = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(result) ? result : null;
}

function utcDate(input) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(input)) return null;
  const iso = `${input.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === iso.slice(0, 19) ? iso : null;
}

function stripeRow(row, rowNumber) {
  const errors = [];
  const externalId = value(row, 'id');
  const occurredAt = utcDate(value(row, 'Created date (UTC)'));
  const amountCents = cents(value(row, 'Amount'));
  const feeCents = cents(value(row, 'Fee'));
  const refunded = cents(value(row, 'Amount Refunded'));
  const converted = cents(value(row, 'Converted Amount'));
  const convertedRefunded = cents(value(row, 'Converted Amount Refunded'));
  const feeTax = cents(value(row, 'Taxes On Fee'));
  const currency = value(row, 'Currency').toUpperCase();
  if (!externalId || !/^(?:ch|py)_[A-Za-z0-9]+$/.test(externalId)) errors.push('Stripe-Zahlungs-ID fehlt oder ist unbekannt.');
  if (!occurredAt) errors.push('UTC-Zahlungsdatum ist ungültig.');
  if (value(row, 'Status').toLowerCase() !== 'paid' || value(row, 'Captured').toLowerCase() !== 'true') errors.push('Nur erfolgreich eingezogene Zahlungen werden unterstützt.');
  if (currency !== 'EUR' || value(row, 'Converted Currency').toUpperCase() !== 'EUR') errors.push('Nur Zahlungen ohne Währungsumrechnung in EUR werden unterstützt.');
  if (amountCents === null || amountCents <= 0 || converted === null || amountCents !== converted) errors.push('Zahlungsbetrag ist ungültig oder wurde umgerechnet.');
  if (feeCents === null || (amountCents !== null && feeCents > amountCents)) errors.push('Stripe-Gebühr ist ungültig.');
  if (refunded !== 0 || convertedRefunded !== 0 || value(row, 'Refunded date (UTC)')) errors.push('Erstattungen müssen gesondert geprüft werden und werden nicht automatisch importiert.');
  if (feeTax !== 0) errors.push('Steuer auf die Stripe-Gebühr muss gesondert geprüft werden.');
  return {
    rowNumber, externalId, occurredAt, currency, amountCents, feeCents,
    invoiceId: value(row, 'Invoice ID'), customerEmail: value(row, 'Customer Email'), errors,
  };
}

const adapters = {
  stripe: { columns: STRIPE_COLUMNS, parse: stripeRow },
};

/** Detect only a known complete signature; never infer a provider from one column. */
export function detectPaymentProvider(headers) {
  const available = new Set(headers.map(header => String(header).trim()));
  return Object.entries(adapters).find(([, adapter]) => adapter.columns.every(column => available.has(column)))?.[0] ?? null;
}

/** Each row with errors is excluded from automatic import. */
export function normalizePaymentProviderRows(provider, rows) {
  const adapter = adapters[provider];
  if (!adapter) return { provider, rows: [], errors: ['Dieses Zahlungsdienstleisterformat wird nicht unterstützt.'] };
  // Die Oberfläche übergibt die Zeilennummer aus der Datei (_rowNumber), damit
  // Leerzeilen oder eine verschobene Kopfzeile die Vorschau nicht verfälschen.
  const parsed = rows.map((row, index) => {
    const fileRow = Number(row?._rowNumber);
    return adapter.parse(row, Number.isInteger(fileRow) && fileRow > 1 ? fileRow : index + 2);
  });
  const seen = new Map();
  for (const row of parsed) {
    if (!row.externalId) continue;
    const first = seen.get(row.externalId);
    if (first) {
      row.errors.push('Zahlungs-ID kommt in der Datei mehrfach vor.');
      if (!first.errors.includes('Zahlungs-ID kommt in der Datei mehrfach vor.')) first.errors.push('Zahlungs-ID kommt in der Datei mehrfach vor.');
    } else seen.set(row.externalId, row);
  }
  return { provider, rows: parsed, errors: [] };
}

/* ------------------------------------------------------------------ */
/* Doppelzählung mit dem Kontoauszug                                   */
/* ------------------------------------------------------------------ */

const PROVIDER_NAMES = { stripe: 'Stripe' };
const PROVIDER_WORDS = { stripe: /(?:^| )stripe(?: |$)/ };
const DAY_MS = 86400000;

const fold = text => String(text ?? '')
  .toLocaleLowerCase('de-DE')
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();
const dayOf = isoDate => Math.floor(Date.parse(`${String(isoDate).slice(0, 10)}T00:00:00Z`) / DAY_MS);

/**
 * Aktive Einnahmen, die den Anbieter nennen, aber nicht aus seinem Import stammen. Typisch sind
 * Auszahlungen aus dem Kontoauszug-Assistenten: Beschreibung = Gegenstelle, Notiz = „Kontoauszug: …“.
 * Berücksichtigt wird nur der Zeitraum der importierten Zeilen ± `windowDays` Tage.
 */
export function findProviderPayoutIncomeEntries(provider, entries, dates, { windowDays = 14 } = {}) {
  const pattern = PROVIDER_WORDS[provider];
  const days = (dates || []).filter(Boolean).map(dayOf).filter(Number.isFinite);
  if (!pattern || !days.length) return [];
  const from = Math.min(...days) - windowDays;
  const to = Math.max(...days) + windowDays;
  return (entries || []).filter(entry => {
    if (entry.entryType !== 'income' || (entry.status || 'active') !== 'active') return false;
    if (String(entry.externalReference || '').startsWith('psp:v1:')) return false;
    const day = dayOf(entry.entryDate);
    if (!Number.isFinite(day) || day < from || day > to) return false;
    return pattern.test(fold(`${entry.description || ''} ${entry.notes || ''}`));
  });
}

const germanDate = isoDate => String(isoDate).slice(0, 10).split('-').reverse().join('.');
const euro = amount => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(Number(amount) || 0);

/** Hinweise für die Vorschau; sie blockieren die Übernahme nicht. */
export function paymentProviderImportWarnings(provider, entries, dates, options) {
  const found = findProviderPayoutIncomeEntries(provider, entries, dates, options);
  if (!found.length) return [];
  const name = PROVIDER_NAMES[provider] || provider;
  const examples = found.slice(0, 3).map(entry => `„${entry.description}“ am ${germanDate(entry.entryDate)} (${euro(entry.amount)})`).join(', ');
  const more = found.length > 3 ? ` und ${found.length - 3} weitere` : '';
  const count = found.length === 1 ? `Eine Einnahme nennt ${name}` : `${found.length} Einnahmen nennen ${name}`;
  return [`${count}, ${found.length === 1 ? 'stammt' : 'stammen'} aber nicht aus dem ${name}-Import: ${examples}${more}. Das sind wahrscheinlich ${name}-Auszahlungen aus dem Kontoauszug. Mit diesem Import würden die Umsätze doppelt zählen. Bitte prüfen und diese Buchungen stornieren.`];
}
