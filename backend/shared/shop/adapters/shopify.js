/**
 * Shopify-Meldungen aus Einstellungen → Benachrichtigungen → Webhooks.
 * https://shopify.dev/docs/api/admin-rest/latest/resources/order
 */
import { dayOf } from '../order.js';
import { joined, settleRounding, toCents } from './common.js';

const rateOf = taxLines => Math.round((taxLines || []).reduce((sum, line) => sum + Number(line.rate || 0), 0) * 10000) / 100;
const taxOf = taxLines => (taxLines || []).reduce((sum, line) => sum + Number(line.price || 0), 0);
const discountOf = source => (source.discount_allocations || []).reduce((sum, entry) => sum + Number(entry.amount || 0), 0);

function orderFrom(payload) {
  const included = payload.taxes_included === true;
  const line = (source, description, quantity, listPrice) => {
    const discount = discountOf(source);
    return {
      description, quantity, taxRate: rateOf(source.tax_lines),
      totalCents: toCents(listPrice - discount + (included ? 0 : taxOf(source.tax_lines))),
      ...(discount > 0 ? { discountCents: toCents(discount) } : {}),
    };
  };
  const lines = [
    ...(payload.line_items || []).map(item => line(item, joined(item.title, item.variant_title ? `(${item.variant_title})` : '') || 'Artikel', Number(item.quantity) || 1, Number(item.price) * (Number(item.quantity) || 1))),
    ...(payload.shipping_lines || []).filter(item => toCents(item.price) !== 0).map(item => line(item, `Versand${item.title ? `: ${item.title}` : ''}`, 1, Number(item.price))),
  ];
  const totalCents = toCents(payload.total_price);
  const billing = payload.billing_address || payload.shipping_address || {};
  const customer = payload.customer || {};
  const paid = ['paid', 'partially_refunded', 'refunded'].includes(payload.financial_status);
  const fulfilled = payload.fulfillment_status === 'fulfilled';
  const lastFulfillment = (payload.fulfillments || []).map(entry => entry.created_at).filter(Boolean).sort().at(-1);
  return {
    externalId: String(payload.id), orderNumber: String(payload.name || payload.order_number || payload.id), currency: payload.currency || 'EUR',
    orderedOn: dayOf(payload.created_at), paidOn: paid ? dayOf(payload.processed_at) || dayOf(payload.updated_at) : null,
    shippedOn: fulfilled ? dayOf(lastFulfillment) || dayOf(payload.updated_at) : null,
    cancelled: Boolean(payload.cancelled_at), updatedAt: payload.updated_at || null,
    customer: {
      externalId: customer.id ? String(customer.id) : null,
      name: joined(billing.first_name, billing.last_name) || billing.name || joined(customer.first_name, customer.last_name) || billing.company || payload.email || '',
      company: billing.company || '', email: payload.email || customer.email || '', phone: billing.phone || payload.phone || '',
      address: billing.address1 || '', addressSupplement: billing.address2 || '', postalCode: billing.zip || '', city: billing.city || '',
      country: billing.country_code || billing.country || '',
    },
    lines: settleRounding(lines, totalCents), totalCents,
  };
}

function refundFrom(payload) {
  const totalCents = (payload.transactions || []).filter(entry => entry.kind === 'refund' && entry.status === 'success').reduce((sum, entry) => sum + toCents(entry.amount), 0);
  if (!totalCents) return null;
  // Je nach Shop enthält `subtotal` die Steuer bereits. Passt keine Lesart zum erstatteten Betrag, zählt nur dieser.
  const readings = [entry => Number(entry.subtotal), entry => Number(entry.subtotal) + Number(entry.total_tax || 0)].map(price => (payload.refund_line_items || []).filter(entry => Number(entry.subtotal) > 0).map(entry => ({
    description: joined(entry.line_item?.title, entry.line_item?.variant_title ? `(${entry.line_item.variant_title})` : '') || 'Artikel',
    quantity: Number(entry.quantity) || 1, taxRate: rateOf(entry.line_item?.tax_lines), totalCents: toCents(price(entry)),
  })));
  const lines = readings.find(candidate => candidate.length && candidate.reduce((sum, line) => sum + line.totalCents, 0) === totalCents);
  return { externalId: String(payload.id), refundedOn: dayOf(payload.processed_at) || dayOf(payload.created_at), reason: payload.note || '', totalCents, ...(lines ? { lines } : {}) };
}

export function fromShopify(payload, { topic = '' } = {}) {
  if (!payload || typeof payload !== 'object' || !payload.id) return { ignored: 'Keine Bestellung.' };
  if (topic.startsWith('refunds/')) {
    const refund = refundFrom(payload);
    return refund && payload.order_id ? { orderExternalId: String(payload.order_id), refunds: [refund] } : { ignored: 'Erstattung ohne Betrag.' };
  }
  if (!topic.startsWith('orders/') || !Array.isArray(payload.line_items)) return { ignored: 'Dieses Ereignis braucht SoloOffice nicht.' };
  return { order: orderFrom(payload), refunds: (payload.refunds || []).map(refundFrom).filter(Boolean) };
}
