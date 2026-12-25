import { apiService } from './api';
import type { ShopConnectionInput, ShopConnectionKind, ShopCustomer, ShopLine, ShopOrderState, ShopPaymentSource, ShopProblem, ShopTrigger } from '../../backend/shared/shop/index.js';

export type ShopMailState = 'none' | 'pending' | 'sending' | 'sent' | 'failed';
export interface ShopConnection {
  id: string; name: string; kind: ShopConnectionKind; system: string; status: 'setup' | 'active' | 'paused' | 'locked';
  keyHint: string | null; hookPath: string | null; trigger: ShopTrigger; paymentSource: ShopPaymentSource; sendMail: boolean; numberSeriesId: string | null;
  lastEventAt: string | null; lastError: string | null; lastErrorAt: string | null; createdAt: string; orderCount: number;
}
export interface ShopRefundView {
  id: string; externalId: string; state: 'open' | 'credited' | 'settled'; totalCents: number; refundedOn: string | null; reason: string;
  problem: { code: string; message: string } | null; creditNoteId: string | null; creditNoteNumber: string | null; mailState: ShopMailState; mailError: string | null;
}
export interface ShopOrderView {
  id: string; connectionId: string; connectionName: string; system: string; trigger: ShopTrigger; sendMail: boolean;
  externalId: string; orderNumber: string; state: ShopOrderState; totalCents: number; currency: string;
  orderedOn: string | null; paidOn: string | null; shippedOn: string | null; cancelled?: boolean;
  customer: Partial<ShopCustomer>; lines: ShopLine[]; problem: ShopProblem | null;
  customerId: string | null; invoiceId: string | null; invoiceNumber: string | null; invoiceStatus: string | null; invoicedOn: string | null;
  mailState: ShopMailState; mailError: string | null; createdAt: string; refunds: ShopRefundView[];
}
export type ShopOrderFilter = 'attention' | 'waiting' | 'done' | 'all';
export interface ShopOrderList { orders: ShopOrderView[]; more: boolean; counts: Record<ShopOrderFilter, number> }
export interface NumberSeries { id: string; name: string; invoicePattern: string; creditNotePattern: string; startNumber: number; inUse: boolean }
export type NumberSeriesInput = Omit<NumberSeries, 'id' | 'inUse'>;
type WithKey = { connection: ShopConnection; key: string | null };

const send = <T>(path: string, method: string, data: unknown = {}) => apiService.financeRequest<T>(path, { method, ...(method === 'DELETE' ? {} : { body: JSON.stringify(data) }) });

export const shopApi = {
  connections: () => apiService.financeRequest<ShopConnection[]>('/shop/connections'),
  createConnection: (data: ShopConnectionInput & { kind: ShopConnectionKind; system: string }) => send<WithKey>('/shop/connections', 'POST', data),
  updateConnection: (id: string, data: ShopConnectionInput) => send<ShopConnection>(`/shop/connections/${id}`, 'PUT', data),
  deleteConnection: (id: string) => send<void>(`/shop/connections/${id}`, 'DELETE'),
  renewKey: (id: string) => send<WithKey>(`/shop/connections/${id}/key`, 'POST'),
  saveSecret: (id: string, secret: string) => send<ShopConnection>(`/shop/connections/${id}/secret`, 'PUT', { secret }),
  setPaused: (id: string, paused: boolean) => send<ShopConnection>(`/shop/connections/${id}/paused`, 'PUT', { paused }),
  orders: (view: ShopOrderFilter, search: string, page: number) => apiService.financeRequest<ShopOrderList>(`/shop/orders?${new URLSearchParams({ view, search, page: String(page) })}`),
  createInvoice: (id: string, confirmed: boolean) => send<ShopOrderView>(`/shop/orders/${id}/invoice`, 'POST', { confirmed }),
  dismiss: (id: string) => send<ShopOrderView>(`/shop/orders/${id}/dismiss`, 'POST'),
  reopen: (id: string) => send<ShopOrderView>(`/shop/orders/${id}/reopen`, 'POST'),
  creditRest: (id: string, reason: string) => send<ShopOrderView>(`/shop/orders/${id}/credit`, 'POST', { reason }),
  sendMail: (id: string, refundId?: string) => send<ShopOrderView>(`/shop/orders/${id}/mail`, 'POST', refundId ? { refundId } : {}),
};

export const numberSeriesApi = {
  list: () => apiService.financeRequest<NumberSeries[]>('/number-series'),
  save: (data: NumberSeriesInput, id?: string) => send<NumberSeries>(`/number-series${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', data),
  remove: (id: string) => send<void>(`/number-series/${id}`, 'DELETE'),
};

/** Adresse, die der Shop von außen erreicht. Der Server selbst kennt sie nicht. */
export function publicUrl(path: string) {
  const api = String(import.meta.env.VITE_API_URL || '');
  return `${/^https?:/.test(api) ? new URL(api).origin : window.location.origin}${path}`;
}
