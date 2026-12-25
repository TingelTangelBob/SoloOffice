/**
 * Richtet Stripe für die Abrechnung ein und trägt die Kennungen in eine
 * Umgebungsdatei ein (SO-92, docs/stripe-abrechnung.md):
 *
 *   node scripts/stripeSetup.js <datei> [--webhook-url https://app.example/api/stripe/webhook] [--live]
 *
 * Die Datei enthält STRIPE_SECRET_KEY. Vorhandenes wird geprüft und
 * weiterverwendet, ein zweiter Lauf legt nichts doppelt an. Schlüssel und
 * Signaturgeheimnis erscheinen nie in der Ausgabe. Live nur mit --live.
 */
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { EXTENSION_CATALOG } from '../shared/extensions.js';
import { isBetaCoupon } from '../services/billingRules.js';
import { STRIPE_API_VERSION, createStripeClient } from '../services/stripeClient.js';
import { parseAddonPrices, stripeKeyMode } from '../utils/billingConfig.js';

export const WEBHOOK_EVENTS = [
  'checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required',
];
const COUPON_ID = 'solooffice-beta-30-forever';
const PLANS = [['STRIPE_PRICE_SOLO', 'solo', 'SoloOffice Solo', 600], ['STRIPE_PRICE_TEAM', 'team', 'SoloOffice Team', 1200]];
const PURPOSE = { app: 'solooffice' };

export async function setupStripe(stripe, values, { webhookUrl, catalog = EXTENSION_CATALOG } = {}) {
  const result = {};
  const log = [];
  const ensurePrice = async (known, lookupKey, name, cents) => {
    let price = known ? await stripe.get(`/prices/${known}`) : (await stripe.get('/prices', { lookup_keys: [lookupKey], active: true })).data[0];
    if (!price) {
      price = await stripe.post('/prices', {
        currency: 'eur', unit_amount: cents, recurring: { interval: 'month' }, tax_behavior: 'exclusive', lookup_key: lookupKey, product_data: { name, metadata: PURPOSE },
      });
      log.push(`${name}: Preis angelegt`);
    }
    if (!price.active || price.unit_amount !== cents || price.currency !== 'eur' || price.recurring?.interval !== 'month' || price.tax_behavior === 'inclusive') {
      throw new Error(`${name}: Der Preis bei Stripe entspricht nicht ${cents / 100} € netto im Monat.`);
    }
    return price.id;
  };
  for (const [variable, plan, name, cents] of PLANS) result[variable] = await ensurePrice(values[variable], `solooffice_${plan}_monat`, name, cents);

  // Zusatzfunktionen kommen aus dem Katalog der Erweiterungen (docs/erweiterungen.md).
  const addons = catalog.filter(definition => definition.billing === 'addon');
  const known = parseAddonPrices(values.STRIPE_ADDON_PRICES);
  for (const { id, name, priceCents } of addons) known.set(id, await ensurePrice(known.get(id), `solooffice_addon_${id}_monat`, `SoloOffice ${name}`, priceCents));
  if (addons.length) result.STRIPE_ADDON_PRICES = [...known].map(entry => entry.join('=')).join(',');

  const couponId = values.STRIPE_BETA_COUPON || COUPON_ID;
  let coupon;
  try { coupon = await stripe.get(`/coupons/${encodeURIComponent(couponId)}`); } catch (error) {
    if (error.code !== 'resource_missing') throw error;
    coupon = await stripe.post('/coupons', { id: couponId, name: 'Beta-Rabatt', percent_off: 30, duration: 'forever', metadata: PURPOSE });
    log.push('Gutschein über dauerhaft 30 % angelegt');
  }
  if (!isBetaCoupon(coupon, couponId)) throw new Error('Der Gutschein bei Stripe ist nicht dauerhaft 30 % ohne Einschränkung.');
  result.STRIPE_BETA_COUPON = coupon.id;

  if (values.STRIPE_AUTOMATIC_TAX !== 'true') {
    let rate = values.STRIPE_TAX_RATE ? await stripe.get(`/tax_rates/${values.STRIPE_TAX_RATE}`)
      : (await stripe.get('/tax_rates', { active: true, inclusive: false, limit: 100 })).data.find(entry => entry.percentage === 19 && entry.country === 'DE');
    if (!rate) {
      rate = await stripe.post('/tax_rates', { display_name: 'USt.', percentage: 19, inclusive: false, country: 'DE', metadata: PURPOSE });
      log.push('Steuersatz 19 % angelegt');
    }
    if (!rate.active || rate.inclusive || rate.percentage !== 19) throw new Error('Der Steuersatz bei Stripe ist nicht 19 % zusätzlich zum Nettopreis.');
    result.STRIPE_TAX_RATE = rate.id;
  }

  let portal = values.STRIPE_PORTAL_CONFIGURATION ? await stripe.get(`/billing_portal/configurations/${values.STRIPE_PORTAL_CONFIGURATION}`)
    : (await stripe.get('/billing_portal/configurations', { active: true, limit: 100 })).data.find(entry => entry.metadata?.app === PURPOSE.app);
  if (!portal) {
    portal = await stripe.post('/billing_portal/configurations', {
      business_profile: { privacy_policy_url: 'https://solooffice.de/datenschutz', terms_of_service_url: 'https://solooffice.de/agb' },
      features: {
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        customer_update: { enabled: false },
        // Kündigung zum Monatsende (AGB 6.2); den Tarif wechselt die App, weil sie die Nutzerzahl prüft.
        subscription_cancel: { enabled: true, mode: 'at_period_end' },
        subscription_update: { enabled: false },
      },
      metadata: PURPOSE,
    });
    log.push('Kundenportal eingerichtet');
  }
  result.STRIPE_PORTAL_CONFIGURATION = portal.id;

  if (webhookUrl) {
    const existing = (await stripe.get('/webhook_endpoints', { limit: 100 })).data.find(entry => entry.url === webhookUrl);
    if (existing && !values.STRIPE_WEBHOOK_SECRET) throw new Error('Für diese Adresse gibt es schon einen Webhook. Sein Signaturgeheimnis zeigt nur das Stripe-Dashboard; bitte dort kopieren und in die Datei eintragen.');
    if (!existing) {
      const endpoint = await stripe.post('/webhook_endpoints', { url: webhookUrl, enabled_events: WEBHOOK_EVENTS, api_version: STRIPE_API_VERSION, metadata: PURPOSE });
      result.STRIPE_WEBHOOK_SECRET = endpoint.secret;
      log.push('Webhook eingerichtet, Signaturgeheimnis in der Datei gespeichert');
    }
  }
  return { result, log };
}

export function readEnv(text) {
  return Object.fromEntries(text.split('\n').map(line => line.match(/^\s*([A-Z_]+)=(.*)$/)).filter(Boolean).map(([, key, value]) => [key, value.trim().replace(/^(["'])(.*)\1$/, '$2')]));
}

export function writeEnv(text, values) {
  let next = text;
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^\\s*${key}=.*$`, 'm');
    next = pattern.test(next) ? next.replace(pattern, () => line) : `${next.replace(/\n*$/, '\n')}${line}\n`;
  }
  return next;
}

async function main([file, ...options]) {
  if (!file || file.startsWith('--')) throw new Error('Aufruf: node scripts/stripeSetup.js <datei> [--webhook-url <https-adresse>] [--live]');
  const webhookUrl = options.includes('--webhook-url') ? options[options.indexOf('--webhook-url') + 1] : undefined;
  if (options.includes('--webhook-url') && !/^https:\/\/[^/]+\/api\/stripe\/webhook$/.test(webhookUrl || '')) throw new Error('Die Webhook-Adresse muss mit https:// beginnen und auf /api/stripe/webhook enden.');
  const text = readFileSync(file, 'utf8');
  const values = readEnv(text);
  const mode = stripeKeyMode(values.STRIPE_SECRET_KEY || '');
  if (!mode) throw new Error('In der Datei fehlt ein gültiger STRIPE_SECRET_KEY.');
  if (mode === 'live' && !options.includes('--live')) throw new Error('Das ist ein Live-Schlüssel. Ohne --live richtet das Skript nur den Testmodus ein.');
  const { result, log } = await setupStripe(createStripeClient({ secretKey: values.STRIPE_SECRET_KEY }), values, { webhookUrl });
  writeFileSync(file, writeEnv(text, result), { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log([`Stripe ist im ${mode === 'live' ? 'Livemodus' : 'Testmodus'} eingerichtet.`, ...log.map(entry => `- ${entry}`), ...(log.length ? [] : ['- Alles war schon vorhanden.'])].join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
