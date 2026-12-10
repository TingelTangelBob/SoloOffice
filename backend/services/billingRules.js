import { BETA_BOOKING_MONTHS, BETA_DISCOUNT_PERCENT } from '../utils/billingConfig.js';

/** Regeln der Abrechnung (SO-92) ohne Datenbank und Netz. */

export const RUNNING = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);
export const UNPAID = new Set(['past_due', 'unpaid', 'paused']);

export const idOf = value => (typeof value === 'string' ? value : value?.id || null);
export const fromUnix = value => (Number(value) > 0 ? new Date(Number(value) * 1000) : null);

/** Dauerhafter, uneingeschränkter Gutschein über genau den zugesagten Satz. */
export function isBetaCoupon(coupon, id) {
  return Boolean(coupon && coupon.id === id && coupon.valid === true && coupon.duration === 'forever' && coupon.percent_off === BETA_DISCOUNT_PERCENT
    && coupon.amount_off == null && coupon.redeem_by == null && coupon.max_redemptions == null && !coupon.applies_to?.products?.length);
}

/**
 * AGB 4.3: dabei vor dem Start, Buchung bis drei Monate danach, verfallen mit
 * dem Ende eines rabattierten Vertrags.
 */
export function betaDiscountOpen({ joinedBeforeStart, forfeited, startsAt }, now = new Date()) {
  if (!joinedBeforeStart || forfeited) return false;
  if (!startsAt) return true;
  const end = new Date(startsAt);
  end.setUTCMonth(end.getUTCMonth() + BETA_BOOKING_MONTHS);
  return now < end;
}

/** Maßgebliches Abo: das laufende, sonst das zuletzt beendete. Nie bezahlte Versuche zählen nicht. */
export function pickSubscription(subscriptions, plans) {
  const prices = new Set(plans.map(plan => plan.stripePriceId));
  const own = subscriptions.filter(item => (RUNNING.has(item.status) || item.status === 'canceled') && prices.has(idOf(item.items?.data?.[0]?.price)));
  own.sort((left, right) => Number(RUNNING.has(right.status)) - Number(RUNNING.has(left.status)) || Number(right.created) - Number(left.created));
  return own[0] || null;
}

export function subscriptionState(subscription, plans) {
  const item = subscription.items.data[0];
  const invoice = typeof subscription.latest_invoice === 'object' ? subscription.latest_invoice : null;
  const coupon = (subscription.discount || subscription.discounts?.find?.(entry => typeof entry === 'object'))?.coupon;
  const due = fromUnix(invoice?.due_date) || fromUnix(invoice?.created) || fromUnix(subscription.current_period_start);
  return {
    subscriptionId: subscription.id,
    planId: plans.find(plan => plan.stripePriceId === idOf(item.price))?.id || null,
    status: subscription.status,
    endedUnpaid: subscription.status === 'canceled' && subscription.cancellation_details?.reason === 'payment_failed',
    endedAt: fromUnix(subscription.ended_at),
    currentPeriodEnd: fromUnix(subscription.current_period_end ?? item.current_period_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
    discountPercent: Number.isInteger(coupon?.percent_off) ? coupon.percent_off : 0,
    due,
  };
}

/** `active`, `grace` (Frist läuft), `suspended` (Zahlung offen) oder `ended` (Vertrag beendet). */
export function accessFor({ status, endedUnpaid, endedAt, graceUntil }, { startsAt = null, now = new Date() } = {}) {
  if (!status || status === 'active' || status === 'trialing') return 'active';
  if (UNPAID.has(status)) return graceUntil && new Date(graceUntil) > now ? 'grace' : 'suspended';
  // Regulär beendet, während die Beta noch kostenlos war: gestellt wie ohne Buchung.
  if (!endedUnpaid && (!startsAt || (endedAt && new Date(endedAt) < startsAt))) return 'active';
  return 'ended';
}
