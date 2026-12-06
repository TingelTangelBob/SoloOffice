/**
 * Vorschlag für fehlende Betragsfelder (Netto, Steuer, Brutto, Satz).
 *
 * Reine Rechenlogik ohne Oberfläche: Aus den Feldern, die der Nutzer selbst gesetzt hat, werden die
 * übrigen abgeleitet. Bewusst eingegebene Werte bleiben unangetastet; geändert werden nur leere
 * oder noch vom Beleg erkannte Felder. Gerundet wird wie in der EÜR (ganze Cent, Brutto bleibt führend).
 */

export type AmountField = 'netAmount' | 'taxAmount' | 'grossAmount' | 'taxRate';
export type AmountValues = Partial<Record<AmountField, number>>;

/** Sätze, die ein abgeleiteter Satz annehmen darf. Alles andere bleibt dem Nutzer überlassen. */
export const SUGGESTED_TAX_RATES = [0, 7, 19] as const;

const toCents = (value: number) => Math.round((value + Number.EPSILON) * 100);
const fromCents = (cents: number) => cents / 100;
const known = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

/** Erkennt den üblichen Satz, wenn die Steuer centgenau (1 Cent Rundung erlaubt) zu Netto passt. */
function matchingRate(netCents: number, taxCents: number): number | undefined {
  if (netCents === 0) return undefined;
  if (taxCents === 0) return 0;
  return SUGGESTED_TAX_RATES.find(rate => rate > 0 && Math.abs(Math.round(netCents * rate / 100) - taxCents) <= 1);
}

function fromNetAndTax(netCents: number, taxCents: number): AmountValues {
  const result: AmountValues = { netAmount: fromCents(netCents), taxAmount: fromCents(taxCents), grossAmount: fromCents(netCents + taxCents) };
  const rate = matchingRate(netCents, taxCents);
  if (rate !== undefined) result.taxRate = rate;
  return result;
}

/** Vollständige Betragsangabe aus mindestens zwei unabhängigen Werten; `null`, wenn sie nicht reichen. */
function solve(values: AmountValues): AmountValues | null {
  const { grossAmount: gross, taxRate: rate, netAmount: net, taxAmount: tax } = values;
  if (known(gross) && known(rate) && rate >= 0) {
    const grossCents = toCents(gross);
    const netCents = Math.round(grossCents / (1 + rate / 100));
    return { grossAmount: fromCents(grossCents), taxRate: rate, netAmount: fromCents(netCents), taxAmount: fromCents(grossCents - netCents) };
  }
  if (known(net) && known(rate) && rate >= 0) {
    const netCents = toCents(net);
    const taxCents = Math.round(netCents * rate / 100);
    return { netAmount: fromCents(netCents), taxRate: rate, taxAmount: fromCents(taxCents), grossAmount: fromCents(netCents + taxCents) };
  }
  if (known(net) && known(gross)) return fromNetAndTax(toCents(net), toCents(gross) - toCents(net));
  if (known(tax) && known(gross)) return fromNetAndTax(toCents(gross) - toCents(tax), toCents(tax));
  if (known(net) && known(tax)) return fromNetAndTax(toCents(net), toCents(tax));
  return null;
}

/** Reihenfolge, in der noch nicht vom Nutzer gesetzte Felder als Stütze dienen, wenn die gesetzten nicht reichen. */
const SUPPORT_ORDER: AmountField[] = ['grossAmount', 'taxRate', 'netAmount', 'taxAmount'];

/**
 * @param values aktuelle Zahlenwerte der Felder; leere oder unlesbare Felder fehlen
 * @param touched Felder, die der Nutzer selbst gesetzt hat (inklusive des gerade geänderten)
 * @returns neue Werte nur für Felder, die nicht in `touched` stehen und sich ableiten lassen
 */
export function suggestMissingAmounts(values: AmountValues, touched: readonly AmountField[]): AmountValues {
  const anchors: AmountValues = {};
  for (const field of touched) if (known(values[field])) anchors[field] = values[field];
  let solved = solve(anchors);
  if (!solved) {
    // Zu wenig eigene Angaben: erkannte, noch nicht angefasste Felder stützen die Rechnung, in fester Reihenfolge.
    const support = { ...anchors };
    for (const field of SUPPORT_ORDER) {
      if (touched.includes(field) || !known(values[field])) continue;
      support[field] = values[field];
      solved = solve(support);
      if (solved) break;
    }
  }
  if (!solved) return {};
  const result: AmountValues = {};
  for (const field of Object.keys(solved) as AmountField[]) {
    if (touched.includes(field)) continue;
    const next = solved[field];
    if (known(next) && next !== values[field]) result[field] = next;
  }
  return result;
}
