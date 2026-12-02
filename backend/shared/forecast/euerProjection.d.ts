import type { AllowanceEntryLike, AllowanceSeriesLike } from '../allowances.js';
export interface EuerProjectionPart { income: number; expense: number; profit: number }
export interface EuerProjectionMonth { month: number; actual: EuerProjectionPart; auto: EuerProjectionPart; manual: EuerProjectionPart; total: EuerProjectionPart }
export interface EuerProjectionAutoItem {
  id: string; source: 'recurring_expense' | 'allowance' | 'income_average'; sourceId: string | null; entryType: 'income' | 'expense';
  date: string; month: number; description: string; category: string | null; amount: number; /** Bruttobetrag; nur bei Fixkosten. `amount` ist bei Regelbesteuerung der Nettobetrag. */ grossAmount?: number; due: boolean;
  netAmount: number | null; vatAmount: number | null;
}
export interface EuerProjectionPlan { id: string; entryType: 'income' | 'expense'; date: string; description: string; category: string | null; amount: number }
export interface EuerProjectionInput {
  year: number; today: string; entries?: AllowanceEntryLike[];
  recurringExpenses?: Record<string, unknown>[]; runs?: { id?: string; expenseId: string; dueDate: string; status: string }[];
  plans?: EuerProjectionPlan[]; allowanceSeries?: AllowanceSeriesLike[]; smallBusiness?: boolean;
  incomeProjection?: { enabled: boolean; months: number };
}
export interface EuerProjection {
  year: number; today: string; currentMonth: number; months: EuerProjectionMonth[];
  totals: { actual: EuerProjectionPart; auto: EuerProjectionPart; manual: EuerProjectionPart; total: EuerProjectionPart };
  autoItems: EuerProjectionAutoItem[]; manualItems: (EuerProjectionPlan & { month: number })[];
  incomeBasis: { months: number[]; average: number; requestedMonths: number } | null;
  overlaps: { planId: string; autoId: string; message: string }[]; notes: string[];
}
export declare function projectEuerYear(input: EuerProjectionInput): EuerProjection;
