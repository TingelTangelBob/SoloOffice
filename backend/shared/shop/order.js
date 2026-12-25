/**
 * Einheitliches Format für Bestellungen und Erstattungen aus jedem Shop (SO-113).
 * Alle Beträge sind Endpreise in Cent, Rabatte sind bereits abgezogen.
 * Beschreibung für Entwickler: docs/shop-schnittstelle.md
 */
import { countryCodeOf } from '../vat/treatment.js';

export const MAX_ORDER_LINES = 500;
const MAX_CENTS = 999_999_999;
const DAY = /^\d{4}-\d{2}-\d{2}/;

/** Kalendertag aus einem Datum oder Zeitstempel. Es zählt der Tag, den der Shop angibt. */
export function dayOf(value) {
  if (typeof value !== 'string' || !DAY.test(value)) return null;
  const day = value.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ? null : day;
}

class FieldError extends Error {}
const wrong = (field, message) => { throw new FieldError(`${field}: ${message}`); };

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) wrong(field, 'Objekt erwartet.');
  return value;
}
function text(value, field, max, { required = false } = {}) {
  if (value === undefined || value === null || value === '') return required ? wrong(field, 'Pflichtfeld fehlt.') : '';
  if (typeof value !== 'string' && typeof value !== 'number') wrong(field, 'Text erwartet.');
  // Steuerzeichen haben in Belegen und Mails nichts zu suchen.
  const clean = String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (required && !clean) wrong(field, 'Pflichtfeld fehlt.');
  if (clean.length > max) wrong(field, `höchstens ${max} Zeichen.`);
  return clean;
}
function cents(value, field, { min = 0 } = {}) {
  if (!Number.isInteger(value) || value < min || value > MAX_CENTS) wrong(field, `ganze Zahl in Cent ab ${min} erwartet.`);
  return value;
}
function day(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return dayOf(value) || wrong(field, 'Datum im Format JJJJ-MM-TT erwartet.');
}
function moment(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = new Date(value);
  return typeof value === 'string' && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : wrong(field, 'Zeitstempel im ISO-Format erwartet.');
}
function rate(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 30 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) wrong(field, 'Steuersatz in Prozent zwischen 0 und 30 erwartet.');
  return Math.round(value * 100) / 100;
}

function readLines(value, field) {
  if (!Array.isArray(value) || !value.length) wrong(field, 'mindestens eine Position erwartet.');
  if (value.length > MAX_ORDER_LINES) wrong(field, `höchstens ${MAX_ORDER_LINES} Positionen.`);
  return value.map((entry, index) => {
    const at = `${field}[${index}]`;
    const line = object(entry, at);
    const quantity = line.quantity ?? 1;
    if (typeof quantity !== 'number' || !(quantity > 0) || quantity > 1_000_000 || Math.abs(quantity * 100 - Math.round(quantity * 100)) > 1e-6) wrong(`${at}.quantity`, 'Zahl größer 0 mit höchstens zwei Nachkommastellen erwartet.');
    const discountCents = line.discountCents === undefined || line.discountCents === null ? 0 : cents(line.discountCents, `${at}.discountCents`);
    return {
      description: text(line.description, `${at}.description`, 1000, { required: true }),
      quantity, totalCents: cents(line.totalCents, `${at}.totalCents`), taxRate: rate(line.taxRate, `${at}.taxRate`),
      ...(discountCents ? { discountCents } : {}),
    };
  });
}

function readCustomer(value) {
  const customer = object(value, 'customer');
  const country = text(customer.country, 'customer.country', 100);
  const company = text(customer.company, 'customer.company', 200);
  return {
    externalId: text(customer.externalId, 'customer.externalId', 120) || null,
    name: text(customer.name, 'customer.name', 200, { required: !company }), company,
    email: text(customer.email, 'customer.email', 254), phone: text(customer.phone, 'customer.phone', 50),
    address: text(customer.address, 'customer.address', 300), addressSupplement: text(customer.addressSupplement, 'customer.addressSupplement', 300),
    postalCode: text(customer.postalCode, 'customer.postalCode', 20), city: text(customer.city, 'customer.city', 100),
    country: country ? countryCodeOf(country) || wrong('customer.country', 'Ländercode wie DE erwartet.') : 'DE',
    taxId: text(customer.taxId, 'customer.taxId', 50),
  };
}

const guarded = work => {
  try { return { data: work() }; } catch (error) {
    if (error instanceof FieldError) return { error: error.message };
    throw error;
  }
};
const sum = lines => lines.reduce((total, line) => total + line.totalCents, 0);

export function validateShopOrder(input) {
  return guarded(() => {
    const order = object(input, 'Bestellung');
    const externalId = text(order.externalId, 'externalId', 120, { required: true });
    const currency = text(order.currency ?? 'EUR', 'currency', 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) wrong('currency', 'Währungscode wie EUR erwartet.');
    const lines = readLines(order.lines, 'lines');
    const totalCents = cents(order.totalCents, 'totalCents');
    if (sum(lines) !== totalCents) wrong('totalCents', `Die Positionen ergeben ${sum(lines)} Cent, angegeben sind ${totalCents} Cent.`);
    return {
      externalId, orderNumber: text(order.orderNumber, 'orderNumber', 60) || externalId, currency,
      orderedOn: day(order.orderedOn, 'orderedOn'), paidOn: day(order.paidOn, 'paidOn'), shippedOn: day(order.shippedOn, 'shippedOn'),
      cancelled: order.cancelled === true, updatedAt: moment(order.updatedAt, 'updatedAt'),
      customer: readCustomer(order.customer), lines, totalCents,
    };
  });
}

export function validateShopRefund(input) {
  return guarded(() => {
    const refund = object(input, 'Erstattung');
    const totalCents = cents(refund.totalCents, 'totalCents', { min: 1 });
    const lines = refund.lines === undefined || refund.lines === null ? null : readLines(refund.lines, 'lines');
    if (lines && sum(lines) !== totalCents) wrong('totalCents', `Die Positionen ergeben ${sum(lines)} Cent, angegeben sind ${totalCents} Cent.`);
    return {
      externalId: text(refund.externalId, 'externalId', 120, { required: true }),
      refundedOn: day(refund.refundedOn, 'refundedOn'), reason: text(refund.reason, 'reason', 300), totalCents, lines,
    };
  });
}

/** Was eine ausgestellte Rechnung ausmacht. Ändert sich das später, passt die Rechnung nicht mehr zur Bestellung. */
export function orderFingerprint(order) {
  return JSON.stringify([order.currency, order.totalCents, order.lines.map(line => [line.description, line.quantity, line.totalCents, line.taxRate])]);
}

/**
 * Neue Meldung mit dem gespeicherten Stand zusammenführen. Shops melden mehrfach und nicht
 * immer der Reihe nach: Bezahl- und Versandtag bleiben beim ersten bekannten Wert, eine
 * ältere Meldung ändert den Inhalt nicht mehr.
 */
export function mergeOrder(stored, incoming) {
  if (!stored) return incoming;
  const outdated = stored.updatedAt && incoming.updatedAt && incoming.updatedAt < stored.updatedAt;
  const base = outdated ? stored : incoming;
  return { ...base, paidOn: stored.paidOn || incoming.paidOn, shippedOn: stored.shippedOn || incoming.shippedOn };
}
