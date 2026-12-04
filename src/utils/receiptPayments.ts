import type { Receipt } from '../types';

type PaymentReceipt = Pick<Receipt, 'extractedData'> & Partial<Pick<Receipt, 'paidAmount' | 'paymentCount'>>;

const cents = (value: number) => Math.round(value * 100);

/** Bruttobetrag des Belegs; null, wenn keiner erfasst ist. */
export function receiptGrossAmount(receipt: Pick<Receipt, 'extractedData'>): number | null {
  const raw = receipt.extractedData?.grossAmount;
  if (raw === null || raw === undefined || (raw as unknown) === '') return null;
  const gross = Number(raw);
  return Number.isFinite(gross) && gross >= 0 ? gross : null;
}

/** Bereits gebuchter Betrag (alle aktiven Zahlungen zu diesem Beleg). */
export function receiptPaidAmount(receipt: Partial<Pick<Receipt, 'paidAmount'>>): number {
  const paid = Number(receipt.paidAmount ?? 0);
  return Number.isFinite(paid) && paid > 0 ? paid : 0;
}

/** Noch nicht gebuchter Rest; null, wenn der Beleg keinen Bruttobetrag hat. */
export function receiptRemainingAmount(receipt: PaymentReceipt): number | null {
  const gross = receiptGrossAmount(receipt);
  if (gross === null) return null;
  return Math.max(0, cents(gross) - cents(receiptPaidAmount(receipt))) / 100;
}

/** Der Beleg ist angezahlt: mindestens eine Zahlung gebucht, aber noch ein Rest offen. */
export function isReceiptPartiallyPaid(receipt: PaymentReceipt): boolean {
  const remaining = receiptRemainingAmount(receipt);
  return receiptPaidAmount(receipt) > 0 && remaining !== null && remaining > 0.005;
}

/**
 * Kurztext „bezahlt X von Y · offen Z“ für Teilzahlungen. Ohne Zahlung oder ohne Bruttobetrag gibt es
 * keinen Text; ein vollständig bezahlter Beleg zeigt nur „bezahlt“.
 */
export function receiptPaymentSummary(receipt: PaymentReceipt, money: (amount: number) => string): string | null {
  const gross = receiptGrossAmount(receipt);
  const paid = receiptPaidAmount(receipt);
  if (gross === null || paid <= 0) return null;
  const remaining = receiptRemainingAmount(receipt) ?? 0;
  if (remaining <= 0.005) return `Vollständig bezahlt (${money(gross)})`;
  const count = Number(receipt.paymentCount ?? 0);
  return `Bezahlt ${money(paid)} von ${money(gross)}${count > 1 ? ` in ${count} Zahlungen` : ''} · offen ${money(remaining)}`;
}
