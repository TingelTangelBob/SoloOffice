import type { Receipt } from '../types';

type LabelReceipt = Pick<Receipt, 'id' | 'name' | 'extractedData'> & Partial<Pick<Receipt, 'createdAt'>>;

export interface ReceiptLabelFormat {
  /** Betrag formatiert, z. B. „12,34 €“. */
  money: (amount: number) => string;
  /** ISO-Datum (JJJJ-MM-TT) formatiert, z. B. „12.03.2026“. */
  date: (isoDate: string) => string;
}

const isoDay = (value: string | Date | undefined | null) => {
  const text = value instanceof Date ? (Number.isNaN(value.getTime()) ? '' : value.toISOString()) : String(value ?? '');
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match ? match[1] : '';
};

/** Datum, das einen Beleg einordnet: Belegdatum, sonst Tag des Hochladens. */
export function receiptReferenceDate(receipt: LabelReceipt): string {
  return isoDay(receipt.extractedData?.documentDate) || isoDay(receipt.createdAt);
}

/**
 * Beschriftungen für Belegauswahlen. Mehrere Belege desselben Ausstellers mit gleichem Betrag sollen
 * unterscheidbar sein: Name, Belegdatum, Belegnummer und Betrag stehen in der Zeile; bleibt eine
 * Beschriftung trotzdem doppelt, kommt der Dateiname dazu.
 */
export function receiptOptionLabels(receipts: LabelReceipt[], format: ReceiptLabelFormat): Map<string, string> {
  const labels = new Map<string, string>();
  const used = new Map<string, number>();
  receipts.forEach(receipt => {
    const data = receipt.extractedData ?? {};
    const documentDate = isoDay(data.documentDate);
    const uploadDate = isoDay(receipt.createdAt);
    const parts = [
      data.vendorName?.trim() || receipt.name,
      documentDate ? format.date(documentDate) : uploadDate ? `hochgeladen ${format.date(uploadDate)}` : '',
      data.documentNumber?.trim() ? `Nr. ${data.documentNumber.trim()}` : '',
      data.grossAmount != null && Number.isFinite(Number(data.grossAmount)) ? format.money(Number(data.grossAmount)) : '',
    ].filter(Boolean);
    labels.set(receipt.id, parts.join(' · '));
    used.set(parts.join(' · '), (used.get(parts.join(' · ')) ?? 0) + 1);
  });
  receipts.forEach(receipt => {
    const label = labels.get(receipt.id) ?? '';
    if ((used.get(label) ?? 0) < 2) return;
    const vendor = receipt.extractedData?.vendorName?.trim();
    if (vendor && vendor !== receipt.name) labels.set(receipt.id, `${label} · ${receipt.name}`);
  });
  return labels;
}

/** Nach Aussteller, dann nach Datum sortiert, damit gleichartige Belege untereinander stehen. */
export function sortReceiptsForPicker<T extends LabelReceipt>(receipts: T[]): T[] {
  const vendorOf = (receipt: T) => (receipt.extractedData?.vendorName?.trim() || receipt.name).toLocaleLowerCase('de-DE');
  return [...receipts].sort((left, right) =>
    vendorOf(left).localeCompare(vendorOf(right), 'de')
    || receiptReferenceDate(left).localeCompare(receiptReferenceDate(right))
    || left.id.localeCompare(right.id));
}
