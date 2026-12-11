import { hostedInstance } from './signupConfig.js';

/**
 * Konfiguration der Stripe-Abrechnung in der Fachapp (SO-92). Ohne
 * vollständige Angaben bleibt sie aus und die App verhält sich wie bisher.
 *
 * - STRIPE_SECRET_KEY            Testschlüssel (sk_test_/rk_test_). Live-Schlüssel
 *                                gelten nur zusammen mit STRIPE_LIVE_ENABLED=true.
 * - STRIPE_WEBHOOK_SECRET        Signaturgeheimnis des Webhooks (whsec_).
 * - STRIPE_PRICE_SOLO / _TEAM    Monatspreise, netto.
 * - STRIPE_BETA_COUPON           dauerhafter Gutschein über 30 %.
 * - STRIPE_PORTAL_CONFIGURATION  Kundenportal ohne Tarifwechsel (den macht die App).
 * - STRIPE_AUTOMATIC_TAX=true    Stripe Tax, oder STRIPE_TAX_RATE mit festem Satz;
 *                                dann sind nur Rechnungsanschriften in Deutschland buchbar.
 * - HOSTED_START_AT              Start des gehosteten Angebots (JJJJ-MM-TT). Ohne Wert
 *                                läuft die Beta noch. Wer vorher dabei war, erhält den
 *                                Rabatt bei Buchung bis drei Monate nach dem Start und
 *                                arbeitet bis dahin kostenlos. Neue Workspaces nach dem
 *                                Start sind TRIAL_DAYS Tage frei. Danach gilt ohne Abo
 *                                der Lesemodus.
 */

export const BETA_DISCOUNT_PERCENT = 30;
export const BETA_BOOKING_MONTHS = 3;
/** Kostenlose Testphase neuer Workspaces nach dem Start. */
export const TRIAL_DAYS = 30;
/** AGB 4.5: Lesemodus frühestens 14 Tage nach Fälligkeit. */
export const GRACE_DAYS = 14;

const PLANS = [
  { id: 'solo', name: 'Solo', description: 'Für eine Person.', priceCents: 600, maxMembers: 1, priceVariable: 'STRIPE_PRICE_SOLO' },
  { id: 'team', name: 'Team', description: 'Bis zu fünf Nutzer mit eigenen Zugängen.', priceCents: 1200, maxMembers: 5, priceVariable: 'STRIPE_PRICE_TEAM' },
];

const value = (env, key) => String(env[key] || '').trim();

export function stripeKeyMode(key) {
  return /^(?:sk|rk)_(test|live)_[A-Za-z0-9_]+$/.exec(key)?.[1] || null;
}

export function hostedStart(env = process.env) {
  const raw = value(env, 'HOSTED_START_AT');
  if (!raw) return null;
  const date = new Date(raw);
  // Ein Tippfehler darf weder die Beta beenden noch Rabatte streichen.
  return /^\d{4}-\d{2}-\d{2}/.test(raw) && !Number.isNaN(date.getTime()) ? date : null;
}

export function billingConfiguration(env = process.env) {
  const secretKey = value(env, 'STRIPE_SECRET_KEY');
  const off = reason => ({ enabled: false, reason, plans: [] });
  if (!secretKey || !hostedInstance(env)) return off('not_configured');
  const mode = stripeKeyMode(secretKey);
  if (!mode) return off('key_invalid');
  if (mode === 'live' && value(env, 'STRIPE_LIVE_ENABLED') !== 'true') return off('live_not_enabled');
  const required = ['STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_SOLO', 'STRIPE_PRICE_TEAM', 'STRIPE_BETA_COUPON', 'STRIPE_PORTAL_CONFIGURATION'];
  const automaticTax = value(env, 'STRIPE_AUTOMATIC_TAX') === 'true';
  if (!automaticTax) required.push('STRIPE_TAX_RATE');
  const missing = required.filter(key => !value(env, key));
  if (missing.length) return { ...off('incomplete'), missing };
  return {
    enabled: true,
    livemode: mode === 'live',
    secretKey,
    webhookSecret: value(env, 'STRIPE_WEBHOOK_SECRET'),
    betaCoupon: value(env, 'STRIPE_BETA_COUPON'),
    portalConfiguration: value(env, 'STRIPE_PORTAL_CONFIGURATION'),
    automaticTax,
    taxRate: automaticTax ? null : value(env, 'STRIPE_TAX_RATE'),
    startsAt: hostedStart(env),
    // Nur für Tests gegen ein Stripe-Doppel, nie mit echtem Schlüssel.
    apiBase: (mode === 'test' && value(env, 'STRIPE_API_BASE')) || 'https://api.stripe.com',
    plans: PLANS.map(({ priceVariable, ...plan }) => ({ ...plan, currency: 'EUR', interval: 'month', maxWorkspaces: 1, stripePriceId: value(env, priceVariable) })),
  };
}
