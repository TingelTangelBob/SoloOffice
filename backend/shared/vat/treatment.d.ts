export type InvoiceVatTreatment = 'domestic_reverse_charge' | 'eu_service' | 'eu_goods' | 'third_country';
export interface InvoiceVatTreatmentInfo {
  label: string;
  clause: string;
  xmlCategory: 'AE' | 'K' | 'O';
  exemptionReason: string;
  kennzahl: 'kz21' | 'kz41' | 'kz45' | 'kz60';
  zmType: 'S' | 'L' | null;
  needsBuyerVatId: boolean;
  sellerVatId: boolean;
}
export interface VatTreatmentParty { name?: string; country?: string | null; taxId?: string | null }
export const EU_COUNTRY_CODES: readonly string[];
export const INVOICE_VAT_TREATMENTS: readonly InvoiceVatTreatment[];
export function countryCodeOf(country: unknown): string | null;
export function isEuCountry(code: unknown): boolean;
export function splitVatId(vatId: unknown): { prefix: string; country: string; number: string; formatted: string } | null;
export function invoiceVatTreatmentInfo(treatment: unknown): InvoiceVatTreatmentInfo | null;
export function suggestInvoiceVatTreatment(customer?: VatTreatmentParty | null): InvoiceVatTreatment;
export function resolveInvoiceVatTreatment(input?: {
  items?: Array<{ taxRate: number | string }>;
  vatTreatment?: string | null;
  customer?: VatTreatmentParty | null;
  isSmallBusiness?: boolean;
}): InvoiceVatTreatment | null;
export function invoiceVatTreatmentProblems(treatment: unknown, context?: { customer?: VatTreatmentParty | null; company?: { taxId?: string | null } | null }): string[];
