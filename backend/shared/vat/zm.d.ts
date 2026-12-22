export const ZM_CSV_VERSION: string;
export interface ZmRow {
  vatId: string; countryCode: string; number: string; type: 'S' | 'L' | 'D';
  customerName: string; amountExact: number; amount: number; invoiceIds: string[]; invoiceNumbers: string[];
}
export interface ZmQuarter {
  key: string; quarter: 1 | 2 | 3 | 4; label: string; dueDate: string; start: string;
  state: 'future' | 'running' | 'closed'; rows: ZmRow[]; invoiceCount: number;
  problems: Array<{ invoiceId: string; invoiceNumber: string; message: string }>; warnings: string[];
}
export interface ZmYear { year: number; applicable: boolean; reason: string | null; quarters: ZmQuarter[]; csvVersion: string }
export function zmDueDate(year: number, quarter: number): string;
export function computeZm(input?: { year: number; invoices?: unknown[]; vatStatus?: string | null; now?: Date | string }): ZmYear;
export function zmCsv(quarter: Pick<ZmQuarter, 'rows'> | null | undefined): string;
