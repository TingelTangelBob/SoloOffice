import { EUER_ALLOWANCE_KINDS, formatMonthSet, getAllowanceDefinition, monthEndDate, splitAnnualAmount } from './allowances.js';

/**
 * Gemeinsame Regeln für zeitanteilige Pauschalen (Server und Demo): Prüfung der
 * Eingaben und die Felder eines Monatsanteils als EÜR-Ausgabe ohne Umsatzsteuer.
 */
const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const moneyText = value => Number(value).toFixed(2);

export function validateAllowanceSeries(data) {
  const year = Number(data.year);
  const allowanceKind = String(data.allowanceKind || '');
  const description = String(data.description || '').trim();
  const annualAmount = Number(data.annualAmount);
  const fromMonth = Number(data.fromMonth);
  const toMonth = Number(data.toMonth);
  const source = String(data.source || '').trim().replace(/\s+/g, ' ');
  if (!Number.isInteger(year) || year < 2000 || year > 2200) return 'Ungültiges Steuerjahr.';
  if (!EUER_ALLOWANCE_KINDS.includes(allowanceKind) || !getAllowanceDefinition(allowanceKind).methods.includes('time_proportional')) {
    return 'Diese Art der Pauschale wird nicht zeitanteilig berechnet.';
  }
  if (!description || description.length > 200) return 'Eine Bezeichnung ist erforderlich und darf höchstens 200 Zeichen enthalten.';
  if (!Number.isFinite(annualAmount) || annualAmount <= 0 || annualAmount >= 10_000_000_000
    || Math.abs(annualAmount * 100 - Math.round(annualAmount * 100)) > 0.000001) return 'Bitte einen Jahresbetrag größer als 0 mit höchstens zwei Nachkommastellen eintragen.';
  if (!Number.isInteger(fromMonth) || !Number.isInteger(toMonth) || fromMonth < 1 || toMonth > 12 || fromMonth > toMonth) return 'Bitte einen gültigen Zeitraum innerhalb des Jahres wählen.';
  if (!source || source.length > 1000) return 'Bitte eine Quelle oder einen Verweis auf die eigene Aufstellung eintragen.';
  return { year, allowanceKind, description, annualAmount, fromMonth, toMonth, source };
}

/** Felder der EÜR-Buchung für einen Monatsanteil (Datum: Monatsende). */
export function allowanceSeriesMonthEntry(series, month, monthAmount) {
  const split = splitAnnualAmount(series.annualAmount, series.fromMonth, series.toMonth);
  const months = Array.from({ length: series.toMonth - series.fromMonth + 1 }, (_, index) => series.fromMonth + index);
  const source = series.details?.source || '';
  return {
    entryType: 'expense',
    entryDate: monthEndDate(series.year, month),
    description: `${series.description} · ${MONTH_NAMES[month - 1]}`,
    category: 'allowance',
    amount: monthAmount,
    taxRate: 0,
    notes: [
      `Steuerjahr ${series.year}; zeitanteilige Pauschale, Monatsanteil ${MONTH_NAMES[month - 1]}.`,
      `Jahresbetrag ${moneyText(series.annualAmount)} EUR (vom Nutzer erfasst); ${formatMonthSet(months)} = ${split.monthCount} von 12 Monaten = ${moneyText(split.total)} EUR; dieser Monat ${moneyText(monthAmount)} EUR.`,
      `Quelle: ${source || 'nicht angegeben'}`,
      'Angaben, steuerliche Voraussetzungen und Zuordnung vom Nutzer geprüft. Keine Umsatzsteuer oder Vorsteuer.',
    ].join('\n'),
    sourceType: 'manual',
    vatTreatment: 'no_vat',
    netAmount: monthAmount,
    vatAmount: 0,
    inputTaxDeductible: false,
    allowanceKind: series.allowanceKind,
    allowanceMethod: 'time_proportional',
    allowanceSeriesId: series.id,
    allowanceDetails: { version: 1, period: 'month', year: series.year, month, annualAmount: series.annualAmount,
      fromMonth: series.fromMonth, toMonth: series.toMonth, monthAmount, source },
  };
}
