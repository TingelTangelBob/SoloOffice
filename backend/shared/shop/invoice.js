/** Von der Bestellung zur Rechnung und von der Erstattung zur Gutschrift (SO-113). */
import { netPrices } from '../grossPrices.js';

export const GERMAN_RATES = Object.freeze([7, 19]);

const euro = value => `${(value / 100).toFixed(2).replace('.', ',')} €`;
const amount = value => String(value).replace('.', ',');

/** Positionen mit Nettopreisen. Der Endbetrag bleibt durch `agreedTotal` auf den Cent gleich. */
export function documentItems(lines) {
  const items = new Array(lines.length);
  for (const rate of new Set(lines.map(line => line.taxRate))) {
    const group = lines.flatMap((line, index) => line.taxRate === rate ? [{ line, index }] : []);
    const net = netPrices(group.map(({ line }) => line.totalCents), rate);
    group.forEach(({ line, index }, position) => {
      const single = net[position] / line.quantity;
      const divisible = Number.isInteger(line.quantity) && Number.isInteger(single);
      const discount = line.discountCents ? ` (Rabatt ${euro(line.discountCents)} bereits abgezogen)` : '';
      items[index] = {
        description: `${divisible || line.quantity === 1 ? '' : `${amount(line.quantity)} × `}${line.description}${discount}`,
        quantity: divisible ? line.quantity : 1, unitPrice: (divisible ? single : net[position]) / 100, taxRate: rate, order: index + 1,
      };
    });
  }
  return items;
}

/** Kostenlose Beigaben ohne Betrag stehen nicht im Weg, wenn es um Steuersätze geht. */
const chargedRates = lines => [...new Set(lines.filter(line => line.totalCents > 0).map(line => line.taxRate))];

export const SHOP_PROBLEMS = Object.freeze({
  unreadable: { confirmable: false },
  currency: { confirmable: false },
  zero_total: { confirmable: false },
  small_business_tax: { confirmable: false },
  zero_tax: { confirmable: false },
  foreign_rate: { confirmable: false },
  foreign_country: { confirmable: true },
  address_missing: { confirmable: false },
  company_incomplete: { confirmable: false },
  failed: { confirmable: true },
  changed_after_invoice: { confirmable: true },
  cancelled_after_invoice: { confirmable: true },
});

/** Gründe, aus denen aus einer Bestellung nicht von selbst eine Rechnung wird. */
export function orderProblem(order, { isSmallBusiness = false, taxExempt = false } = {}) {
  const problem = (code, message) => ({ code, message, confirmable: SHOP_PROBLEMS[code].confirmable });
  const rates = chargedRates(order.lines);
  if (order.currency !== 'EUR') return problem('currency', `Die Bestellung ist in ${order.currency}. Rechnungen aus dem Shop gehen nur in Euro.`);
  if (order.totalCents === 0) return problem('zero_total', 'Die Bestellung kostet nichts, dafür ist keine Rechnung nötig.');
  if (isSmallBusiness && rates.some(rate => rate > 0)) return problem('small_business_tax', 'Der Shop berechnet Umsatzsteuer, in SoloOffice ist die Kleinunternehmerregelung eingestellt. Eines von beiden ist falsch.');
  if (rates.some(rate => rate > 0 && !GERMAN_RATES.includes(rate))) return problem('foreign_rate', `Der Shop berechnet ${rates.filter(rate => rate > 0 && !GERMAN_RATES.includes(rate)).map(amount).join(' % und ')} % Umsatzsteuer. SoloOffice kennt für Rechnungen aus dem Shop nur deutsche Steuersätze.`);
  if (!isSmallBusiness && !taxExempt && rates.includes(0)) return problem('zero_tax', 'Mindestens eine Position hat keine Umsatzsteuer. Bitte den Steuersatz im Shop prüfen oder die Rechnung von Hand schreiben.');
  const { customer } = order;
  if (order.totalCents > 25_000 && !(customer.address && customer.city)) return problem('address_missing', 'Über 250 € braucht die Rechnung die vollständige Anschrift des Kunden.');
  if (customer.country !== 'DE') return problem('foreign_country', 'Der Kunde sitzt im Ausland. Bitte prüfen, ob deutsche Umsatzsteuer richtig ist (ab 10.000 € im Jahr an Privatkunden in der EU gilt deren Steuersatz).');
  return null;
}

/** Ist der eingestellte Zeitpunkt für die Rechnung erreicht? */
export function invoiceDue(order, trigger) {
  if (trigger === 'paid') return Boolean(order.paidOn);
  if (trigger === 'shipped') return Boolean(order.shippedOn);
  return false;
}

/**
 * Positionen einer Gutschrift. Nennt der Shop keine, reicht der Betrag bei einem einzigen
 * Steuersatz. Bei mehreren ist nur die vollständige Erstattung eindeutig.
 */
export function refundItems(refund, order, remainingCents) {
  if (refund.totalCents > remainingCents) return { problem: { code: 'refund_exceeds', message: `Die Erstattung über ${euro(refund.totalCents)} ist höher als der offene Rechnungsbetrag von ${euro(remainingCents)}.` } };
  if (refund.lines) {
    const known = new Set(order.lines.map(line => line.taxRate));
    if (refund.lines.every(line => known.has(line.taxRate))) return { items: documentItems(refund.lines.filter(line => line.totalCents > 0)) };
  }
  const rates = chargedRates(order.lines);
  if (rates.length === 1) return { items: documentItems([{ description: `Erstattung zu Bestellung ${order.orderNumber}`, quantity: 1, totalCents: refund.totalCents, taxRate: rates[0] }]) };
  if (refund.totalCents === order.totalCents) return { items: documentItems(order.lines.filter(line => line.totalCents > 0)) };
  return { problem: { code: 'refund_rates', message: 'Der Shop nennt nur einen Betrag, die Rechnung hat aber mehrere Steuersätze. Bitte die Gutschrift von Hand schreiben.' } };
}
