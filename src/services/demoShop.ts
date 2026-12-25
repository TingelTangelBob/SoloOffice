/**
 * „Shop-Anbindung“ im Demo-Modus. Regeln und Beträge kommen aus `backend/shared/shop`,
 * hier liegt nur die Ablage im Browser. Von außen kommt nichts an, E-Mails gehen keine raus.
 */
import { addDays } from '../../backend/shared/courses/index.js';
import {
  documentItems, invoiceDue, orderProblem, refundItems, validateShopConnection, validateShopOrder,
  type ShopLine, type ShopOrder, type ShopRefund,
} from '../../backend/shared/shop/index.js';
import { validateInvoiceNumberPattern } from '../utils/invoiceNumberPattern';
import { generateUUID } from '../utils/uuid';
import type { NumberSeries, ShopConnection, ShopOrderFilter, ShopOrderView, ShopRefundView } from './shopApi';

type Row = Record<string, unknown>;
type StoredRefund = Omit<ShopRefundView, 'creditNoteNumber'>;
interface StoredOrder {
  id: string; connectionId: string; state: ShopOrderView['state']; data: ShopOrder; problem: ShopOrderView['problem']; customerId: string | null; invoiceId: string | null;
  mailState: ShopOrderView['mailState']; createdAt: string; refunds: StoredRefund[];
}
export interface DemoShop { connections: Array<Omit<ShopConnection, 'orderCount' | 'hookPath'>>; orders: StoredOrder[] }

interface Context {
  shop: DemoShop | undefined;
  today: string;
  enabled: boolean;
  invoices: Row[];
  company: Row;
  fail: (message: string, status?: number) => never;
  store: (shop: DemoShop) => void;
  createCustomer: (data: Row) => Row;
  createDocument: (documentType: 'invoice' | 'credit_note', data: Row) => Row;
  pay: (invoice: Row, amountCents: number, day: string) => void;
}

const ship = (totalCents = 490): ShopLine => ({ description: 'Versand: DHL Paket', quantity: 1, totalCents, taxRate: 19 });

function seed(ctx: Context): DemoShop {
  const { today } = ctx;
  const small = Boolean(ctx.company.isSmallBusiness);
  const connection: DemoShop['connections'][number] = {
    id: generateUUID(), name: 'Mein Laden', kind: 'woocommerce', system: 'woocommerce', status: 'active', keyHint: 'k3Qa', trigger: 'shipped', paymentSource: 'import', sendMail: false, numberSeriesId: null,
    lastEventAt: `${today}T08:12:00.000Z`, lastError: null, lastErrorAt: null, createdAt: `${addDays(today, -40)}T09:00:00.000Z`,
  };
  const order = (number: number, name: string, daysAgo: number, lines: ShopLine[], extra: Partial<Omit<ShopOrder, 'customer'>> & { customer?: Partial<ShopOrder['customer']> } = {}): StoredOrder => {
    const day = addDays(today, -daysAgo);
    const all = lines.map(line => small ? { ...line, taxRate: 0 } : line);
    const { data, error } = validateShopOrder({
      externalId: String(number), orderNumber: `#${number}`, orderedOn: day, paidOn: day, ...extra, lines: all, totalCents: all.reduce((sum, line) => sum + line.totalCents, 0),
      customer: { externalId: `k-${number}`, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, address: 'Lindenweg 4', postalCode: '20095', city: 'Hamburg', country: 'DE', ...extra.customer },
    });
    if (!data) throw new Error(error);
    return { id: generateUUID(), connectionId: connection.id, state: 'open', data, problem: null, customerId: null, invoiceId: null, mailState: 'none', createdAt: `${day}T10:00:00.000Z`, refunds: [] };
  };
  const lamp = (quantity = 1): ShopLine => ({ description: 'Tischleuchte aus Eiche', quantity, totalCents: 8900 * quantity, taxRate: 19 });
  const returned = order(1041, 'Nora Lindner', 9, [lamp(), { description: 'Schlüsselbrett', quantity: 1, totalCents: 3400, taxRate: 19 }, ship()], { shippedOn: addDays(today, -7) });
  returned.refunds.push({ id: generateUUID(), externalId: 'r-1', state: 'open', totalCents: 3400, refundedOn: addDays(today, -2), reason: 'Rückgabe Schlüsselbrett', problem: null, creditNoteId: null, mailState: 'none', mailError: null });
  return { connections: [connection], orders: [
    returned,
    order(1042, 'Felix Aumann', 6, [lamp(2), ship(0)].filter(line => line.totalCents), { shippedOn: addDays(today, -5) }),
    order(1043, 'Greta Steiner', 3, [{ description: 'Schneidebrett Nussbaum', quantity: 1, totalCents: 5900, taxRate: 19, discountCents: 600 }, ship(1290)], { shippedOn: addDays(today, -1), customer: { country: 'AT', postalCode: '1070', city: 'Wien', address: 'Neubaugasse 12' } }),
    order(1044, 'Café Morgenrot', 1, [{ description: 'Speisekartenhalter', quantity: 12, totalCents: 14280, taxRate: 19 }, ship()], { customer: { company: 'Café Morgenrot GmbH', name: 'Lea Winkler' } }),
    order(1045, 'Tim Reuter', 0, [lamp(), ship()], { paidOn: null }),
  ] };
}

export function handleDemoShop(ctx: Context, method: string, [, resource, id, action]: string[], params: URLSearchParams, body: Row): unknown {
  const { fail, today } = ctx;
  if (!ctx.enabled) fail('Diese Erweiterung ist nicht aktiviert.', 403);
  const fresh = !ctx.shop;
  const shop = ctx.shop ?? seed(ctx);
  const documentOf = (documentId: string | null) => ctx.invoices.find(item => item.id === documentId);
  const connectionOf = (connectionId: string) => shop.connections.find(item => item.id === connectionId) ?? fail('Die Verbindung wurde nicht gefunden.', 404);
  const view = (order: StoredOrder): ShopOrderView => {
    const connection = connectionOf(order.connectionId);
    const invoice = documentOf(order.invoiceId);
    return {
      ...order.data, id: order.id, connectionId: connection.id, connectionName: connection.name, system: connection.system, trigger: connection.status === 'active' ? connection.trigger : 'manual', sendMail: connection.sendMail,
      state: order.state, problem: order.problem, customerId: order.customerId, invoiceId: order.invoiceId, invoiceNumber: invoice ? String(invoice.invoiceNumber) : null, invoiceStatus: invoice ? String(invoice.status) : null,
      invoicedOn: invoice ? String(invoice.issueDate).slice(0, 10) : null, mailState: order.mailState, mailError: null, createdAt: order.createdAt,
      refunds: order.refunds.map(refund => ({ ...refund, creditNoteNumber: refund.creditNoteId ? String(documentOf(refund.creditNoteId)?.invoiceNumber ?? '') : null })),
    };
  };
  const openCents = (invoice: Row) => Math.round(Number(invoice.total) * 100) - ctx.invoices.filter(item => item.documentType === 'credit_note' && item.referenceInvoiceId === invoice.id).reduce((sum, item) => sum + Math.round(Math.abs(Number(item.total)) * 100), 0);

  const process = (order: StoredOrder, { manual = false, confirmed = false } = {}) => {
    const connection = connectionOf(order.connectionId);
    const { data } = order;
    if (order.state === 'open') {
      const problem = orderProblem(data, { isSmallBusiness: Boolean(ctx.company.isSmallBusiness) });
      order.problem = problem && !(confirmed && problem.confirmable) ? problem : null;
      if (order.problem || (!manual && !(connection.status === 'active' && invoiceDue(data, connection.trigger)))) return;
      const { customer } = data;
      const known = shop.orders.find(item => item.customerId && customer.externalId && item.connectionId === order.connectionId && item.data.customer.externalId === customer.externalId);
      order.customerId = known?.customerId ?? String(ctx.createCustomer({
        name: customer.company || customer.name, customerType: customer.company ? 'organization' : 'person', email: customer.email, address: customer.address, addressSupplement: customer.company ? customer.name : customer.addressSupplement,
        postalCode: customer.postalCode, city: customer.city, country: new Intl.DisplayNames(['de'], { type: 'region' }).of(customer.country), phone: customer.phone, origin: 'shop',
      }).id);
      const invoice = ctx.createDocument('invoice', {
        customerId: order.customerId, items: documentItems(data.lines), agreedTotal: data.totalCents / 100, status: 'sent', issueDate: today, serviceDate: data.shippedOn, numberSeriesId: connection.numberSeriesId,
        ...(data.paidOn ? { dueDate: today, prepaidOn: data.paidOn } : {}), notes: `Bestellung ${data.orderNumber}`,
      });
      if (data.paidOn) { if (connection.paymentSource === 'shop') ctx.pay(invoice, data.totalCents, data.paidOn); else invoice.status = 'paid'; }
      Object.assign(order, { invoiceId: invoice.id, state: 'invoiced', mailState: connection.sendMail && customer.email ? 'sent' : 'none' });
    }
    const invoice = documentOf(order.invoiceId);
    if (!invoice) return;
    for (const refund of order.refunds.filter(item => item.state === 'open')) {
      const { items, problem } = refundItems({ ...refund, lines: null } as ShopRefund, data, openCents(invoice));
      if (problem) { refund.problem = problem; continue; }
      const note = ctx.createDocument('credit_note', { customerId: invoice.customerId, referenceInvoiceId: invoice.id, referenceInvoiceNumber: invoice.invoiceNumber, creditNoteReason: refund.reason || 'Erstattung', items, agreedTotal: refund.totalCents / 100, status: 'sent', issueDate: today, dueDate: today, numberSeriesId: connection.numberSeriesId, notes: `Bestellung ${data.orderNumber}` });
      Object.assign(refund, { state: 'credited', creditNoteId: note.id, problem: null, mailState: connection.sendMail && data.customer.email ? 'sent' : 'none' });
    }
  };
  if (fresh) shop.orders.forEach(order => process(order));

  const result = (() => {
    if (resource === 'connections') {
      const publicConnection = (item: DemoShop['connections'][number]): ShopConnection => ({ ...item, orderCount: shop.orders.filter(order => order.connectionId === item.id).length, hookPath: item.kind === 'api' ? null : `/api/shop/v1/hooks/demo/${item.id}` });
      if (method === 'GET') return shop.connections.map(publicConnection);
      const checked = (create = false) => { const { data, error } = validateShopConnection(body, { create }); return data ?? fail(error); };
      const demoKey = () => `demo-${generateUUID()}`;
      if (!id) {
        const values = checked(true);
        const kind = values.kind ?? 'api';
        const created: DemoShop['connections'][number] = { ...values, id: generateUUID(), kind, system: values.system ?? kind, status: kind === 'shopify' ? 'setup' : 'active', keyHint: null, lastEventAt: null, lastError: null, lastErrorAt: null, createdAt: new Date().toISOString() };
        shop.connections.push(created);
        return { connection: publicConnection(created), key: kind === 'shopify' ? null : demoKey() };
      }
      const connection = connectionOf(id);
      if (method === 'DELETE') {
        if (shop.orders.some(order => order.connectionId === id)) fail('Zu dieser Verbindung gibt es Bestellungen. Sie lässt sich nur anhalten.', 409);
        shop.connections = shop.connections.filter(item => item.id !== id);
        return undefined;
      }
      if (action === 'key') { connection.status = 'active'; return { connection: publicConnection(connection), key: demoKey() }; }
      if (action === 'secret') { if (String(body.secret || '').trim().length < 16) fail('Das ist kein Signaturschlüssel. Shopify zeigt ihn unter der Liste der Webhooks.'); connection.status = 'active'; return publicConnection(connection); }
      if (action === 'paused') { connection.status = body.paused === true ? 'paused' : 'active'; if (connection.status === 'active') shop.orders.filter(order => order.connectionId === id).forEach(order => process(order)); return publicConnection(connection); }
      Object.assign(connection, checked());
      return publicConnection(connection);
    }
    if (!id) {
      const all = [...shop.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(view);
      const groups: Record<ShopOrderFilter, (order: ShopOrderView) => boolean> = {
        attention: order => Boolean(order.problem) || order.refunds.some(refund => refund.problem) || (order.state === 'open' && order.trigger === 'manual'),
        waiting: order => order.state === 'open' && !groups.attention(order), done: order => order.state !== 'open', all: () => true,
      };
      const search = (params.get('search') ?? '').toLowerCase();
      const matches = all.filter(groups[(params.get('view') ?? 'all') as ShopOrderFilter] ?? groups.all).filter(order => [order.orderNumber, order.customer.name, order.customer.company, order.invoiceNumber].some(value => String(value ?? '').toLowerCase().includes(search)));
      const start = (Math.max(1, Number(params.get('page')) || 1) - 1) * 50;
      return { orders: matches.slice(start, start + 50), more: matches.length > start + 50, counts: Object.fromEntries(Object.entries(groups).map(([key, test]) => [key, all.filter(test).length])) };
    }
    const order = shop.orders.find(item => item.id === id) ?? fail('Die Bestellung wurde nicht gefunden.', 404);
    if (action === 'invoice') {
      if (order.state !== 'open') fail('Diese Bestellung ist nicht mehr offen.', 409);
      process(order, { manual: true, confirmed: body.confirmed === true });
    } else if (action === 'dismiss') {
      if (order.state === 'open') order.state = 'dismissed';
      order.problem = null;
      order.refunds.filter(refund => refund.problem).forEach(refund => Object.assign(refund, { state: 'settled', problem: null }));
    } else if (action === 'reopen') {
      if (order.state !== 'dismissed') fail('Nur ohne Rechnung erledigte Bestellungen lassen sich wieder öffnen.', 409);
      order.state = 'open';
      process(order);
    } else if (action === 'credit') {
      const invoice = documentOf(order.invoiceId) ?? fail('Zu dieser Bestellung gibt es keine Rechnung.', 409);
      const rest = openCents(invoice);
      if (rest <= 0) fail('Diese Rechnung ist schon vollständig gutgeschrieben.', 409);
      order.refunds.push({ id: generateUUID(), externalId: `solooffice-${generateUUID()}`, state: 'open', totalCents: rest, refundedOn: today, reason: String(body.reason || 'Stornierung'), problem: null, creditNoteId: null, mailState: 'none', mailError: null });
      process(order);
    } else if (action === 'mail') order.mailState = 'sent';
    return view(order);
  })();
  ctx.store(shop);
  return result;
}

const patternKey = (pattern: string) => pattern.trim().replace(/\{N{1,8}\}/g, '{N}').toLowerCase();

export function handleDemoNumberSeries(ctx: { series: NumberSeries[]; company: Row; invoices: Row[]; store: (series: NumberSeries[]) => void; fail: Context['fail'] }, method: string, id: string | undefined, body: Row): unknown {
  const { fail } = ctx;
  const used = (item: NumberSeries) => ({ ...item, inUse: ctx.invoices.some(invoice => invoice.numberSeriesId === item.id) });
  if (method === 'GET') return ctx.series.map(used);
  if (method === 'DELETE') {
    if (ctx.series.some(item => item.id === id && used(item).inUse)) fail('Mit diesem Nummernkreis gibt es schon Rechnungen oder eine Shop-Verbindung. Er bleibt deshalb bestehen.', 409);
    ctx.store(ctx.series.filter(item => item.id !== id));
    return undefined;
  }
  const next: NumberSeries = { id: id ?? generateUUID(), name: String(body.name || '').trim(), invoicePattern: String(body.invoicePattern || '').trim(), creditNotePattern: String(body.creditNotePattern || '').trim(), startNumber: Number(body.startNumber) || 1, inUse: false };
  if (!next.name) fail('Bitte einen Namen mit höchstens 80 Zeichen eingeben.');
  const patterns = [next.invoicePattern, next.creditNotePattern];
  patterns.forEach(pattern => { const error = validateInvoiceNumberPattern(pattern); if (error) fail(error); });
  if (patternKey(patterns[0]) === patternKey(patterns[1])) fail('Rechnungen und Gutschriften brauchen verschiedene Muster.');
  const others = ctx.series.filter(item => item.id !== next.id);
  const taken = [ctx.company.invoiceNumberPattern || 'RE-{YYYY}-{NNN}', ctx.company.creditNoteNumberPattern || 'GS-{YYYY}-{NNN}', ...others.flatMap(item => [item.invoicePattern, item.creditNotePattern])].map(value => patternKey(String(value)));
  if (patterns.some(pattern => taken.includes(patternKey(pattern)))) fail('Dieses Muster nutzt schon ein anderer Nummernkreis. Ein eigenes Kürzel am Anfang genügt, etwa SHOP-{YYYY}-{NNN}.', 409);
  if (others.some(item => item.name.toLowerCase() === next.name.toLowerCase())) fail('Einen Nummernkreis mit diesem Namen gibt es schon.', 409);
  ctx.store([...others, next]);
  return used(next);
}
