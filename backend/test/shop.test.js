import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHOP_SYSTEMS, documentItems, fromShopify, fromWooCommerce, invoiceDue, mergeOrder, orderFingerprint, orderProblem, refundItems, validateShopConnection, validateShopOrder, validateShopRefund,
} from '../shared/shop/index.js';
import { calculateDocumentMoney } from '../utils/documentMoney.js';

const customer = { name: 'Erika Berger', address: 'Weg 1', postalCode: '50667', city: 'Köln', country: 'DE' };
const line = (totalCents, taxRate = 19, extra = {}) => ({ description: 'Lampe', quantity: 1, totalCents, taxRate, ...extra });
const input = (extra = {}) => ({ externalId: 'o-1', customer, lines: [line(4990)], totalCents: 4990, ...extra });
const order = extra => { const result = validateShopOrder(input(extra)); assert.equal(result.error, undefined); return result.data; };

test('Bestellung: Pflichtfelder, Summe und saubere Texte', () => {
  const data = order({ paidOn: '2027-01-04T23:30:00+01:00', customer: { ...customer, name: 'Erika\r\nBerger' } });
  assert.equal(data.orderNumber, 'o-1');
  assert.equal(data.paidOn, '2027-01-04');
  assert.equal(data.customer.name, 'Erika Berger');
  assert.match(validateShopOrder(input({ totalCents: 5000 })).error, /4990 Cent/);
  assert.match(validateShopOrder(input({ lines: [] })).error, /^lines/);
  assert.match(validateShopOrder(input({ lines: [line(4990.5)] })).error, /totalCents/);
  assert.match(validateShopOrder(input({ paidOn: '2027-02-30' })).error, /^paidOn/);
  assert.match(validateShopOrder(input({ customer: { ...customer, country: 'Narnia' } })).error, /country/);
  assert.match(validateShopOrder(null).error, /Objekt/);
});

test('Aus Endpreisen wird immer eine Rechnung mit genau demselben Endbetrag', () => {
  let state = 7;
  const random = max => { state = (state * 48271) % 2147483647; return state % max; };
  for (let run = 0; run < 3000; run += 1) {
    const lines = Array.from({ length: 1 + random(12) }, () => line(1 + random(20_000), random(2) ? 19 : 7, { quantity: 1 + random(5) }));
    const totalCents = lines.reduce((sum, item) => sum + item.totalCents, 0);
    const money = calculateDocumentMoney({ items: documentItems(lines), agreedTotal: totalCents / 100 });
    assert.equal(Math.round(money.total * 100), totalCents, JSON.stringify(lines));
  }
});

test('Gründe, die eine automatische Rechnung aufhalten', () => {
  const code = (extra, profile) => orderProblem(order(extra), profile)?.code ?? null;
  assert.equal(code(), null);
  assert.equal(code({ currency: 'USD' }), 'currency');
  assert.equal(code({ lines: [line(0)], totalCents: 0 }), 'zero_total');
  assert.equal(code({}, { isSmallBusiness: true }), 'small_business_tax');
  assert.equal(code({ lines: [line(4990, 0)] }), 'zero_tax');
  assert.equal(code({ lines: [line(4990, 0)] }, { isSmallBusiness: true }), null);
  assert.equal(code({ lines: [line(4990, 20)] }), 'foreign_rate');
  assert.equal(code({ customer: { ...customer, country: 'AT' } }), 'foreign_country');
  assert.equal(code({ lines: [line(30_000)], totalCents: 30_000, customer: { name: 'X' } }), 'address_missing');
});

test('Zeitpunkt der Rechnung', () => {
  assert.equal(invoiceDue(order({ paidOn: '2027-01-04' }), 'shipped'), false);
  assert.equal(invoiceDue(order({ shippedOn: '2027-01-04' }), 'shipped'), true);
  assert.equal(invoiceDue(order({ paidOn: '2027-01-04' }), 'paid'), true);
  assert.equal(invoiceDue(order({ paidOn: '2027-01-04', shippedOn: '2027-01-04' }), 'manual'), false);
});

test('Verspätete Meldungen drehen nichts zurück', () => {
  const stored = order({ updatedAt: '2027-01-05T10:00:00Z', paidOn: '2027-01-04' });
  const late = order({ updatedAt: '2027-01-04T10:00:00Z', lines: [line(100)], totalCents: 100, shippedOn: '2027-01-05' });
  const merged = mergeOrder(stored, late);
  assert.equal(merged.totalCents, 4990);
  assert.equal(merged.shippedOn, '2027-01-05');
  assert.equal(merged.paidOn, '2027-01-04');
  assert.equal(orderFingerprint(merged), orderFingerprint(stored));
});

test('Erstattung: voll, teilweise, zu hoch und bei mehreren Steuersätzen', () => {
  const single = order();
  const refund = (totalCents, lines) => validateShopRefund({ externalId: 'r-1', totalCents, lines }).data;
  assert.equal(refundItems(refund(1000), single, 4990).items[0].taxRate, 19);
  assert.equal(refundItems(refund(5000), single, 4990).problem.code, 'refund_exceeds');
  const mixed = order({ lines: [line(1000, 7), line(2000, 19)], totalCents: 3000 });
  assert.equal(refundItems(refund(500), mixed, 3000).problem.code, 'refund_rates');
  assert.equal(refundItems(refund(3000), mixed, 3000).items.length, 2);
  assert.deepEqual(refundItems(refund(500, [line(500, 7)]), mixed, 3000).items.map(item => item.taxRate), [7]);
  assert.match(validateShopRefund({ externalId: 'r', totalCents: 0 }).error, /totalCents/);
});

const woo = (extra = {}) => ({
  id: 727, number: '727', status: 'completed', currency: 'EUR', date_created: '2027-01-04T10:00:00', date_modified_gmt: '2027-01-05T09:00:00', date_paid: '2027-01-04T10:01:00', date_completed: '2027-01-05T10:00:00',
  total: '64.70', customer_id: 0, billing: { first_name: 'Erika', last_name: 'Berger', company: '', address_1: 'Weg 1', address_2: '', city: 'Köln', postcode: '50667', country: 'DE', email: 'erika@example.invalid', phone: '' },
  tax_lines: [{ rate_id: 3, rate_percent: 19 }],
  line_items: [{ name: 'Lampe &amp; Schirm', quantity: 2, subtotal: '58.82', subtotal_tax: '11.18', total: '50.25', total_tax: '9.55', taxes: [{ id: 3, total: '9.55' }], meta_data: [{ key: 'farbe', display_key: 'Farbe', display_value: '<b>Rot</b>' }, { key: '_intern', display_value: 'x' }] }],
  shipping_lines: [{ method_title: 'DHL', total: '4.12', total_tax: '0.78', taxes: [{ id: 3, total: '0.78' }] }], fee_lines: [], refunds: [{ id: 9, reason: 'Kratzer', total: '-10.00' }], ...extra,
});

test('WooCommerce: Rabatt, Versand, Gastkunde und Erstattung', () => {
  const message = fromWooCommerce(woo(), { topic: 'order.updated' });
  const { data, error } = validateShopOrder(message.order);
  assert.equal(error, undefined);
  assert.equal(data.totalCents, 6470);
  assert.deepEqual(data.lines.map(item => [item.description, item.quantity, item.totalCents, item.taxRate, item.discountCents]), [['Lampe & Schirm (Farbe: Rot)', 2, 5980, 19, 1020], ['Versand: DHL', 1, 490, 19, undefined]]);
  assert.equal(data.customer.externalId, null);
  assert.equal(data.shippedOn, '2027-01-05');
  assert.deepEqual(validateShopRefund(message.refunds[0]).data.totalCents, 1000);
  assert.equal(fromWooCommerce(woo({ status: 'processing' })).order.shippedOn, null);
  assert.equal(fromWooCommerce(woo({ status: 'cancelled' })).order.cancelled, true);
  assert.ok(fromWooCommerce(woo({ status: 'checkout-draft' })).ignored);
  assert.ok(fromWooCommerce({ webhook_id: 1 }).ignored);
});

const shopify = (extra = {}) => ({
  id: 820982911946154500, name: '#1001', currency: 'EUR', taxes_included: true, created_at: '2027-01-04T10:00:00+01:00', processed_at: '2027-01-04T10:00:00+01:00', updated_at: '2027-01-05T10:00:00+01:00',
  financial_status: 'paid', fulfillment_status: 'fulfilled', fulfillments: [{ created_at: '2027-01-05T09:00:00+01:00' }], cancelled_at: null, total_price: '94.90', email: 'erika@example.invalid',
  customer: { id: 42 }, billing_address: { first_name: 'Erika', last_name: 'Berger', address1: 'Weg 1', zip: '50667', city: 'Köln', country_code: 'DE' },
  line_items: [{ title: 'Lampe', variant_title: 'Rot', quantity: 2, price: '50.00', tax_lines: [{ rate: 0.19, price: '14.37' }], discount_allocations: [{ amount: '10.00' }] }],
  shipping_lines: [{ title: 'DHL', price: '4.90', tax_lines: [{ rate: 0.19, price: '0.78' }], discount_allocations: [] }], refunds: [], ...extra,
});

test('Shopify: Preise mit und ohne enthaltene Steuer, Erstattung als eigenes Ereignis', () => {
  const { data, error } = validateShopOrder(fromShopify(shopify(), { topic: 'orders/fulfilled' }).order);
  assert.equal(error, undefined);
  assert.deepEqual(data.lines.map(item => [item.description, item.totalCents, item.taxRate]), [['Lampe (Rot)', 9000, 19], ['Versand: DHL', 490, 19]]);
  assert.equal(data.shippedOn, '2027-01-05');
  const net = shopify({ taxes_included: false, total_price: '119.00', shipping_lines: [], line_items: [{ title: 'Lampe', quantity: 1, price: '100.00', tax_lines: [{ rate: 0.19, price: '19.00' }] }] });
  assert.equal(validateShopOrder(fromShopify(net, { topic: 'orders/paid' }).order).data.lines[0].totalCents, 11900);
  const refund = fromShopify({ id: 5, order_id: 7, created_at: '2027-01-06T10:00:00+01:00', transactions: [{ kind: 'refund', status: 'success', amount: '20.00' }], refund_line_items: [] }, { topic: 'refunds/create' });
  assert.equal(refund.orderExternalId, '7');
  assert.equal(refund.refunds[0].totalCents, 2000);
  assert.ok(fromShopify(shopify(), { topic: 'products/update' }).ignored);
});

test('Verbindung und Anbieterliste', () => {
  assert.match(validateShopConnection({}, { create: true }).error, /Namen/);
  assert.match(validateShopConnection({ name: 'Shop', kind: 'ftp' }, { create: true }).error, /Shopsystem/);
  const { data } = validateShopConnection({ name: ' Shop ', kind: 'api', system: 'medusa' }, { create: true });
  assert.deepEqual([data.name, data.system, data.trigger, data.paymentSource, data.sendMail], ['Shop', 'medusa', 'shipped', 'import', false]);
  assert.equal(new Set(SHOP_SYSTEMS.map(item => item.id)).size, SHOP_SYSTEMS.length);
  assert.ok(SHOP_SYSTEMS.filter(item => item.level === 'direct').every(item => item.kind !== 'api'));
});
