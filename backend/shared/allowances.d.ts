export type AllowanceMethod = 'time_proportional' | 'per_unit' | 'one_time';
export type AllowanceScope = 'euer' | 'income_tax';
export type EuerAllowanceKind = 'home_office_day' | 'work_room_flat' | 'commute' | 'business_trip_km' | 'meals' | 'custom';
export type IncomeTaxItemKind = 'provision' | 'donations' | 'church_tax' | 'childcare' | 'household_services' | 'other_income_tax';
export type AllowanceKind = EuerAllowanceKind | IncomeTaxItemKind;
export interface AllowanceLineDefinition { key: string; label: string; rateLabel: string; multiplierLabel?: string }
/** Späterer Vorschlagswert; bleibt leer, bis Variante A/B/C entschieden ist. */
export interface AllowanceSuggestion { year: number; values: Record<string, number>; source: string; asOf: string }
export interface AllowanceDefinition {
  kind: AllowanceKind; label: string; scope: AllowanceScope; methods: AllowanceMethod[];
  calculation: string; hint: string; lines: AllowanceLineDefinition[]; capUnitsLabel?: string; capAmount: boolean;
  singlePerPeriod: boolean; excludes: AllowanceKind[]; keywords: string[];
  sources: { label: string; url: string }[]; suggestions: AllowanceSuggestion[];
}
export interface AllowanceLineInput { key?: string; label?: string; quantity: number; multiplier?: number | null; rate: number }
export interface AllowanceSeriesLike { labelSuffix?: string; id: string; year: number; allowanceKind: string; description: string; annualAmount: number; fromMonth: number; toMonth: number; cancelledAt?: string | null }
export interface AllowanceEntryLike {
  id: string; entryType: 'income' | 'expense'; entryDate: string | Date; euerYear?: number | null; description: string; category: string; amount: number;
  notes?: string | null; status?: string; sourceType?: string; sourceId?: string | null;
  allowanceKind?: string | null; allowanceMethod?: string | null; allowanceSeriesId?: string | null; allowanceDetails?: object | null;
  /** Optionaler Zusatz in Hinweisen, z. B. „neu“ für einen Entwurf. */
  labelSuffix?: string;
}
export interface AllowanceIssue { id: string; type: 'exclusion' | 'duplicate' | 'cap' | 'income_tax_only'; kinds: string[]; months: number[]; message: string }
export declare const ALLOWANCE_METHODS: readonly AllowanceMethod[];
export declare const ALLOWANCE_CATALOG: readonly AllowanceDefinition[];
export declare const EUER_ALLOWANCE_KINDS: readonly EuerAllowanceKind[];
export declare const INCOME_TAX_ITEM_KINDS: readonly IncomeTaxItemKind[];
export declare function getAllowanceDefinition(kind: string | null | undefined): AllowanceDefinition | null;
export declare function monthEndDate(year: number, month: number): string;
export declare function splitAnnualAmount(annualAmount: number, fromMonth: number, toMonth: number): { total: number; monthCount: number; months: { month: number; amount: number }[] };
export declare function calculatePerUnit(input: { lines: AllowanceLineInput[]; capUnits?: number | null; capAmount?: number | null; usedUnits?: number; usedAmount?: number }): {
  rawUnits: number; countedUnits: number; rawAmount: number; amount: number; cappedByUnits: boolean; cappedByAmount: boolean;
};
export declare function inferAllowanceKind(item: { allowanceKind?: string | null; description?: string; name?: string }): string | null;
export declare function openSeriesMonths(series: AllowanceSeriesLike, entries?: Pick<AllowanceEntryLike, 'allowanceSeriesId' | 'entryDate'>[]): { month: number; amount: number; date: string }[];
export declare function dueSeriesMonths(series: AllowanceSeriesLike, entries: Pick<AllowanceEntryLike, 'allowanceSeriesId' | 'entryDate'>[], today: string): { month: number; amount: number; date: string }[];
export declare function formatMonthSet(months: number[]): string;
export declare function detectAllowanceIssues(input: {
  year: number; entries?: AllowanceEntryLike[]; series?: AllowanceSeriesLike[];
  recurringExpenses?: { id: string; name: string; category: string; scope?: string; startDate: string; endDate?: string | null; archivedAt?: string | null }[];
  runs?: { id: string; expenseId: string; dueDate: string; status: string }[];
  plans?: { id: string; entryType: 'income' | 'expense'; date: string; description: string; category: string | null; amount: number }[];
  formatAmount?: (amount: number) => string;
}): AllowanceIssue[];
