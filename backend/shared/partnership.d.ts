export interface Partner {
  id: string;
  name: string;
  /** Gewinnanteil in Prozent, höchstens zwei Nachkommastellen. */
  sharePercent: number | null;
  /** Markiert den Gesellschafter, für den die persönliche Schätzung gilt. */
  isSelf: boolean;
}
export declare const PARTNERSHIP_LEGAL_FORMS: readonly string[];
export declare const MAX_PARTNERS: number;
export declare function isPartnershipLegalForm(legalForm?: string | null): boolean;
export declare function normalizePartners(value: unknown): Partner[];
export declare function partnersValidationError(value: unknown): string | null;
export declare function partnershipProblems(value: unknown): string[];
export declare function splitByShares(amount: number, value: unknown): (Partner & { amount: number })[];
export declare function partnershipFilingDeadline(year: number): string;
