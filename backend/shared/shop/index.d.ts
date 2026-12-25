export type ShopConnectionKind = 'woocommerce' | 'shopify' | 'api';
export type ShopTrigger = 'shipped' | 'paid' | 'manual';
export type ShopPaymentSource = 'import' | 'shop';
export type ShopOrderState = 'open' | 'invoiced' | 'dismissed' | 'cancelled';
export interface ShopLine { description: string; quantity: number; totalCents: number; taxRate: number; discountCents?: number }
export interface ShopCustomer {
  externalId: string | null; name: string; company: string; email: string; phone: string;
  address: string; addressSupplement: string; postalCode: string; city: string; country: string; taxId: string;
}
export interface ShopOrder {
  externalId: string; orderNumber: string; currency: string; orderedOn: string | null; paidOn: string | null; shippedOn: string | null;
  cancelled: boolean; updatedAt: string | null; customer: ShopCustomer; lines: ShopLine[]; totalCents: number;
}
export interface ShopRefund { externalId: string; refundedOn: string | null; reason: string; totalCents: number; lines: ShopLine[] | null }
export interface ShopProblem { code: string; message: string; confirmable: boolean }
export interface ShopConnectionInput { name: string; trigger: ShopTrigger; paymentSource: ShopPaymentSource; numberSeriesId: string | null; sendMail: boolean }
export interface ShopSystem { id: string; name: string; kind: ShopConnectionKind; level: 'direct' | 'bridge'; openSource: boolean; note: string }
export interface DocumentItem { description: string; quantity: number; unitPrice: number; taxRate: number; order: number }
type Checked<T> = { data: T; error?: undefined } | { data?: undefined; error: string };
interface Message { ignored?: string; order?: Record<string, unknown>; orderExternalId?: string; refunds?: Array<Record<string, unknown>> }

export const MAX_ORDER_LINES: number;
export const SHOP_ID: RegExp;
export const GERMAN_RATES: readonly number[];
export const SHOP_PROBLEMS: Readonly<Record<string, { confirmable: boolean }>>;
export const SHOP_CONNECTION_KINDS: readonly ShopConnectionKind[];
export const SHOP_TRIGGERS: Readonly<Record<ShopTrigger, string>>;
export const SHOP_PAYMENT_SOURCES: Readonly<Record<ShopPaymentSource, string>>;
export const SHOP_SYSTEMS: readonly ShopSystem[];
export const SHOP_TRADEMARK_NOTE: string;
export function shopSystem(id: string): ShopSystem | null;
export function dayOf(value: unknown): string | null;
export function validateShopOrder(input: unknown): Checked<ShopOrder>;
export function validateShopRefund(input: unknown): Checked<ShopRefund>;
export function orderFingerprint(order: ShopOrder): string;
export function mergeOrder(stored: ShopOrder | null, incoming: ShopOrder): ShopOrder;
export function documentItems(lines: ShopLine[]): DocumentItem[];
export function orderProblem(order: ShopOrder, profile?: { isSmallBusiness?: boolean; taxExempt?: boolean }): ShopProblem | null;
export function invoiceDue(order: ShopOrder, trigger: ShopTrigger): boolean;
export function refundItems(refund: ShopRefund, order: ShopOrder, remainingCents: number): { items: DocumentItem[]; problem?: undefined } | { items?: undefined; problem: { code: string; message: string } };
export function validateShopConnection(input: unknown, options?: { create?: boolean }): Checked<ShopConnectionInput & { kind?: ShopConnectionKind; system?: string }>;
export function fromWooCommerce(payload: unknown, options?: { topic?: string }): Message;
export function fromShopify(payload: unknown, options?: { topic?: string }): Message;
