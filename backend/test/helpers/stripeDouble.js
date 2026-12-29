import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';

/**
 * Stripe-Doppel für Tests: hält Kunden, Bezahlvorgänge, Abos und Rechnungen im
 * Speicher und antwortet im Format der API-Version 2024-06-20. Es ersetzt nicht
 * den Lauf gegen die echte Sandbox.
 */
export const STRIPE_TEST_ENV = {
  SOLOOFFICE_HOSTED: 'true',
  STRIPE_SECRET_KEY: 'sk_test_doppel',
  STRIPE_WEBHOOK_SECRET: 'whsec_doppel',
  STRIPE_PRICE_SOLO: 'price_solo',
  STRIPE_PRICE_TEAM: 'price_team',
  STRIPE_BETA_COUPON: 'solooffice-beta-30',
  STRIPE_PORTAL_CONFIGURATION: 'bpc_doppel',
  STRIPE_TAX_RATE: 'txr_19',
  APP_BASE_URL: 'https://app.example.test',
};

const DAY = 86_400;

function parseForm(text) {
  const root = {};
  for (const [key, value] of new URLSearchParams(text)) {
    const path = key.replace(/\]/g, '').split('[');
    let target = root;
    path.forEach((part, index) => {
      if (index === path.length - 1) target[part] = value;
      else target = target[part] ??= {};
    });
  }
  return root;
}

export function createStripeDouble({ now = () => Math.floor(Date.now() / 1000) } = {}) {
  const price = (id, cents) => ({ id, object: 'price', active: true, unit_amount: cents, currency: 'eur', tax_behavior: 'exclusive', recurring: { interval: 'month', interval_count: 1 } });
  const state = {
    prices: { price_solo: price('price_solo', 600), price_team: price('price_team', 1200), price_kurse: price('price_kurse', 1000) },
    coupons: { 'solooffice-beta-30': { id: 'solooffice-beta-30', valid: true, duration: 'forever', percent_off: 30, amount_off: null, redeem_by: null, max_redemptions: null } },
    customers: {}, sessions: {}, subscriptions: {}, invoices: {}, requests: [], failUpgrade: false, offline: false,
  };
  const id = prefix => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const addInvoice = (subscription, { paid, created = now(), cents }) => {
    const item = subscription.items.data[0];
    const net = cents ?? Math.round(item.price.unit_amount * (100 - (subscription.discount?.coupon.percent_off || 0)) / 100);
    const invoice = {
      id: id('in'), object: 'invoice', number: `SO-${Object.keys(state.invoices).length + 1}`, customer: subscription.customer, subscription: subscription.id, status: paid ? 'paid' : 'open', created, due_date: null,
      total: Math.round(net * 1.19), currency: 'eur', status_transitions: { paid_at: paid ? created : null }, lines: { data: [{ price: item.price }] },
      hosted_invoice_url: 'https://invoice.stripe.com/i/doppel', invoice_pdf: 'https://pay.stripe.com/invoice/doppel/pdf',
    };
    state.invoices[invoice.id] = invoice;
    subscription.latest_invoice = invoice.id;
    return invoice;
  };

  function respond(method, path, params) {
    const [, resource, key, action] = path.match(/^\/v1\/([a-z_]+(?:\/sessions)?)(?:\/([^/]+))?(?:\/([a-z]+))?$/) || [];
    const missing = [404, { error: { code: 'resource_missing', message: 'No such object' } }];
    if (resource === 'coupons' && method === 'POST') {
      state.coupons[params.id] = { id: params.id, valid: true, duration: params.duration, percent_off: Number(params.percent_off), amount_off: null, redeem_by: null, max_redemptions: null };
      return [200, state.coupons[params.id]];
    }
    if (resource === 'prices' || resource === 'coupons') return state[resource][key] ? [200, state[resource][key]] : missing;
    if (resource === 'customers') {
      const customer = key ? state.customers[key] : { id: id('cus'), object: 'customer' };
      if (!customer) return missing;
      Object.assign(customer, params);
      state.customers[customer.id] = customer;
      return [200, customer];
    }
    if (resource === 'checkout/sessions') {
      if (method === 'GET') return state.sessions[key] ? [200, state.sessions[key]] : missing;
      if (action === 'expire') { state.sessions[key].status = 'expired'; return [200, state.sessions[key]]; }
      const session = { id: id('cs_test'), object: 'checkout.session', status: 'open', subscription: null, customer: params.customer, params };
      session.url = `https://checkout.stripe.com/c/pay/${session.id}`;
      state.sessions[session.id] = session;
      return [200, session];
    }
    if (resource === 'billing_portal/sessions') return [200, { url: `https://billing.stripe.com/p/session/${params.customer}`, params }];
    if (resource === 'invoices') return [200, { data: Object.values(state.invoices).filter(entry => entry.customer === params.customer).reverse() }];
    if (resource === 'subscriptions') {
      if (!key) return [200, { data: Object.values(state.subscriptions).filter(entry => entry.customer === params.customer).map(entry => ({ ...entry, latest_invoice: state.invoices[entry.latest_invoice] })) }];
      const subscription = state.subscriptions[key];
      if (!subscription) return missing;
      if (method === 'POST') {
        if (params.payment_behavior === 'pending_if_incomplete' && state.failUpgrade) return [200, { ...subscription, pending_update: { expires_at: now() + DAY } }];
        // Wie Stripe: Steuersätze gehören nicht in eine ausstehende Aktualisierung.
        if (params.payment_behavior === 'pending_if_incomplete' && (params.default_tax_rates || Object.values(params.items || {}).some(item => item.tax_rates))) {
          return [400, { error: { code: 'parameter_invalid', message: 'tax_rates not supported with pending_if_incomplete' } }];
        }
        if (params.discounts !== undefined) {
          const coupon = state.coupons[params.discounts?.[0]?.coupon];
          subscription.discount = coupon ? { coupon } : null;
        }
        if (params.default_tax_rates) subscription.default_tax_rates = Object.values(params.default_tax_rates).map(rate => ({ id: rate }));
        const total = () => subscription.items.data.reduce((sum, item) => sum + item.price.unit_amount, 0);
        const previous = total();
        for (const change of Object.values(params.items || {})) {
          const item = subscription.items.data.find(entry => entry.id === change.id);
          if (change.deleted === 'true') subscription.items.data = subscription.items.data.filter(entry => entry !== item);
          else if (item) {
            if (change.price) item.price = state.prices[change.price];
            if (change.discounts !== undefined) item.discounts = Object.values(change.discounts || {}).map(({ coupon }) => ({ coupon: state.coupons[coupon] }));
          }
          // Vorn einfügen: Der Tarif darf nicht über die Reihenfolge gefunden werden.
          else subscription.items.data.unshift({ id: id('si'), price: state.prices[change.price] });
        }
        if (params.proration_behavior === 'always_invoice') addInvoice(subscription, { paid: true, cents: Math.round((total() - previous) / 2) });
      }
      return [200, subscription];
    }
    return missing;
  }

  const handle = (method, url, body) => {
    const parsed = new URL(url, 'http://stripe.test');
    const params = parseForm(method === 'GET' ? parsed.search.slice(1) : body || '');
    state.requests.push({ method, path: parsed.pathname, params });
    return respond(method, parsed.pathname, params);
  };

  return {
    state,
    fetch: async (url, init) => {
      if (state.offline) throw new Error('offline');
      const [status, payload] = handle(init.method, url, init.body);
      return { ok: status < 300, status, json: async () => structuredClone(payload) };
    },
    /** Bezahlt den offenen Vorgang und legt das Abo an. */
    pay(sessionId) {
      const session = state.sessions[sessionId];
      const coupon = state.coupons[session.params.discounts?.[0]?.coupon];
      const subscription = {
        id: id('sub'), object: 'subscription', status: 'active', customer: session.customer, created: now() + Object.keys(state.subscriptions).length, cancel_at_period_end: false, ended_at: null,
        current_period_start: now(), current_period_end: now() + 30 * DAY, discount: coupon ? { coupon } : null, cancellation_details: { reason: null },
        items: { data: [{ id: id('si'), price: state.prices[session.params.line_items[0].price] }] },
      };
      state.subscriptions[subscription.id] = subscription;
      addInvoice(subscription, { paid: true });
      Object.assign(session, { status: 'complete', subscription: subscription.id });
      return subscription;
    },
    fail(subscription, { daysAgo = 0 } = {}) { subscription.status = 'past_due'; return addInvoice(subscription, { paid: false, created: now() - daysAgo * DAY }); },
    settle(subscription) {
      subscription.status = 'active';
      Object.assign(state.invoices[subscription.latest_invoice], { status: 'paid', status_transitions: { paid_at: now() } });
    },
    /** Neuer Abrechnungszeitraum: Rechnung zum dann gültigen Preis. */
    renew(subscription) {
      subscription.current_period_start = subscription.current_period_end;
      subscription.current_period_end += 30 * DAY;
      return addInvoice(subscription, { paid: true, created: subscription.current_period_start });
    },
    cancel(subscription, reason = 'cancellation_requested') { Object.assign(subscription, { status: 'canceled', ended_at: now(), cancellation_details: { reason } }); },
    /** Signierte Meldung wie von Stripe. */
    event(type, object, { secret = STRIPE_TEST_ENV.STRIPE_WEBHOOK_SECRET, livemode = false, timestamp = now() } = {}) {
      const body = JSON.stringify({ id: id('evt'), type, livemode, created: timestamp, data: { object } });
      return { body, signature: `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}` };
    },
    /** Als eigener Dienst für Prüfungen mit laufendem Server. */
    listen(port, host = '127.0.0.1') {
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          const [status, payload] = handle(req.method, req.url, body);
          res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
        });
      });
      return new Promise(resolve => { server.listen(port, host, () => resolve(server)); });
    },
  };
}
