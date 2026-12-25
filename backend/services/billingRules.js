import { BETA_BOOKING_MONTHS, BETA_DISCOUNT_PERCENT, TRIAL_DAYS, billingMidnight } from '../utils/billingConfig.js';
import { calendarToday, DEFAULT_TIME_ZONE } from '../shared/calendarToday.js';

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
  return now < betaWindowEnd(startsAt);
}

/** Exklusives Ende des Rabattfensters nach drei Berliner Kalendermonaten. */
export function betaWindowEnd(startsAt) {
  const end = new Date(calendarToday(DEFAULT_TIME_ZONE, new Date(startsAt)));
  const day = end.getUTCDate();
  // Fehlt der Tag im Zielmonat, den letzten Tag dieses Monats verwenden.
  end.setUTCMonth(end.getUTCMonth() + BETA_BOOKING_MONTHS + 1, 0);
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return billingMidnight(end.toISOString().slice(0, 10));
}

/**
 * Ende der kostenlosen Nutzung ohne Abo; `null` heißt unbegrenzt (die Beta läuft noch).
 * Eine frühe Anmeldung auf der Warteliste darf bei späterer Kontoanlage
 * die reguläre Testphase nicht verkürzen. Das Rabattfenster bleibt davon unabhängig.
 */
export function freeUntil({ joinedBeforeStart, createdAt, startsAt }) {
  if (!startsAt) return null;
  const start = new Date(startsAt);
  const from = createdAt && new Date(createdAt) > start ? new Date(createdAt) : start;
  const until = new Date(from.getTime() + TRIAL_DAYS * 86_400_000);
  return joinedBeforeStart ? new Date(Math.max(until, betaWindowEnd(startsAt))) : until;
}

/** Erinnerungen vor dem Ende der kostenlosen Zeit, in Tagen davor. */
export const freeReminderDays = beta => (beta ? [21, 7] : [7, 1]);

/** Wie viele Erinnerungen bis jetzt fällig sind (0 bis 2). */
export function freeReminderStage({ until, beta }, now = new Date()) {
  if (!until) return 0;
  const daysLeft = (new Date(until).getTime() - now.getTime()) / 86_400_000;
  if (daysLeft <= 0) return 0;
  return freeReminderDays(beta).filter(days => daysLeft <= days).length;
}

/** Neben dem Tarif können Zusatzfunktionen im Abo stehen, die Reihenfolge ist nicht zugesichert. */
export function planItem(subscription, plans) {
  const items = subscription.items?.data || [];
  return items.find(item => plans.some(plan => plan.stripePriceId === idOf(item.price))) || items[0];
}

/** Maßgebliches Abo: das laufende, sonst das zuletzt beendete. Nie bezahlte Versuche zählen nicht. */
export function pickSubscription(subscriptions, plans) {
  const prices = new Set(plans.map(plan => plan.stripePriceId));
  const own = subscriptions.filter(item => (RUNNING.has(item.status) || item.status === 'canceled') && prices.has(idOf(planItem(item, plans)?.price)));
  own.sort((left, right) => Number(RUNNING.has(right.status)) - Number(RUNNING.has(left.status)) || Number(right.created) - Number(left.created));
  return own[0] || null;
}

export function subscriptionState(subscription, plans) {
  const item = planItem(subscription, plans);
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

/**
 * AGB 4.4: vorgemerkter Wechsel in einen kleineren Tarif. Bei Stripe steht schon der
 * neue Preis (gilt ab der nächsten Rechnung), bis `effectiveAt` gilt in der App noch
 * der bezahlte Tarif `fromPlanId`. Liefert `null`, wenn nichts (mehr) vorgemerkt ist.
 */
export function pendingDowngrade({ downgradeFromPlanId, downgradeEffectiveAt, planId, status }, plans, now = new Date()) {
  if (!downgradeFromPlanId || !downgradeEffectiveAt || !planId || downgradeFromPlanId === planId || !RUNNING.has(status)) return null;
  const from = plans.find(plan => plan.id === downgradeFromPlanId);
  const to = plans.find(plan => plan.id === planId);
  if (!from || !to || to.priceCents >= from.priceCents) return null;
  const effectiveAt = new Date(downgradeEffectiveAt);
  return now < effectiveAt ? { fromPlanId: from.id, toPlanId: to.id, effectiveAt } : null;
}

/**
 * `active`, `grace` (Frist läuft), `suspended` (Zahlung offen) oder `ended` (Vertrag
 * oder kostenlose Zeit beendet). Ohne laufendes Abo, also nie gebucht oder regulär
 * gekündigt, gilt die kostenlose Zeit aus `freeUntil`.
 */
export function accessFor({ status, endedUnpaid, graceUntil }, { startsAt = null, now = new Date(), freeUntil: until = null } = {}) {
  if (status === 'active' || status === 'trialing') return 'active';
  if (UNPAID.has(status)) return graceUntil && new Date(graceUntil) > now ? 'grace' : 'suspended';
  if (status && endedUnpaid) return 'ended';
  if (!startsAt) return 'active';
  return until && now < new Date(until) ? 'active' : 'ended';
}
