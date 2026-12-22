import { apiService } from './api';
import type { EuerAllowanceSeries, EuerAllowanceSeriesPayload, ForecastResult, IncomeTaxItem, IncomeTaxItemPayload, LevyPayment, LevyPaymentPayload, RecurringExpense, RecurringExpensePayload, RecurringExpenseRun, TaxProfile, TaxProfilePayload } from '../types/finance';
import type { VatOverview, VatPayment, VatPaymentPayload } from '../types/vat';
import type { ZmYear } from '../../backend/shared/vat/zm.js';

const json = (method: string, data: unknown) => ({ method, body: JSON.stringify(data) });
export interface EuerForecastPlan { id: string; entryType: 'income' | 'expense'; date: string; description: string; category: string | null; amount: number; }
function vatPaymentPayload(payment: VatPaymentPayload): VatPaymentPayload {
  const { kind, taxYear, periodKey, dueDate, paidOn, amount, notes } = payment;
  return { kind, taxYear, periodKey, dueDate, paidOn, amount, notes };
}
function levyPayload(payment: LevyPaymentPayload): LevyPaymentPayload {
  const { kind, year, period, dueDate, paidOn, amount, source, notes } = payment;
  return { kind, year, period, dueDate, paidOn, amount, source, notes };
}
async function mutate<T>(path: string, options: RequestInit): Promise<T> {
  const result = await apiService.financeRequest<T>(path, options);
  window.dispatchEvent(new Event('solooffice-finance-changed'));
  return result;
}
/** Ein Auth-, CSRF-, Fehler- und Demo-Pfad für alle Finanz-Endpunkte. */
export const financeApi = {
  getEuerForecasts: (year: number) => apiService.financeRequest<EuerForecastPlan[]>(`/euer-forecasts?year=${year}`),
  saveEuerForecast: (payload: Omit<EuerForecastPlan, 'id'>, id?: string) => mutate<EuerForecastPlan>(id ? `/euer-forecasts/${id}` : '/euer-forecasts', json(id ? 'PUT' : 'POST', payload)),
  deleteEuerForecast: (id: string) => mutate<{ deleted: boolean }>(`/euer-forecasts/${id}`, { method: 'DELETE' }),
  getAllowanceSeries: (year: number) => apiService.financeRequest<EuerAllowanceSeries[]>(`/euer-allowances/series?year=${year}`),
  createAllowanceSeries: (payload: EuerAllowanceSeriesPayload) => mutate<{ series: EuerAllowanceSeries; bookedIds: string[] }>('/euer-allowances/series', json('POST', payload)),
  bookAllowanceSeries: (id: string) => mutate<{ series: EuerAllowanceSeries; bookedIds: string[] }>(`/euer-allowances/series/${id}/book`, json('POST', {})),
  cancelAllowanceSeries: (id: string, reason?: string) => mutate<{ series: EuerAllowanceSeries; voidedIds: string[] }>(`/euer-allowances/series/${id}/cancel`, json('POST', { reason })),
  getIncomeTaxItems: (year: number) => apiService.financeRequest<IncomeTaxItem[]>(`/income-tax-items?year=${year}`),
  saveIncomeTaxItem: (payload: IncomeTaxItemPayload, id?: string) => mutate<IncomeTaxItem>(id ? `/income-tax-items/${id}` : '/income-tax-items', json(id ? 'PUT' : 'POST', payload)),
  deleteIncomeTaxItem: (id: string) => mutate<{ deleted: boolean }>(`/income-tax-items/${id}`, { method: 'DELETE' }),
  getProfile: (year: number) => apiService.financeRequest<TaxProfile>(`/tax-profile/${year}`),
  saveProfile: (year: number, payload: TaxProfilePayload) => mutate<TaxProfile>(`/tax-profile/${year}`, json('PUT', payload)),
  copyProfile: (year: number, targetYear: number) => mutate<TaxProfile>(`/tax-profile/${year}/copy`, json('POST', { targetYear })),
  acceptDisclaimer: (year: number) => mutate<TaxProfile>(`/tax-profile/${year}/disclaimer`, json('POST', { accepted: true })),
  churchConsent: (year: number, consented: boolean, liable?: boolean) => mutate<TaxProfile>(`/tax-profile/${year}/church-consent`, json('POST', { consented, ...(liable === undefined ? {} : { liable }) })),
  getExpenses: () => apiService.financeRequest<RecurringExpense[]>('/recurring-expenses'),
  saveExpense: (payload: RecurringExpensePayload, id?: string) => mutate<RecurringExpense>(id ? `/recurring-expenses/${id}` : '/recurring-expenses', json(id ? 'PUT' : 'POST', payload)),
  deleteExpense: (id: string) => mutate<{ deleted?: boolean; archived?: boolean }>(`/recurring-expenses/${id}`, { method: 'DELETE' }),
  getRuns: (year?: number, dueOnly = false) => apiService.financeRequest<RecurringExpenseRun[]>(`/recurring-expenses/runs?${year === undefined ? '' : `year=${year}&`}dueOnly=${dueOnly}`),
  generateRuns: (throughDate: string) => mutate<RecurringExpenseRun[]>('/recurring-expenses/generate', json('POST', { throughDate })),
  confirmRun: (id: string, paidOn: string) => mutate<RecurringExpenseRun>(`/recurring-expenses/runs/${id}/confirm`, json('POST', { paidOn })),
  skipRun: (id: string) => mutate<RecurringExpenseRun>(`/recurring-expenses/runs/${id}/skip`, json('POST', {})),
  getLevies: (year: number) => apiService.financeRequest<LevyPayment[]>(`/levy-payments?year=${year}`),
  saveLevy: (payload: LevyPaymentPayload, id?: string) => mutate<LevyPayment>(id ? `/levy-payments/${id}` : '/levy-payments', json(id ? 'PUT' : 'POST', levyPayload(payload))),
  deleteLevy: (id: string) => mutate<void>(`/levy-payments/${id}`, { method: 'DELETE' }),
  getForecast: (year: number) => apiService.financeRequest<ForecastResult>(`/forecast/${year}`),
  getVatOverview: (year: number) => apiService.financeRequest<VatOverview>(`/vat/${year}`),
  getZm: (year: number) => apiService.financeRequest<ZmYear>(`/vat/zm/${year}`),
  getVatPayments: (year?: number) => apiService.financeRequest<VatPayment[]>(`/vat/payments${year === undefined ? '' : `?year=${year}`}`),
  saveVatPayment: (payload: VatPaymentPayload, id?: string) => mutate<VatPayment>(id ? `/vat/payments/${id}` : '/vat/payments', json(id ? 'PUT' : 'POST', vatPaymentPayload(payload))),
  deleteVatPayment: (id: string) => mutate<void>(`/vat/payments/${id}`, { method: 'DELETE' }),
  bookVatPayment: (id: string) => mutate<VatPayment>(`/vat/payments/${id}/book`, json('POST', {})),
};
