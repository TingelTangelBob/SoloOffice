import type { AllowanceSeriesLike } from './allowances.js';
export interface ValidAllowanceSeries { year: number; allowanceKind: string; description: string; annualAmount: number; fromMonth: number; toMonth: number; source: string }
export declare function validateAllowanceSeries(data: Record<string, unknown>): string | ValidAllowanceSeries;
export declare function allowanceSeriesMonthEntry(series: AllowanceSeriesLike & { details?: { source?: string } }, month: number, monthAmount: number): {
  entryType: 'expense'; entryDate: string; description: string; category: 'allowance'; amount: number; taxRate: 0; notes: string;
  sourceType: 'manual'; vatTreatment: 'no_vat'; netAmount: number; vatAmount: 0; inputTaxDeductible: false;
  allowanceKind: string; allowanceMethod: 'time_proportional'; allowanceSeriesId: string; allowanceDetails: Record<string, unknown>;
};
