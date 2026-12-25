/**
 * WooCommerce-Bestellung (REST-API v3, wie der Webhook sie sendet).
 * https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/
 */
import { dayOf } from '../order.js';
import { guessRate, joined, settleRounding, toCents } from './common.js';

const UNFINISHED = new Set(['checkout-draft', 'auto-draft', 'trash']);
const plain = html => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&(?:nbsp|#160);/g, ' ').replace(/\s+/g, ' ').trim();

export function fromWooCommerce(payload, { topic = '' } = {}) {
  if (!payload || typeof payload !== 'object' || !payload.id || !Array.isArray(payload.line_items)) return { ignored: 'Keine Bestellung.' };
  if (topic === 'order.deleted' || UNFINISHED.has(payload.status)) return { ignored: 'Noch keine abgeschlossene Bestellung.' };

  const rateById = new Map((payload.tax_lines || []).map(line => [String(line.rate_id), Number(line.rate_percent)]));
  const taxRate = (line, net, tax) => {
    if (tax === 0) return 0;
    const used = (line.taxes || []).filter(entry => Number(entry.total) !== 0).map(entry => rateById.get(String(entry.id)));
    return used.length && used.every(Number.isFinite) ? used.reduce((sum, value) => sum + value, 0) : guessRate(net, tax);
  };
  const line = (source, description, quantity = 1, discountCents = 0) => {
    const net = toCents(source.total);
    const tax = toCents(source.total_tax);
    return { description, quantity, totalCents: toCents(Number(source.total) + Number(source.total_tax || 0)), taxRate: taxRate(source, net, tax), ...(discountCents > 0 ? { discountCents } : {}) };
  };
  const variation = item => (item.meta_data || []).filter(meta => typeof meta.display_value === 'string' && !String(meta.key || '').startsWith('_'))
    .map(meta => `${plain(meta.display_key || meta.key)}: ${plain(meta.display_value)}`).join(', ');
  const lines = [
    ...payload.line_items.map(item => {
      const details = variation(item);
      return line(item, `${plain(item.name)}${details ? ` (${details})` : ''}`.slice(0, 1000) || 'Artikel', Number(item.quantity) || 1,
        toCents(Number(item.subtotal || 0) + Number(item.subtotal_tax || 0)) - toCents(Number(item.total) + Number(item.total_tax || 0)));
    }),
    ...(payload.shipping_lines || []).filter(item => toCents(item.total) !== 0).map(item => line(item, `Versand${item.method_title ? `: ${plain(item.method_title)}` : ''}`)),
    ...(payload.fee_lines || []).filter(item => toCents(item.total) !== 0).map(item => line(item, plain(item.name) || 'Gebühr')),
  ];
  const totalCents = toCents(payload.total);
  const billing = payload.billing || {};
  const shipped = payload.status === 'completed';
  return {
    order: {
      externalId: String(payload.id), orderNumber: String(payload.number || payload.id), currency: payload.currency || 'EUR',
      orderedOn: dayOf(payload.date_created), paidOn: dayOf(payload.date_paid),
      shippedOn: shipped ? dayOf(payload.date_completed) || dayOf(payload.date_modified) : null,
      cancelled: ['cancelled', 'failed'].includes(payload.status),
      updatedAt: payload.date_modified_gmt ? `${payload.date_modified_gmt}Z` : null,
      customer: {
        externalId: Number(payload.customer_id) > 0 ? String(payload.customer_id) : null,
        name: joined(billing.first_name, billing.last_name) || String(billing.company || '').trim(), company: billing.company || '',
        email: billing.email || '', phone: billing.phone || '', address: billing.address_1 || '', addressSupplement: billing.address_2 || '',
        postalCode: billing.postcode || '', city: billing.city || '', country: billing.country || '',
      },
      lines: settleRounding(lines, totalCents), totalCents,
    },
    refunds: (payload.refunds || []).map(refund => ({
      externalId: String(refund.id), refundedOn: dayOf(payload.date_modified), reason: plain(refund.reason), totalCents: Math.abs(toCents(refund.total)),
    })).filter(refund => refund.totalCents > 0),
  };
}
