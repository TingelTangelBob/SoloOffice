import type { Receipt, ReceiptExtractedData } from '../types';

/**
 * Plausibilitätsprüfung erkannter oder eingetragener Belegbeträge.
 * Die Prüfung arbeitet auf normalisierten Zahlen (nicht auf Eingabetext) und
 * liefert Hinweise je Feld, damit die Prüfansicht sie direkt markieren kann.
 */

export type ReceiptCheckField = 'netAmount' | 'taxAmount' | 'grossAmount' | 'taxRate' | 'documentDate';
export type ReceiptIssueSeverity = 'error' | 'warning';

export interface ReceiptIssue {
  fields: ReceiptCheckField[];
  severity: ReceiptIssueSeverity;
  message: string;
  /** Erwarteter Wert für ein Feld, z. B. die Steuer aus Netto und Satz; die Prüfansicht zeigt ihn am Feld. */
  expected?: { field: ReceiptCheckField; value: number };
}

export type ReceiptReviewState = 'failed' | 'processing' | 'check' | 'ready' | 'linked';

const KNOWN_TAX_RATES = [0, 5, 7, 10, 13, 16, 19, 20, 21, 22, 23, 25];
const MAX_PLAUSIBLE_AMOUNT = 10_000_000;
const CENT_TOLERANCE = 0.02;

function toNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatPlain(value: number) {
  return value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatRate(value: number) {
  return `${value.toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`;
}

const amountLabels: Record<'netAmount' | 'taxAmount' | 'grossAmount', string> = {
  netAmount: 'Netto',
  taxAmount: 'Steuer',
  grossAmount: 'Brutto',
};

export function checkReceiptData(data: ReceiptExtractedData, today = new Date().toISOString().slice(0, 10)): ReceiptIssue[] {
  const issues: ReceiptIssue[] = [];
  const net = toNumber(data.netAmount);
  const tax = toNumber(data.taxAmount);
  const gross = toNumber(data.grossAmount);
  const rate = toNumber(data.taxRate);
  const amounts = { netAmount: net, taxAmount: tax, grossAmount: gross };
  const numberDigits = String(data.documentNumber || '').replace(/\D/g, '');

  for (const [field, value] of Object.entries(amounts) as Array<[keyof typeof amounts, number | undefined]>) {
    if (value === undefined) continue;
    const integerDigits = String(Math.trunc(Math.abs(value)));
    if (numberDigits.length >= 6 && integerDigits.length >= 6 && numberDigits.includes(integerDigits)) {
      issues.push({ fields: [field], severity: 'error', message: `${amountLabels[field]} stammt offenbar aus der Belegnummer.` });
    } else if (Math.abs(value) >= MAX_PLAUSIBLE_AMOUNT) {
      issues.push({ fields: [field], severity: 'error', message: `${amountLabels[field]} ist unplausibel hoch.` });
    } else if (value < 0) {
      issues.push({ fields: [field], severity: 'warning', message: `${amountLabels[field]} ist negativ. Handelt es sich um eine Gutschrift?` });
    }
  }

  if (gross === undefined) {
    issues.push({ fields: ['grossAmount'], severity: 'error', message: 'Bruttobetrag fehlt.' });
  }
  if (net === undefined || tax === undefined) {
    const missing = [net === undefined ? 'Netto' : '', tax === undefined ? 'Steuer' : ''].filter(Boolean).join(' und ');
    issues.push({
      fields: [net === undefined ? 'netAmount' : undefined, tax === undefined ? 'taxAmount' : undefined].filter(Boolean) as ReceiptCheckField[],
      severity: 'warning',
      message: `${missing} ${net === undefined && tax === undefined ? 'fehlen' : 'fehlt'}.`,
    });
  }

  if (net !== undefined && tax !== undefined && gross !== undefined) {
    const sum = Math.round((net + tax) * 100) / 100;
    if (Math.abs(sum - gross) > CENT_TOLERANCE) {
      issues.push({
        fields: ['netAmount', 'taxAmount', 'grossAmount'],
        severity: 'error',
        message: `Netto + Steuer ergibt ${formatPlain(sum)}, Brutto ist ${formatPlain(gross)}.`,
      });
    }
  }
  if (tax !== undefined && gross !== undefined && Math.abs(tax) > Math.abs(gross)) {
    issues.push({ fields: ['taxAmount'], severity: 'error', message: 'Die Steuer ist höher als der Bruttobetrag.' });
  }

  if (rate !== undefined) {
    if (rate < 0 || rate > 100) {
      issues.push({ fields: ['taxRate'], severity: 'error', message: 'Der Steuersatz muss zwischen 0 und 100 % liegen.' });
    } else if (!KNOWN_TAX_RATES.includes(rate)) {
      issues.push({ fields: ['taxRate'], severity: 'warning', message: `Ungewöhnlicher Steuersatz ${formatRate(rate)}.` });
    }
    const amountsBroken = issues.some(issue => issue.severity === 'error' && (issue.fields.includes('netAmount') || issue.fields.includes('taxAmount')));
    if (!amountsBroken && net !== undefined && tax !== undefined && net !== 0) {
      // Die EÜR verlangt, dass die Steuer centgenau zu Netto und Satz passt (1 Cent Rundung ist erlaubt).
      const expectedTax = Math.round(net * rate) / 100;
      const centsOff = Math.abs(Math.round(expectedTax * 100) - Math.round(tax * 100));
      if (centsOff > 1) {
        issues.push({
          fields: ['taxRate', 'taxAmount'],
          severity: 'error',
          message: `Bei ${formatRate(rate)} auf ${formatPlain(net)} Netto wären ${formatPlain(expectedTax)} Steuer zu erwarten, angegeben sind ${formatPlain(tax)} (Differenz ${formatPlain(Math.abs(expectedTax - tax))}). Satz oder Steuer bitte korrigieren.`,
          expected: { field: 'taxAmount', value: expectedTax },
        });
      }
    }
  }

  if (data.documentDate) {
    if (data.documentDate > today) {
      issues.push({ fields: ['documentDate'], severity: 'warning', message: 'Das Belegdatum liegt in der Zukunft.' });
    } else if (data.documentDate < '2000-01-01') {
      issues.push({ fields: ['documentDate'], severity: 'warning', message: 'Das Belegdatum ist unplausibel alt.' });
    }
  }

  return issues;
}

/** Felder mit Fehlern bzw. Warnungen für die Markierung in der Prüfansicht. */
export function issueSeverityByField(issues: ReceiptIssue[]): Partial<Record<ReceiptCheckField, ReceiptIssueSeverity>> {
  const result: Partial<Record<ReceiptCheckField, ReceiptIssueSeverity>> = {};
  for (const issue of issues) {
    for (const field of issue.fields) {
      if (result[field] !== 'error') result[field] = issue.severity;
    }
  }
  return result;
}

export function receiptReviewState(receipt: Pick<Receipt, 'ocrStatus' | 'linkedEuerEntryId' | 'extractedData'>, today?: string): ReceiptReviewState {
  if (receipt.ocrStatus === 'failed') return 'failed';
  if (receipt.ocrStatus === 'pending' || receipt.ocrStatus === 'processing') return 'processing';
  if (receipt.linkedEuerEntryId) return 'linked';
  return checkReceiptData(receipt.extractedData || {}, today).length ? 'check' : 'ready';
}

export const receiptReviewStateLabels: Record<ReceiptReviewState, string> = {
  failed: 'Fehlgeschlagen',
  processing: 'In Erkennung',
  check: 'Prüfen',
  ready: 'Plausibel',
  linked: 'In EÜR',
};

export const receiptReviewStateTones: Record<ReceiptReviewState, 'rose' | 'gray' | 'amber' | 'emerald' | 'blue'> = {
  failed: 'rose',
  processing: 'gray',
  check: 'amber',
  ready: 'emerald',
  linked: 'blue',
};
