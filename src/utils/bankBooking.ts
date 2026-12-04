import type { EuerEntryCategory, EuerEntryPayload, Receipt } from '../types';
import type { BankTransaction } from './bankStatement';

const cents = (value: number) => Math.round(value * 100) / 100;

/** Zerlegt einen Bruttobetrag in Netto und Steuer (auf ganze Cent), wie `splitGrossAmount` im Buchungsformular. */
function splitGrossAmount(gross: number, rate: number) {
  if (!Number.isFinite(gross) || !Number.isFinite(rate) || rate < 0) return null;
  const grossCents = Math.round(gross * 100);
  const netCents = Math.round(grossCents / (1 + rate / 100));
  return { netAmount: netCents / 100, vatAmount: (grossCents - netCents) / 100 };
}

/** Netto und Steuer müssen zusammen den Bruttobetrag ergeben (ein Cent Rundung ist erlaubt). */
function validateVatAmounts(entry: { amount: number; vatTreatment: string | null; netAmount: number | null; vatAmount: number | null }): string | null {
  if (entry.vatTreatment !== 'taxable') return null;
  if (entry.netAmount == null || entry.vatAmount == null) return 'Bitte Netto- und USt-Betrag angeben.';
  if (Math.abs(Math.round(entry.netAmount * 100) + Math.round(entry.vatAmount * 100) - Math.round(entry.amount * 100)) > 1) return 'Netto und USt müssen zusammen dem Bruttobetrag entsprechen.';
  return null;
}
const note = (transaction: BankTransaction) => `Kontoauszug: ${[transaction.counterparty, transaction.purpose].filter(Boolean).join(' – ') || transaction.date}`.slice(0, 400);

interface VatSplit {
  vatTreatment: 'taxable' | null;
  netAmount: number | null;
  vatAmount: number | null;
  inputTaxDeductible: boolean | null;
}

function vatSplit(entryType: 'income' | 'expense', gross: number, rate: number, smallBusiness: boolean): VatSplit {
  if (smallBusiness || !(rate > 0)) return { vatTreatment: null, netAmount: null, vatAmount: null, inputTaxDeductible: null };
  const split = splitGrossAmount(gross, rate);
  if (!split) return { vatTreatment: null, netAmount: null, vatAmount: null, inputTaxDeductible: null };
  return { vatTreatment: 'taxable', netAmount: split.netAmount, vatAmount: split.vatAmount, inputTaxDeductible: entryType === 'expense' ? true : null };
}

/**
 * EÜR-Ausgabe aus einem Kontoumsatz, der zu einem Beleg gehört. Netto und Steuer kommen vom Beleg,
 * wenn sie zusammen den bezahlten Betrag ergeben; sonst werden sie aus Brutto und Steuersatz berechnet.
 */
export function buildReceiptPaymentPayload(
  receipt: Pick<Receipt, 'id' | 'name' | 'extractedData'>,
  transaction: BankTransaction,
  options: { smallBusiness: boolean },
): { payload?: EuerEntryPayload; error?: string } {
  const data = receipt.extractedData || {};
  const amount = cents(Math.abs(transaction.amount));
  const rate = options.smallBusiness ? 0 : Number(data.taxRate ?? 0);
  const ocrNet = data.netAmount != null ? Number(data.netAmount) : NaN;
  const ocrVat = data.taxAmount != null ? Number(data.taxAmount) : NaN;
  const ocrConsistent = !options.smallBusiness && Number.isFinite(ocrNet) && Number.isFinite(ocrVat) && ocrNet >= 0 && ocrVat >= 0
    && Math.abs(cents(ocrNet + ocrVat) - amount) < 0.01;
  const vat: VatSplit = ocrConsistent && rate > 0
    ? { vatTreatment: 'taxable', netAmount: cents(ocrNet), vatAmount: cents(ocrVat), inputTaxDeductible: true }
    : vatSplit('expense', amount, rate, options.smallBusiness);
  const vatError = validateVatAmounts({ amount, ...vat });
  if (vatError) return { error: vatError };
  const description = data.vendorName?.trim() || receipt.name.replace(/\.[^.]+$/, '');
  // Ist der Umsatz kleiner als der Beleg, ist es eine Teilzahlung (Rate); der Rest bleibt am Beleg offen.
  const gross = data.grossAmount != null ? Number(data.grossAmount) : NaN;
  const partial = Number.isFinite(gross) && amount < cents(gross) - 0.005;
  return {
    payload: {
      entryType: 'expense', entryDate: transaction.date, description,
      category: data.suggestedCategory || 'other_expense', amount, taxRate: rate,
      notes: [`Beleg: ${receipt.name}`, data.documentNumber ? `Belegnummer: ${data.documentNumber}` : '', partial ? 'Teilzahlung' : '', note(transaction)].filter(Boolean).join(' · '),
      sourceType: 'receipt', sourceId: receipt.id,
      documentDate: data.documentDate && data.documentDate !== transaction.date ? data.documentDate : null,
      ...vat,
    },
  };
}

/** Buchung eines Umsatzes ohne Beleg oder Rechnung, mit gewählter Kategorie und Steuersatz. */
export function buildManualBankPayload(
  transaction: BankTransaction,
  options: { category: EuerEntryCategory; taxRate: number; smallBusiness: boolean },
): { payload?: EuerEntryPayload; error?: string } {
  const entryType = transaction.amount > 0 ? 'income' : 'expense';
  const amount = cents(Math.abs(transaction.amount));
  const rate = options.smallBusiness ? 0 : options.taxRate;
  const vat = vatSplit(entryType, amount, rate, options.smallBusiness);
  const vatError = validateVatAmounts({ amount, ...vat });
  if (vatError) return { error: vatError };
  return {
    payload: {
      entryType, entryDate: transaction.date,
      description: (transaction.counterparty || transaction.purpose || 'Kontoumsatz').slice(0, 200),
      category: options.category, amount, taxRate: rate, notes: note(transaction),
      sourceType: 'manual', ...vat,
    },
  };
}

export const bankPaymentNote = note;
