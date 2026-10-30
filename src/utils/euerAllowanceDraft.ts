import type { EuerAllowanceDetails, EuerAllowanceKind, EuerEntry, EuerEntryPayload } from '../types';
import { calculatePerUnit, getAllowanceDefinition, monthEndDate } from '../../backend/shared/allowances.js';

/** Zuordnung eines Pro-Einheit-Postens: ganzes Jahr (31.12.), ein Monat (Monatsende) oder ein Datum. */
export type AllowancePeriod = 'year' | 'month' | 'date';

export interface AllowanceLineDraft { key: string; label: string; quantity: number | ''; multiplier?: number | ''; rate: number | '' }

export interface PerUnitDraft {
  kind: EuerAllowanceKind;
  year: number;
  period: AllowancePeriod;
  month: number;
  date: string;
  lines: AllowanceLineDraft[];
  capUnits: number | '';
  capAmount: number | '';
  source: string;
  customLabel?: string;
  /** Bereits erfasste Einheiten bzw. Beträge derselben Art im Jahr (für Jahresgrenzen). */
  usedUnits?: number;
  usedAmount?: number;
  /** Zusätzliche Notizzeilen, z. B. die gespeicherte Tagesberechnung der Homeoffice-Pauschale. */
  extraNotes?: string[];
  from?: string;
  to?: string;
}

const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const money = (value: number) => value.toFixed(2);
const toNumber = (value: number | '' | undefined) => value === '' || value === undefined ? NaN : Number(value);

export function allowancePeriodDate(year: number, period: AllowancePeriod, month: number, date: string): string {
  if (period === 'year') return `${year}-12-31`;
  if (period === 'month') return monthEndDate(year, month);
  return date;
}

export function allowanceLabel(kind: EuerAllowanceKind, customLabel?: string): string {
  return kind === 'custom' ? String(customLabel || '').trim() : getAllowanceDefinition(kind)?.label || 'Pauschale';
}

/** Bezeichnung mit Zeitraum; Homeoffice-Jahresposten behalten ihren bisherigen Namen. */
export function allowanceDescription(kind: EuerAllowanceKind, year: number, period: AllowancePeriod, month: number, date: string, customLabel?: string): string {
  const label = allowanceLabel(kind, customLabel);
  if (period === 'year') return `${label} ${year}`;
  if (period === 'month') return `${label} ${MONTH_NAMES[month - 1]} ${year}`;
  return `${label} ${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
}

/** Rechnet einen Pro-Einheit-Entwurf; `null`, solange Angaben fehlen oder ungültig sind. */
export function calculatePerUnitDraft(draft: PerUnitDraft) {
  const lines = draft.lines.map(line => ({ key: line.key, label: line.label, quantity: toNumber(line.quantity),
    multiplier: line.multiplier === undefined ? null : toNumber(line.multiplier), rate: toNumber(line.rate) }));
  if (!lines.length || lines.some(line => !Number.isFinite(line.quantity) || !Number.isFinite(line.rate) || (line.multiplier !== null && !Number.isFinite(line.multiplier)))) return null;
  if (lines.every(line => line.quantity === 0)) return null;
  try {
    return calculatePerUnit({
      lines, capUnits: draft.capUnits === '' ? null : Number(draft.capUnits), capAmount: draft.capAmount === '' ? null : Number(draft.capAmount),
      usedUnits: draft.usedUnits || 0, usedAmount: draft.usedAmount || 0,
    });
  } catch {
    return null;
  }
}

export function buildPerUnitPayload(draft: PerUnitDraft): EuerEntryPayload | null {
  const result = calculatePerUnitDraft(draft);
  if (!result || result.amount <= 0) return null;
  const entryDate = allowancePeriodDate(draft.year, draft.period, draft.month, draft.date);
  const source = draft.source.trim().replace(/\s+/g, ' ');
  const lineText = draft.lines.map(line => `${line.label}: ${Number(line.quantity)}${line.multiplier === undefined ? '' : ` × ${Number(line.multiplier)}`} × ${money(Number(line.rate))} EUR`).join('; ');
  const details: EuerAllowanceDetails = {
    version: 1, period: draft.period, year: draft.year,
    ...(draft.period === 'month' ? { month: draft.month } : {}),
    ...(draft.from && draft.to ? { from: draft.from, to: draft.to } : {}),
    lines: draft.lines.map(line => ({ key: line.key, label: line.label, quantity: Number(line.quantity),
      multiplier: line.multiplier === undefined ? null : Number(line.multiplier), rate: Number(line.rate) })),
    units: result.rawUnits, countedUnits: result.countedUnits,
    capUnits: draft.capUnits === '' ? null : Number(draft.capUnits), capAmount: draft.capAmount === '' ? null : Number(draft.capAmount),
    rawAmount: result.rawAmount, source,
  };
  const notes = [
    draft.period === 'year' ? `Steuerjahr ${draft.year}; Jahresansatz zum 31.12.` : `Steuerjahr ${draft.year}; zugeordnet zum ${entryDate.slice(8, 10)}.${entryDate.slice(5, 7)}.${entryDate.slice(0, 4)}.`,
    ...(draft.extraNotes || []),
    `Berechnung (vom Nutzer erfasst): ${lineText}${result.cappedByUnits ? `; berücksichtigt ${result.countedUnits} Einheiten wegen Jahresgrenze` : ''}${result.cappedByAmount ? `; begrenzt durch Höchstbetrag ${money(Number(draft.capAmount))} EUR` : ''}; Betrag ${money(result.amount)} EUR.`,
    `Quelle: ${source}`,
    'Angaben, steuerliche Voraussetzungen und Zuordnung vom Nutzer geprüft. Keine Umsatzsteuer oder Vorsteuer.',
  ].join('\n');
  return {
    entryType: 'expense', entryDate, description: allowanceDescription(draft.kind, draft.year, draft.period, draft.month, draft.date, draft.customLabel),
    category: 'allowance', amount: result.amount, taxRate: 0, notes, sourceType: 'manual', vatTreatment: 'no_vat', netAmount: result.amount,
    vatAmount: 0, inputTaxDeductible: false, documentDate: null, allowanceKind: draft.kind, allowanceMethod: 'per_unit', allowanceDetails: details,
  };
}

export function buildOneTimePayload(input: { year: number; date: string; amount: number; label: string; basis: string }): EuerEntryPayload {
  const basis = input.basis.trim();
  return {
    entryType: 'expense', entryDate: input.date, description: `${input.label.trim()} ${input.year}`, category: 'allowance', amount: input.amount, taxRate: 0,
    notes: `Steuerjahr ${input.year}; einmaliger Ansatz.\nEigene Berechnungsgrundlage: ${basis}\nAngaben und steuerliche Zuordnung vom Nutzer geprüft. Keine Umsatzsteuer oder Vorsteuer.`,
    sourceType: 'manual', vatTreatment: 'no_vat', netAmount: input.amount, vatAmount: 0, inputTaxDeductible: false, documentDate: null,
    allowanceKind: 'custom', allowanceMethod: 'one_time', allowanceDetails: { version: 1, period: 'date', year: input.year, source: basis },
  };
}

/** Bereits erfasste Einheiten und Beträge einer Art im Jahr, ohne den gerade bearbeiteten Posten. */
export function usedAllowanceTotals(entries: EuerEntry[], kind: EuerAllowanceKind, year: number, excludeId?: string) {
  return entries.reduce((total, entry) => {
    if (entry.id === excludeId || entry.status === 'voided' || entry.category !== 'allowance' || entry.allowanceKind !== kind) return total;
    if (Number(String(entry.entryDate).slice(0, 4)) !== year) return total;
    return { units: total.units + Number(entry.allowanceDetails?.units || 0), amount: Math.round((total.amount + Number(entry.amount || 0)) * 100) / 100 };
  }, { units: 0, amount: 0 });
}
