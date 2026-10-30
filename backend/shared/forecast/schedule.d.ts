export declare function expensePrice(expense: Record<string, unknown>, date: string): { amount: number; taxRate: number | null };
export declare function dueDates(expense: Record<string, unknown>, year: number, fromDate: string): string[];
