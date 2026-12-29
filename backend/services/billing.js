import { createHash } from 'node:crypto';

import { pool } from '../database.js';
import { BETA_DISCOUNT_PERCENT, BILLING_LOCK_REASON, DELETION_DAYS, EXPORT_DAYS, GRACE_DAYS, billingConfiguration } from '../utils/billingConfig.js';
import logger from '../utils/logger.js';
import { publicAppBaseUrl } from '../utils/publicAppUrl.js';
import { RUNNING, UNPAID, accessFor, betaDiscountOpen, freeReminderStage, freeUntil, fromUnix, idOf, isBetaCoupon, pendingDowngrade, pickSubscription, planItem, subscriptionState } from './billingRules.js';
import { sendAccountEmail } from './emailService.js';
import { systemMails } from './emailTemplates.js';
import { StripeError, createStripeClient } from './stripeClient.js';

/**
 * Tarif und Zahlung über Stripe (SO-92), ein Abo je Workspace.
 *
 * Stripe ist die Quelle der Wahrheit: Webhook, Rückkehr vom Bezahlen und der
 * stündliche Lauf lösen nur `syncWorkspace` aus, das den Stand frisch abholt.
 * Doppelte, verspätete oder vertauschte Meldungen ändern deshalb nichts. Alle
 * Änderungen laufen unter der Zeilensperre des Workspaces.
 *
 * Lesemodus (AGB 4.5): 14 Tage nach Fälligkeit, nach Zahlung sofort wieder frei.
 * Ohne Abo gilt er nach dem Ende der kostenlosen Zeit (`freeUntil`), nach einer
 * Buchung ist der Workspace sofort wieder frei.
 * Die Abrechnung hebt nur Sperren auf, die sie selbst gesetzt hat. Hat der
 * Betreiber von Hand entsperrt, sperrt sie denselben Ausfall nicht erneut.
 */

export { BILLING_LOCK_REASON };
const DAY_MS = 86_400_000;
/** Gutscheine für Rabatte des Betreibers (SO-123), je Satz einer. */
const OPERATOR_COUPON = 'so-rabatt-';

export class BillingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'BillingError';
    this.status = status;
    this.code = code;
  }
}

async function inTransaction(db, callback) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function releaseLock(client, workspaceId, reason) {
  const released = await client.query(
    'UPDATE workspaces SET suspended_at = NULL, suspended_reason = NULL, updated_at = NOW() WHERE id = $1 AND suspended_at IS NOT NULL AND suspended_reason = $2 RETURNING id',
    [workspaceId, BILLING_LOCK_REASON],
  );
  if (released.rows.length) await audit(client, workspaceId, 'unsuspend', 'suspended', 'active', reason);
}

const audit = (client, workspaceId, operation, previous, next, reason) => client.query(
  'INSERT INTO control_plane_audit_events (operation, workspace_id, previous_state, next_state, reason) VALUES ($1, $2, $3, $4, $5)',
  [operation, workspaceId, previous, next, reason],
);

export function createBillingService({ env = process.env, db = pool, send = sendAccountEmail, client: injected, now = () => new Date(), catalog = undefined } = {}) {
  const config = billingConfiguration(env, catalog);
  const stripe = injected || (config.enabled ? createStripeClient(config) : null);
  const planById = id => config.plans.find(plan => plan.id === id) || null;
  const betaUntil = freeUntil({ joinedBeforeStart: true, startsAt: config.startsAt });

  /** Beim Wechsel in den Livebetrieb neu beginnen. Testbetrieb darf niemals echte Abos überschreiben. */
  async function lockRow(client, workspaceId) {
    await client.query('INSERT INTO workspace_billing (workspace_id, livemode) VALUES ($1, $2) ON CONFLICT (workspace_id) DO NOTHING', [workspaceId, config.livemode]);
    const row = (await client.query('SELECT * FROM workspace_billing WHERE workspace_id = $1 FOR UPDATE', [workspaceId])).rows[0];
    if (row.livemode === config.livemode) return row;
    if (row.livemode) throw new BillingError(503, 'BILLING_MODE_MISMATCH', 'Die Live-Abrechnung ist derzeit nicht verfügbar. Bitte wenden Sie sich an den Support.');
    await releaseLock(client, workspaceId, 'Wechsel zwischen Test- und Livebetrieb');
    await client.query("DELETE FROM workspace_extension_entitlements WHERE workspace_id = $1 AND source = 'stripe'", [workspaceId]);
    return (await client.query(`
      UPDATE workspace_billing SET livemode = $2, free_reminder_stage = 0, stripe_customer_id = NULL, stripe_subscription_id = NULL, checkout_session_id = NULL, plan_id = NULL,
        status = NULL, ended_unpaid = FALSE, ended_at = NULL, current_period_end = NULL, cancel_at_period_end = FALSE, discount_percent = 0, discount_forfeited_at = NULL,
        grace_until = NULL, locked_at = NULL, synced_at = NULL, downgrade_from_plan_id = NULL, downgrade_effective_at = NULL, updated_at = NOW()
      WHERE workspace_id = $1 RETURNING *`, [workspaceId, config.livemode])).rows[0];
  }

  async function joinedBeforeStart(client, workspaceId) {
    const { rows } = await client.query(`
      SELECT 1 FROM workspaces w
      WHERE w.id = $1 AND ($2::timestamptz IS NULL OR w.created_at < $2 OR EXISTS (
        SELECT 1 FROM beta_requests b JOIN signup_registrations s ON LOWER(s.email) = LOWER(b.email)
        WHERE s.workspace_id = w.id AND b.created_at < $2
          AND (b.status = 'angenommen' OR (b.kind = 'warteliste' AND b.status = 'offen'))))`, [workspaceId, config.startsAt]);
    return rows.length > 0;
  }

  const discountOpen = async (client, row) => betaDiscountOpen({
    joinedBeforeStart: await joinedBeforeStart(client, row.workspace_id), forfeited: Boolean(row.discount_forfeited_at), startsAt: config.startsAt,
  }, now());

  const readTerms = async (client, workspaceId) => (await client.query('SELECT * FROM workspace_operator_terms WHERE workspace_id = $1', [workspaceId])).rows[0] || null;
  /** Rabatt bei der nächsten Buchung: der höhere aus Beta und Konditionen des Betreibers. */
  const bookingDiscount = async (client, row) => Math.max(
    (await readTerms(client, row.workspace_id))?.discount_percent || 0, await discountOpen(client, row) ? BETA_DISCOUNT_PERCENT : 0,
  );
  const freeByOperator = terms => Boolean(terms?.free && (!terms.free_until || new Date(terms.free_until) > now()));

  /**
   * Kostenlose Zeit ohne Abo: `{ until, beta }`, `until` ist `null`, solange die Beta läuft.
   * Hat der Betreiber den Tarif kostenlos gestellt und endet das später, ist `operator` gesetzt
   * und `until` sein Ende (`null` auf Widerruf). `granted` heißt: Die Freischaltung gilt jetzt.
   */
  async function freePeriod(client, workspaceId, { withoutOperator = false } = {}) {
    const regular = await regularFreePeriod(client, workspaceId);
    const terms = withoutOperator ? null : await readTerms(client, workspaceId);
    if (!terms?.free) return regular;
    const granted = freeByOperator(terms);
    // Eine Befristung darf Beta und Testphase nicht verkürzen.
    if (terms.free_until && (!regular.until || regular.until >= terms.free_until)) return { ...regular, granted };
    return { until: terms.free_until, beta: false, operator: true, granted };
  }

  async function regularFreePeriod(client, workspaceId) {
    const beta = await joinedBeforeStart(client, workspaceId);
    if (!config.startsAt) return { until: null, beta };
    const createdAt = (await client.query('SELECT created_at FROM workspaces WHERE id = $1', [workspaceId])).rows[0]?.created_at || null;
    const until = freeUntil({ joinedBeforeStart: beta, createdAt, startsAt: config.startsAt });
    // Bei später Kontoanlage gelten die Erinnerungen der regulären Testphase.
    return { until, beta: beta && until <= betaUntil };
  }

  /** Vorgemerkter Wechsel nach unten (AGB 4.4); bis dahin gilt der bezahlte Tarif. */
  const pendingOf = (row, planId = row.plan_id, status = row.status) => pendingDowngrade({
    downgradeFromPlanId: row.downgrade_from_plan_id, downgradeEffectiveAt: row.downgrade_effective_at, planId, status,
  }, config.plans, now());
  const paidPlanOf = row => planById(pendingOf(row)?.fromPlanId ?? row.plan_id);

  const viewOf = row => ({ status: row.status, endedUnpaid: row.ended_unpaid, endedAt: row.ended_at, graceUntil: row.grace_until });
  const accessOf = (row, free) => free?.granted ? 'active' : accessFor(viewOf(row), { startsAt: config.startsAt, now: now(), freeUntil: free?.until || null });

  async function memberCount(client, workspaceId) {
    return (await client.query(`
      SELECT (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = $1)::int
        + (SELECT COUNT(*) FROM workspace_invitations WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > NOW())::int AS count`, [workspaceId])).rows[0].count;
  }

  async function recipient(client, row) {
    if (row.billing_profile?.billingEmail) return row.billing_profile.billingEmail;
    return (await client.query("SELECT u.email FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.role = 'owner' ORDER BY m.created_at LIMIT 1", [row.workspace_id])).rows[0]?.email || null;
  }

  /** Eine abgeschlossene Checkout-Sitzung kann noch auf die erste Zahlung warten. */
  async function checkoutSettled(row, subscriptions) {
    const session = await stripe.get(`/checkout/sessions/${row.checkout_session_id}`);
    if (session.status === 'expired') return true;
    if (session.status !== 'complete') return false;
    const subscription = subscriptions.find(item => item.id === idOf(session.subscription));
    return subscription?.status === 'canceled' || subscription?.status === 'incomplete_expired';
  }

  /** Offene Links vor einem neuen Checkout oder der Löschung ungültig machen. */
  async function closeCheckout(row) {
    if (!row.checkout_session_id) return;
    const path = `/checkout/sessions/${row.checkout_session_id}`;
    const session = await stripe.get(path);
    if (session.status === 'expired') return;
    if (session.status === 'open') {
      await stripe.post(`${path}/expire`);
      return;
    }
    throw new BillingError(409, 'CHECKOUT_PENDING', 'Die Buchung wird noch geprüft. Bitte öffnen Sie „Tarif & Abrechnung“ und warten Sie die Bestätigung ab.');
  }

  /** Stand bei Stripe abholen und Zugang angleichen. Läuft in der Transaktion des Aufrufers. */
  async function syncLocked(client, row, mails) {
    if (!row.stripe_customer_id) return applyAccess(client, row, mails);
    const list = await stripe.get('/subscriptions', { customer: row.stripe_customer_id, status: 'all', limit: 100, expand: ['data.latest_invoice', 'data.discounts'] });
    const subscription = pickSubscription(list.data || [], config.plans);
    if (row.checkout_session_id && (RUNNING.has(subscription?.status) || await checkoutSettled(row, list.data || []))) {
      await client.query('UPDATE workspace_billing SET checkout_session_id = NULL WHERE workspace_id = $1', [row.workspace_id]);
    }
    if (!subscription) {
      const touched = (await client.query('UPDATE workspace_billing SET synced_at = NOW() WHERE workspace_id = $1 RETURNING *', [row.workspace_id])).rows[0];
      return applyAccess(client, touched, mails);
    }
    const state = subscriptionState(subscription, config.plans);

    const unpaid = UNPAID.has(state.status);
    const sameFailure = row.grace_until && row.stripe_subscription_id === state.subscriptionId;
    const graceUntil = unpaid ? (sameFailure ? row.grace_until : new Date((state.due || now()).getTime() + GRACE_DAYS * DAY_MS)) : null;
    const discounted = state.discountPercent > 0 || (row.stripe_subscription_id === state.subscriptionId && row.discount_percent > 0);
    // Der vorgemerkte Wechsel bleibt, bis der bezahlte Zeitraum vorbei ist oder Stripe einen anderen Tarif meldet.
    const pending = row.stripe_subscription_id === state.subscriptionId ? pendingOf(row, state.planId, state.status) : null;
    const next = (await client.query(`
      UPDATE workspace_billing SET stripe_subscription_id = $2, plan_id = $3, status = $4, ended_unpaid = $5, current_period_end = $6,
        cancel_at_period_end = $7, discount_percent = $8, grace_until = $9, ended_at = $11,
        discount_forfeited_at = CASE WHEN $10 THEN COALESCE(discount_forfeited_at, NOW()) ELSE discount_forfeited_at END,
        downgrade_from_plan_id = $12, downgrade_effective_at = $13, synced_at = NOW(), updated_at = NOW()
      WHERE workspace_id = $1 RETURNING *`, [row.workspace_id, state.subscriptionId, state.planId, state.status, state.endedUnpaid, state.currentPeriodEnd,
      state.cancelAtPeriodEnd, state.discountPercent, graceUntil, state.status === 'canceled' && discounted, state.endedAt,
      pending?.fromPlanId ?? null, pending?.effectiveAt ?? null])).rows[0];
    await syncAddons(client, row.workspace_id, subscription, state);
    return applyAccess(client, next, mails, { paymentFailed: unpaid && !sameFailure ? graceUntil : null });
  }

  /**
   * Zusatzfunktionen aus dem Abo übernehmen. Steht eine nicht mehr darin, gilt sie bis
   * zum Ende des bezahlten Zeitraums, mit dem Abo endet sie sofort. Ist der Preis einer
   * Zusatzfunktion nicht hinterlegt, bleibt ihr Stand unverändert.
   */
  async function syncAddons(client, workspaceId, subscription, state) {
    const known = config.addons.map(addon => addon.id);
    if (!known.length) return;
    const running = RUNNING.has(state.status);
    const prices = new Set(running ? subscription.items.data.map(item => idOf(item.price)) : []);
    const booked = config.addons.filter(addon => prices.has(addon.stripePriceId)).map(addon => addon.id);
    if (booked.length) {
      await client.query(`
        INSERT INTO workspace_extension_entitlements (workspace_id, extension_id, source) SELECT $1, id, 'stripe' FROM UNNEST($2::text[]) AS id
        ON CONFLICT (workspace_id, extension_id, source) DO UPDATE SET ends_at = NULL, updated_at = NOW() WHERE workspace_extension_entitlements.ends_at IS NOT NULL`, [workspaceId, booked]);
    }
    const end = running ? state.currentPeriodEnd : state.endedAt || now();
    await client.query(`
      UPDATE workspace_extension_entitlements SET ends_at = $4, updated_at = NOW()
      WHERE workspace_id = $1 AND source = 'stripe' AND extension_id = ANY($2::text[]) AND NOT (extension_id = ANY($3::text[]))
        AND (ends_at IS NULL OR ends_at > $4)`, [workspaceId, known, booked, end]);
  }

  /**
   * Sperre setzen oder aufheben, wie es der Zugang verlangt, und vor dem Ende der
   * kostenlosen Zeit erinnern. Hat der Betreiber von Hand entsperrt, bleibt `locked_at`
   * stehen und dieselbe Sperre kommt nicht wieder.
   */
  async function applyAccess(client, row, mails, { paymentFailed = null, revoked = false } = {}) {
    let next = row;
    const running = RUNNING.has(next.status);
    const free = running ? null : await freePeriod(client, next.workspace_id);
    const access = accessOf(next, free);
    const locked = access === 'suspended' || access === 'ended';
    if (locked && !next.locked_at) {
      next = (await client.query('UPDATE workspace_billing SET locked_at = NOW() WHERE workspace_id = $1 RETURNING *', [next.workspace_id])).rows[0];
      const suspended = await client.query('UPDATE workspaces SET suspended_at = NOW(), suspended_reason = $2, updated_at = NOW() WHERE id = $1 AND suspended_at IS NULL RETURNING id', [next.workspace_id, BILLING_LOCK_REASON]);
      if (suspended.rows.length) {
        const neverBooked = !next.stripe_subscription_id;
        const operatorEnded = revoked || Boolean(free?.operator);
        // Eine abgelaufene Testphase oder Beta beendet den Vertrag nicht (AGB 4.6): kein Löschdatum.
        const deletableFrom = access === 'ended' && !neverBooked ? new Date(now().getTime() + EXPORT_DAYS * DAY_MS) : null;
        await audit(client, next.workspace_id, 'suspend', 'active', 'suspended', `${BILLING_LOCK_REASON} (${neverBooked ? (operatorEnded ? 'kostenlose Freischaltung beendet' : free?.beta ? 'Beta-Zeit abgelaufen' : 'Testphase abgelaufen') : next.status})`);
        mails.push(neverBooked
          ? { kind: 'freePeriodEnded', to: await recipient(client, next), beta: Boolean(free?.beta), operator: operatorEnded }
          : { kind: 'billingLocked', to: await recipient(client, next), ended: access === 'ended', deletableFrom });
      }
    } else if (!locked && next.locked_at) {
      next = (await client.query('UPDATE workspace_billing SET locked_at = NULL WHERE workspace_id = $1 RETURNING *', [next.workspace_id])).rows[0];
      await releaseLock(client, next.workspace_id, running ? 'Abrechnung: Zahlung eingegangen' : 'Abrechnung: kostenlose Zeit verlängert');
    }
    if (access === 'grace' && paymentFailed) mails.push({ kind: 'paymentFailed', to: await recipient(client, next), graceUntil: paymentFailed });
    if (!running && access === 'active' && free?.until) {
      const stage = freeReminderStage(free, now());
      if (stage > next.free_reminder_stage) {
        next = (await client.query('UPDATE workspace_billing SET free_reminder_stage = $2, updated_at = NOW() WHERE workspace_id = $1 RETURNING *', [next.workspace_id, stage])).rows[0];
        // Die Mail nennt den letzten kostenlosen Tag. Beta und Freischaltung enden exakt um Mitternacht.
        const until = free.beta || free.operator ? new Date(free.until.getTime() - 1) : free.until;
        mails.push({ kind: 'freePeriodEnding', to: await recipient(client, next), until, beta: free.beta, operator: Boolean(free.operator), discountPercent: await bookingDiscount(client, next) });
      }
    }
    return next;
  }

  /**
   * Beendetes Abo im Lesemodus (AGB 9.4) mit seinen Fristen, sonst `null`. Eine abgelaufene
   * Testphase oder Beta ohne Buchung zählt nicht: Der kostenlose Vertrag läuft weiter, bis
   * jemand kündigt, und so lange bleiben die Daten im Lesemodus (AGB 4.6). Die 30 Tage
   * zum Exportieren zählen ab dem Tag, an dem der Lesemodus wirklich begann. Hat der
   * Betreiber von Hand entsperrt oder läuft ein Bezahlvorgang, gilt der Vertrag nicht als beendet.
   */
  async function contractEnd(client, row, suspendedAt) {
    if (!row.stripe_subscription_id || row.livemode !== config.livemode || RUNNING.has(row.status) || row.checkout_session_id || !row.locked_at || !suspendedAt) return null;
    const free = await freePeriod(client, row.workspace_id);
    if (accessOf(row, free) !== 'ended') return null;
    const ends = [row.ended_at, row.ended_unpaid ? null : free.until].filter(Boolean).map(value => new Date(value).getTime());
    const readOnlySince = Math.max(...ends, new Date(row.locked_at).getTime(), new Date(suspendedAt).getTime());
    const deletableFrom = new Date(readOnlySince + EXPORT_DAYS * DAY_MS);
    return {
      reason: row.ended_unpaid ? 'unpaid' : 'cancelled',
      endedAt: new Date(ends.length ? Math.max(...ends) : readOnlySince),
      deletableFrom,
      deleteBy: new Date(deletableFrom.getTime() + DELETION_DAYS * DAY_MS),
      due: now() >= deletableFrom,
    };
  }

  async function deliver(mails) {
    const link = `${publicAppBaseUrl(env)}/#settings/billing`;
    for (const { kind, to, ...details } of mails) {
      if (!to) continue;
      try {
        await send({ to, ...systemMails[kind]({ email: to, link, ...details }) });
      } catch (error) {
        logger.warn('Mail zur Abrechnung konnte nicht versendet werden', { kind, error: error.message });
      }
    }
  }

  async function withRow(workspaceId, callback) {
    const mails = [];
    const result = await inTransaction(db, async client => callback(client, await lockRow(client, workspaceId), mails));
    await deliver(mails);
    return result;
  }

  const syncWorkspace = workspaceId => withRow(workspaceId, (client, row, mails) => syncLocked(client, row, mails));

  /** Gespeicherte Rechnungsanschrift, sonst Vorschlag aus den Firmendaten. */
  async function billingProfile(client, row) {
    if (row.billing_profile) return row.billing_profile;
    const company = (await client.query('SELECT name, address, postal_code, city, country, email FROM company WHERE workspace_id = $1 LIMIT 1', [row.workspace_id])).rows[0];
    if (!company) return null;
    return {
      legalName: company.name || '', contactName: '', billingEmail: company.email || '', vatId: '', addressLine1: company.address || '', addressLine2: '',
      postalCode: company.postal_code || '', city: company.city || '', countryCode: /^(deutschland|germany|de)$/i.test(company.country || '') ? 'DE' : '', purchaseOrderRef: '',
    };
  }

  const customerParams = profile => ({
    name: profile.legalName,
    ...(profile.billingEmail ? { email: profile.billingEmail } : {}),
    address: { line1: profile.addressLine1, line2: profile.addressLine2 || '', postal_code: profile.postalCode, city: profile.city, country: profile.countryCode },
    invoice_settings: { custom_fields: [
      ...(profile.vatId ? [{ name: 'USt-IdNr.', value: profile.vatId.slice(0, 30) }] : []),
      ...(profile.purchaseOrderRef ? [{ name: 'Bestellnummer', value: profile.purchaseOrderRef.slice(0, 30) }] : []),
    ] },
  });

  async function assertPlanFits(client, workspaceId, plan) {
    if (await memberCount(client, workspaceId) > plan.maxMembers) {
      throw new BillingError(409, 'PLAN_TOO_SMALL', `Der Tarif ${plan.name} ist für ${plan.maxMembers === 1 ? 'eine Person' : `${plan.maxMembers} Nutzer`} gedacht. Bitte entfernen Sie zuerst weitere Mitglieder und offene Einladungen.`);
    }
  }

  /** Der Preis bei Stripe (Tarif oder Zusatzfunktion) muss dem angezeigten entsprechen, sonst wird nicht gebucht. */
  async function assertPrice(plan) {
    const price = await stripe.get(`/prices/${encodeURIComponent(plan.stripePriceId)}`);
    if (price.active !== true || price.unit_amount !== plan.priceCents || price.currency !== 'eur' || price.recurring?.interval !== 'month' || price.recurring?.interval_count !== 1
      || price.tax_behavior === 'inclusive') {
      logger.error('Stripe-Preis passt nicht zum Tarif', { planId: plan.id });
      throw new BillingError(503, 'PLAN_UNAVAILABLE', `${plan.name} ist gerade nicht buchbar. Bitte wenden Sie sich an den Support.`);
    }
  }

  const requirePlan = planId => {
    const plan = planById(planId);
    if (!plan) throw new BillingError(400, 'PLAN_INVALID', 'Bitte einen Tarif auswählen.');
    return plan;
  };

  const requireAddon = extensionId => {
    const addon = config.addons.find(entry => entry.id === extensionId);
    if (!addon) throw new BillingError(404, 'ADDON_UNAVAILABLE', 'Diese Zusatzfunktion ist derzeit nicht buchbar.');
    return addon;
  };

  /** Dauerhafter Gutschein über genau diesen Satz; wird beim ersten Gebrauch bei Stripe angelegt. */
  async function operatorCoupon(percent) {
    const id = `${OPERATOR_COUPON}${percent}`;
    let coupon;
    try { coupon = await stripe.get(`/coupons/${id}`); } catch (error) {
      if (!(error instanceof StripeError) || error.stripeStatus !== 404) throw error;
      coupon = await stripe.post('/coupons', { id, percent_off: percent, duration: 'forever', name: `Rabatt ${percent} %` }, id);
    }
    if (coupon.valid !== true || coupon.duration !== 'forever' || coupon.percent_off !== percent || coupon.amount_off != null || coupon.applies_to?.products?.length) {
      logger.error('Stripe-Gutschein für den Betreiberrabatt passt nicht', { percent });
      throw new BillingError(503, 'DISCOUNT_UNAVAILABLE', 'Der Rabatt ist gerade nicht verfügbar. Bitte versuchen Sie es später erneut.');
    }
    return id;
  }

  /** Satz eines Gutscheins, `null`, wenn es ihn bei Stripe nicht mehr gibt. */
  async function couponPercent(id) {
    try { return (await stripe.get(`/coupons/${encodeURIComponent(id)}`)).percent_off || 0; } catch (error) {
      if (error instanceof StripeError && error.stripeStatus === 404) return null;
      throw error;
    }
  }

  /**
   * Gutschein eines laufenden Abos an die Konditionen angleichen. Der höhere Rabatt gilt;
   * entfällt der eigene, kommt der vorherige Gutschein (etwa Beta) zurück.
   */
  async function applyOperatorCoupon(row, percent, previousCoupon) {
    const path = `/subscriptions/${row.stripe_subscription_id}`;
    const subscription = await stripe.get(path, { expand: ['discounts'] });
    const current = (subscription.discount || subscription.discounts?.find?.(entry => typeof entry === 'object'))?.coupon?.id || null;
    const own = current?.startsWith(OPERATOR_COUPON);
    let previous = current && !own ? current : previousCoupon;
    const base = previous ? await couponPercent(previous) : 0;
    if (base === null) previous = null;
    if (percent > (base || 0)) {
      const coupon = await operatorCoupon(percent);
      if (coupon !== current) await stripe.post(path, { discounts: [{ coupon }] });
      return previous;
    }
    if (own) await stripe.post(path, { discounts: previous ? [{ coupon: previous }] : '' });
    return null;
  }

  /**
   * Kostenloser Tarif im laufenden Abo: Der Gutschein über 100 % hängt an der Position des
   * Tarifs, nicht am Abo. Zusatzfunktionen werden weiter berechnet, mit dem Rabatt des Abos.
   */
  async function applyFreePlan(row, free) {
    const path = `/subscriptions/${row.stripe_subscription_id}`;
    const item = planItem(await stripe.get(path, { expand: ['items.data.discounts'] }), config.plans);
    const isFree = Boolean(item.discounts?.length);
    if (free === isFree) return;
    await stripe.post(path, { items: [{ id: item.id, discounts: free ? [{ coupon: await operatorCoupon(100) }] : '' }], proration_behavior: 'none' });
  }

  /** Im laufenden Abo gilt „kostenlos“ nur auf Widerruf; eine Befristung stammt aus der Zeit davor. */
  const planIsFree = terms => Boolean(terms?.free && !terms.free_until);

  return {
    config,
    syncWorkspace,
    freeByOperator,

    /** Stand für das Dashboard. Liest nur: keine Sperre, keine Mail, kein Aufruf bei Stripe. */
    async snapshot(workspaceId) {
      if (!config.enabled) return null;
      const row = (await db.query('SELECT * FROM workspace_billing WHERE workspace_id = $1 AND livemode = $2', [workspaceId, config.livemode])).rows[0] || { workspace_id: workspaceId };
      const running = RUNNING.has(row.status);
      const free = running ? null : await freePeriod(db, workspaceId);
      const access = accessOf(row, free);
      const isFree = Boolean(free && (access === 'active' || !row.stripe_subscription_id));
      const plan = isFree ? null : paidPlanOf(row);
      return {
        testMode: !config.livemode,
        running,
        planName: isFree ? (free.operator ? 'Kostenlos freigeschaltet' : free.beta ? 'Beta-Zugang' : 'Testphase') : plan?.name ?? null,
        priceCents: plan?.priceCents ?? null,
        status: row.status ?? null,
        access,
        freeKind: isFree ? (free.operator ? 'operator' : free.beta ? 'beta' : 'trial') : null,
        freeUntil: isFree ? free.until : null,
        currentPeriodEnd: running ? row.current_period_end : null,
        cancelAtPeriodEnd: running && Boolean(row.cancel_at_period_end),
        discountPercent: running ? (planIsFree(await readTerms(db, workspaceId)) ? 100 : row.discount_percent) : await bookingDiscount(db, row),
      };
    },

    /**
     * Konditionen des Betreibers setzen (SO-123). `free` stellt den Tarif kostenlos, ohne
     * `freeUntil` auf Widerruf. Bei laufendem Abo wirkt beides als Gutschein bei Stripe;
     * eine Befristung ist dann nicht möglich, weil der Gutschein dauerhaft gilt.
     */
    async setOperatorTerms(workspaceId, { free = false, freeUntil: until = null, discountPercent = 0, note = null, actor = null }) {
      const mails = [];
      const save = async client => {
        if (!(await client.query('SELECT 1 FROM workspaces WHERE id = $1', [workspaceId])).rows.length) {
          throw new BillingError(404, 'WORKSPACE_NOT_FOUND', 'Workspace nicht gefunden.');
        }
        const old = await readTerms(client, workspaceId);
        let row = config.enabled ? await syncLocked(client, await lockRow(client, workspaceId), mails) : null;
        const running = Boolean(row && RUNNING.has(row.status));
        if (running && free && until) {
          throw new BillingError(409, 'FREE_UNTIL_WITH_SUBSCRIPTION', 'Bei laufendem Abo lässt sich der Tarif nur auf Widerruf kostenlos stellen, nicht befristet.');
        }
        let previousCoupon = old?.previous_coupon ?? null;
        if (running) {
          previousCoupon = await applyOperatorCoupon(row, discountPercent, previousCoupon);
          await applyFreePlan(row, free);
        }
        // Ein offener Bezahlvorgang trägt noch den alten Preis.
        if (row && !running && row.checkout_session_id) {
          await closeCheckout(row);
          row = (await client.query('UPDATE workspace_billing SET checkout_session_id = NULL WHERE workspace_id = $1 RETURNING *', [workspaceId])).rows[0];
        }
        await client.query(`
          INSERT INTO workspace_operator_terms (workspace_id, free, free_until, discount_percent, previous_coupon, note, updated_by, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
          ON CONFLICT (workspace_id) DO UPDATE SET free = EXCLUDED.free, free_until = EXCLUDED.free_until, discount_percent = EXCLUDED.discount_percent,
            previous_coupon = EXCLUDED.previous_coupon, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [workspaceId, free, free ? until : null, discountPercent, previousCoupon, note, actor]);
        const describe = (isFree, percent) => (isFree ? 'free' : `discount:${percent}`);
        await audit(client, workspaceId, 'operator-terms', describe(old?.free, old?.discount_percent || 0), describe(free, discountPercent), note || 'Konditionen geändert');
        if (running) {
          // Der Gutschein steht schon bei Stripe: Ein Fehler beim Abholen darf ihn hier nicht verwerfen, der tägliche Abgleich holt den Stand nach.
          try { await syncLocked(client, row, mails); } catch (error) {
            if (!(error instanceof StripeError)) throw error;
            logger.warn('Abgleich nach geänderten Konditionen fehlgeschlagen', { workspaceId, code: error.code });
          }
        } else if (row) {
          const period = await freePeriod(client, workspaceId);
          // Neues Ende der Freischaltung: wieder daran erinnern, auch wenn die Mails zur Testphase schon verschickt sind.
          if (period.operator && period.until && period.until.getTime() !== (old?.free && old.free_until?.getTime())) {
            row = (await client.query('UPDATE workspace_billing SET free_reminder_stage = 0 WHERE workspace_id = $1 RETURNING *', [workspaceId])).rows[0];
          }
          await applyAccess(client, row, mails, { revoked: freeByOperator(old) && !free });
        }
      };
      try { await inTransaction(db, save); } catch (error) {
        if (!(error instanceof StripeError)) throw error;
        logger.warn('Konditionen konnten bei Stripe nicht gesetzt werden', { workspaceId, code: error.code });
        throw new BillingError(503, 'STRIPE_UNAVAILABLE', 'Stripe hat die Änderung nicht angenommen. Bitte versuchen Sie es später erneut.');
      }
      await deliver(mails);
    },

    /** Abostand für die Freischaltung von Zusatzfunktionen; liest nur, ohne Stripe zu fragen. */
    async addonState(workspaceId) {
      if (!config.enabled) return { billingEnabled: false };
      const row = (await db.query('SELECT * FROM workspace_billing WHERE workspace_id = $1 AND livemode = $2', [workspaceId, config.livemode])).rows[0] || { workspace_id: workspaceId };
      const running = RUNNING.has(row.status);
      const free = running ? null : await freePeriod(db, workspaceId, { withoutOperator: true });
      return {
        billingEnabled: true,
        free: !running && accessOf(row, free) === 'active',
        freeUntil: free?.until || null,
        canBook: row.status === 'active' && !row.cancel_at_period_end,
        bookableIds: config.addons.map(addon => addon.id),
        discountPercent: running ? row.discount_percent : await bookingDiscount(db, row),
      };
    },

    /**
     * Zusatzfunktion zum laufenden Abo buchen: sofort nutzbar, der angebrochene Monat wird
     * anteilig berechnet. Ist sie gekündigt, aber noch bezahlt, läuft sie ohne neue Zahlung weiter.
     */
    async bookAddon(workspaceId, extensionId) {
      const addon = requireAddon(extensionId);
      await assertPrice(addon);
      const outcome = await withRow(workspaceId, async (client, current, mails) => {
        const row = await syncLocked(client, current, mails);
        if (row.status !== 'active' || row.cancel_at_period_end) return { error: [409, 'ADDON_NEEDS_PLAN', 'Zusatzfunktionen lassen sich zu einem laufenden, bezahlten Tarif buchen. Den Tarif wählen Sie unter Tarif & Abrechnung.'] };
        const path = `/subscriptions/${row.stripe_subscription_id}`;
        const subscription = await stripe.get(path);
        if (subscription.items.data.some(item => idOf(item.price) === addon.stripePriceId)) return {};
        const paidUntil = (await client.query("SELECT ends_at FROM workspace_extension_entitlements WHERE workspace_id = $1 AND extension_id = $2 AND source = 'stripe' AND ends_at > $3", [workspaceId, addon.id, now()])).rows[0];
        // Mit `pending_if_incomplete` nimmt Stripe keinen Steuersatz je Position an. Er steht
        // deshalb am Abo und gilt für jede Position ohne eigenen Satz.
        if (!config.automaticTax && !(subscription.default_tax_rates || []).some(rate => idOf(rate) === config.taxRate)) {
          await stripe.post(path, { default_tax_rates: [config.taxRate] });
        }
        const updated = await stripe.post(path, {
          items: [{ price: addon.stripePriceId }],
          ...(paidUntil ? { proration_behavior: 'none' } : { proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete' }),
        });
        if (updated.pending_update) return { error: [402, 'ADDON_UNPAID', 'Die Zahlung hat nicht geklappt, es wurde nichts gebucht. Bitte prüfen Sie Ihre Zahlungsart unter Tarif & Abrechnung.'] };
        await syncLocked(client, row, mails);
        return {};
      });
      if (outcome.error) throw new BillingError(...outcome.error);
      return { extensionId: addon.id };
    },

    /** Kündigung zum Ende des bezahlten Zeitraums, ohne Erstattung. */
    async cancelAddon(workspaceId, extensionId) {
      const addon = requireAddon(extensionId);
      return withRow(workspaceId, async (client, row, mails) => {
        if (!row.stripe_subscription_id) throw new BillingError(409, 'ADDON_NOT_BOOKED', 'Diese Zusatzfunktion ist nicht gebucht.');
        const path = `/subscriptions/${row.stripe_subscription_id}`;
        const item = (await stripe.get(path)).items.data.find(entry => idOf(entry.price) === addon.stripePriceId);
        if (item) await stripe.post(path, { items: [{ id: item.id, deleted: true }], proration_behavior: 'none' });
        await syncLocked(client, row, mails);
        const entitlement = (await client.query("SELECT ends_at FROM workspace_extension_entitlements WHERE workspace_id = $1 AND extension_id = $2 AND source = 'stripe'", [workspaceId, addon.id])).rows[0];
        if (!entitlement) throw new BillingError(409, 'ADDON_NOT_BOOKED', 'Diese Zusatzfunktion ist nicht gebucht.');
        return { extensionId: addon.id, endsAt: entitlement.ends_at };
      });
    },

    async overview(workspaceId, user = {}) {
      return withRow(workspaceId, async (client, current, mails) => {
        // Kurz nach dem Bezahlen kann der Webhook noch fehlen: selbst nachsehen.
        let row = current;
        if (row.checkout_session_id && !RUNNING.has(row.status)) {
          try { row = await syncLocked(client, row, mails); } catch (error) { if (!(error instanceof StripeError)) throw error; }
        }
        // Ohne Abo die kostenlose Zeit gleich hier prüfen, nicht erst im stündlichen Lauf.
        if (!RUNNING.has(row.status)) row = await applyAccess(client, row, mails);
        const plan = paidPlanOf(row);
        const pending = row.cancel_at_period_end ? null : pendingOf(row);
        const running = RUNNING.has(row.status);
        const free = running ? null : await freePeriod(client, row.workspace_id);
        const access = accessOf(row, free);
        // Ohne laufendes Abo: kostenlose Zeit, solange sie läuft. Nie gebucht und abgelaufen: Lesemodus ohne Vertrag.
        const freeView = free && (access === 'active' || !row.stripe_subscription_id);
        const terms = await readTerms(client, row.workspace_id);
        const betaOpen = running ? false : await discountOpen(client, row);
        const byOperator = (terms?.discount_percent || 0) === row.discount_percent;
        const ownDiscount = running
          ? (planIsFree(terms) ? 100 : byOperator || row.discount_percent !== BETA_DISCOUNT_PERCENT ? row.discount_percent : 0)
          : (terms?.discount_percent || 0) > (betaOpen ? BETA_DISCOUNT_PERCENT : 0) ? terms.discount_percent : 0;
        return {
          account: { email: user.email, name: user.name, status: 'active' },
          // Vom Betreiber eingeräumter Rabatt; der höhere von ihm und dem Beta-Rabatt gilt.
          ownDiscountPercent: ownDiscount,
          subscription: freeView
            ? {
              planName: free.operator ? 'Kostenlos freigeschaltet' : free.beta ? 'Beta-Zugang' : 'Testphase', status: access === 'active' ? 'active' : 'canceled', access,
              free: true, freeUntil: free.until, freeKind: free.operator ? 'operator' : free.beta ? 'beta' : 'trial', stripeCustomerConfigured: Boolean(row.stripe_customer_id),
            }
            : row.status ? {
              planId: plan?.id ?? row.plan_id, planName: plan?.name || null, status: row.status, access, currentPeriodEnd: row.current_period_end,
              cancelAtPeriodEnd: row.cancel_at_period_end, graceUntil: row.grace_until, stripeCustomerConfigured: Boolean(row.stripe_customer_id),
              ...(pending ? { scheduledPlanId: pending.toPlanId, scheduledPlanName: planById(pending.toPlanId)?.name || null, scheduledPlanAt: pending.effectiveAt } : {}),
            } : null,
          limits: running && plan ? { maxWorkspaces: null, maxMembers: plan.maxMembers } : null,
          billingProfile: await billingProfile(client, row),
          stripeConfigured: true,
          planChange: running && row.status === 'active' && !row.cancel_at_period_end,
          testMode: !config.livemode,
          beta: running
            ? { eligible: row.discount_percent === BETA_DISCOUNT_PERCENT && !ownDiscount, discountPercent: row.discount_percent }
            : { eligible: betaOpen, discountPercent: BETA_DISCOUNT_PERCENT },
        };
      });
    },

    plans: () => ({ plans: config.plans.map(plan => ({ ...plan, maxWorkspaces: null, checkoutAvailable: true, netPrice: true })) }),

    async saveProfile(workspaceId, profile) {
      return withRow(workspaceId, async (client, row) => {
        if (row.stripe_customer_id) await stripe.post(`/customers/${row.stripe_customer_id}`, customerParams(profile));
        await client.query('UPDATE workspace_billing SET billing_profile = $2, updated_at = NOW() WHERE workspace_id = $1', [workspaceId, JSON.stringify(profile)]);
        return { billingProfile: profile };
      });
    },

    async checkout(workspaceId, planId, user = {}) {
      const plan = requirePlan(planId);
      // Der Kunde wird in einer eigenen Transaktion gemerkt, damit ein Fehler danach keinen zweiten anlegt.
      await withRow(workspaceId, async (client, row) => {
        const profile = await billingProfile(client, row);
        if (!profile || ['legalName', 'addressLine1', 'postalCode', 'city', 'countryCode'].some(field => !profile[field])) {
          throw new BillingError(409, 'BILLING_PROFILE_REQUIRED', 'Bitte speichern Sie zuerst unten Ihre Rechnungsanschrift.');
        }
        if (!config.automaticTax && profile.countryCode !== 'DE') {
          throw new BillingError(409, 'COUNTRY_NOT_SUPPORTED', 'Die Buchung ist derzeit nur mit einer Rechnungsanschrift in Deutschland möglich. Bitte wenden Sie sich an den Support.');
        }
        await assertPlanFits(client, workspaceId, plan);
        if (row.stripe_customer_id) return;
        const params = { ...customerParams({ ...profile, billingEmail: profile.billingEmail || user.email }), preferred_locales: ['de'], metadata: { workspace_id: workspaceId } };
        // Schlüssel samt Inhalt: Nach einer Korrektur der Anschrift würde Stripe denselben Schlüssel ablehnen.
        const customer = await stripe.post('/customers', params, `so-customer-${createHash('sha256').update(JSON.stringify(params)).digest('hex')}`);
        await client.query('UPDATE workspace_billing SET stripe_customer_id = $2, billing_profile = COALESCE(billing_profile, $3), updated_at = NOW() WHERE workspace_id = $1', [workspaceId, customer.id, JSON.stringify(profile)]);
      });
      await assertPrice(plan);
      return withRow(workspaceId, async (client, current, mails) => {
        const row = await syncLocked(client, current, mails);
        if (RUNNING.has(row.status)) return { running: true };
        // Seit der Anlage des Stripe-Kunden können Einladungen hinzugekommen sein.
        await assertPlanFits(client, workspaceId, plan);
        const terms = await readTerms(client, workspaceId);
        if (freeByOperator(terms) && !terms.free_until) {
          throw new BillingError(409, 'FREE_BY_OPERATOR', 'Ihr Arbeitsbereich ist kostenlos freigeschaltet. Eine Buchung ist nicht nötig.');
        }
        const discount = await discountOpen(client, row);
        const own = terms?.discount_percent || 0;
        const ownCoupon = own > (discount ? BETA_DISCOUNT_PERCENT : 0) ? await operatorCoupon(own) : null;
        if (!ownCoupon && discount && !isBetaCoupon(await stripe.get(`/coupons/${encodeURIComponent(config.betaCoupon)}`), config.betaCoupon)) {
          logger.error('Stripe-Gutschein für Beta-Teilnehmer ist nicht dauerhaft 30 %');
          throw new BillingError(503, 'BETA_DISCOUNT_UNAVAILABLE', 'Ihr Beta-Rabatt ist gerade nicht verfügbar. Bitte versuchen Sie es später erneut, damit Sie nicht zum vollen Preis buchen.');
        }
        // Nur ein offener Bezahlvorgang je Workspace, sonst wären zwei Abos möglich.
        await closeCheckout(row);
        const base = `${publicAppBaseUrl(env)}/#settings/billing`;
        const session = await stripe.post('/checkout/sessions', {
          mode: 'subscription',
          customer: row.stripe_customer_id,
          client_reference_id: workspaceId,
          line_items: [{ price: plan.stripePriceId, quantity: 1, ...(config.automaticTax ? {} : { tax_rates: [config.taxRate] }) }],
          ...(ownCoupon || discount ? { discounts: [{ coupon: ownCoupon || config.betaCoupon }] } : {}),
          ...(config.automaticTax ? { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, customer_update: { name: 'auto', address: 'auto' } } : {}),
          locale: 'de',
          success_url: `${base}?checkout=success`,
          cancel_url: `${base}?checkout=cancelled`,
          metadata: { workspace_id: workspaceId },
          subscription_data: { metadata: { workspace_id: workspaceId } },
        });
        await client.query('UPDATE workspace_billing SET checkout_session_id = $2, updated_at = NOW() WHERE workspace_id = $1', [workspaceId, session.id]);
        // Fällt der eigene Rabatt später weg, lebt der zugesagte Beta-Rabatt wieder auf, sonst keiner aus einem früheren Abo.
        await client.query('UPDATE workspace_operator_terms SET previous_coupon = $2 WHERE workspace_id = $1', [workspaceId, ownCoupon && discount ? config.betaCoupon : null]);
        return { url: session.url };
      }).then(result => {
        if (result.running) throw new BillingError(409, 'SUBSCRIPTION_EXISTS', 'Für diesen Workspace läuft bereits ein Abo. Bitte laden Sie die Seite neu.');
        return result;
      });
    },

    async portal(workspaceId) {
      return withRow(workspaceId, async (_client, row) => {
        if (!row.stripe_customer_id) throw new BillingError(409, 'NO_CUSTOMER', 'Das Kundenportal gibt es ab der ersten Buchung.');
        const session = await stripe.post('/billing_portal/sessions', { customer: row.stripe_customer_id, configuration: config.portalConfiguration, locale: 'de', return_url: `${publicAppBaseUrl(env)}/#settings/billing` });
        return { url: session.url };
      });
    },

    /**
     * AGB 4.4: höhere Stufe sofort mit anteiliger Berechnung. Niedrigere Stufe zum
     * nächsten Zeitraum: Stripe berechnet ab der nächsten Rechnung den kleineren Preis,
     * bis dahin gilt in der App der bezahlte Tarif. Der Wechsel lässt sich bis dahin
     * zurücknehmen, ohne dass etwas nachberechnet wird. Kein Zeitplan bei Stripe, weil
     * der die Kündigung im Kundenportal sperren würde.
     */
    async changePlan(workspaceId, planId) {
      const plan = requirePlan(planId);
      await assertPrice(plan);
      const outcome = await withRow(workspaceId, async (client, current, mails) => {
        const row = await syncLocked(client, current, mails);
        if (row.status !== 'active' || row.cancel_at_period_end) return { error: [409, 'PLAN_CHANGE_UNAVAILABLE', 'Der Tarif lässt sich nur bei einem laufenden, bezahlten Abo wechseln.'] };
        const pending = pendingOf(row);
        const paid = paidPlanOf(row);
        if (row.plan_id === plan.id) return pending ? { effectiveAt: pending.effectiveAt } : {};
        const subscription = await stripe.get(`/subscriptions/${row.stripe_subscription_id}`);
        const item = { id: planItem(subscription, config.plans).id, price: plan.stripePriceId };
        const remember = (from, at) => client.query(
          'UPDATE workspace_billing SET downgrade_from_plan_id = $2, downgrade_effective_at = $3, updated_at = NOW() WHERE workspace_id = $1 RETURNING *', [workspaceId, from, at],
        ).then(result => result.rows[0]);

        // Zurück zum bezahlten Tarif: nur die nächste Rechnung wieder anpassen.
        if (pending && plan.id === pending.fromPlanId) {
          await stripe.post(`/subscriptions/${row.stripe_subscription_id}`, { items: [item], proration_behavior: 'none' });
          await syncLocked(client, await remember(null, null), mails);
          return {};
        }
        await assertPlanFits(client, workspaceId, plan);
        const upgrade = plan.priceCents > (paid?.priceCents ?? 0);
        const updated = await stripe.post(`/subscriptions/${row.stripe_subscription_id}`, {
          items: [item],
          ...(upgrade ? { proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete' } : { proration_behavior: 'none' }),
        });
        if (upgrade) {
          await syncLocked(client, await remember(null, null), mails);
          return updated.pending_update ? { error: [402, 'PLAN_CHANGE_UNPAID', 'Die Zahlung für den Wechsel hat nicht geklappt. Ihr bisheriger Tarif läuft weiter. Bitte prüfen Sie Ihre Zahlungsart.'] } : {};
        }
        const effectiveAt = subscriptionState(updated, config.plans).currentPeriodEnd || row.current_period_end;
        const next = await syncLocked(client, await remember(paid?.id ?? row.plan_id, effectiveAt), mails);
        return { effectiveAt: pendingOf(next)?.effectiveAt ?? null };
      });
      if (outcome.error) throw new BillingError(...outcome.error);
      return { planId: plan.id, effectiveAt: outcome.effectiveAt ?? null };
    },

    async history(workspaceId) {
      const row = (await db.query('SELECT stripe_customer_id, livemode FROM workspace_billing WHERE workspace_id = $1', [workspaceId])).rows[0];
      if (!row?.stripe_customer_id || row.livemode !== config.livemode) return { payments: [] };
      const invoices = await stripe.get('/invoices', { customer: row.stripe_customer_id, limit: 36 });
      return {
        payments: (invoices.data || []).filter(invoice => !['draft', 'void'].includes(invoice.status)).map(invoice => ({
          id: invoice.number || invoice.id,
          planName: [...config.plans, ...config.addons].find(plan => invoice.lines?.data?.some(line => idOf(line.price) === plan.stripePriceId))?.name || null,
          amountCents: invoice.total,
          currency: invoice.currency,
          status: invoice.status,
          paidAt: fromUnix(invoice.status_transitions?.paid_at),
          hostedInvoiceUrl: invoice.hosted_invoice_url,
          // Offene Rechnungen führen auf die Bezahlseite, nicht auf das PDF.
          invoicePdf: invoice.status === 'paid' ? invoice.invoice_pdf : null,
        })),
      };
    },

    /** Signaturgeprüftes Ereignis. Fremde Kunden im selben Stripe-Konto werden ignoriert. */
    async handleEvent(event) {
      if (event?.livemode !== config.livemode) return { ignored: true };
      const customerId = idOf(event.data?.object?.customer);
      if (!customerId) return { ignored: true };
      const row = (await db.query('SELECT workspace_id FROM workspace_billing WHERE stripe_customer_id = $1', [customerId])).rows[0];
      if (!row) return { ignored: true };
      await syncWorkspace(row.workspace_id);
      return { ignored: false };
    },

    /**
     * Stündlich offene Buchungen auch ohne Webhook und Rückkehr vom Checkout prüfen,
     * dazu abgelaufene Fristen, ältere Abos und die kostenlose Zeit ohne Abo.
     * `workspaceIds` beschränkt den Lauf auf bestimmte Workspaces in Tests.
     */
    async maintain({ workspaceIds = null } = {}) {
      if (!config.enabled) return { checked: 0, failed: 0 };
      const { rows } = await db.query(`
        SELECT workspace_id FROM workspace_billing
        WHERE livemode = $1 AND ($3::uuid[] IS NULL OR workspace_id = ANY($3::uuid[]))
          AND (checkout_session_id IS NOT NULL OR (stripe_subscription_id IS NOT NULL
            AND ((grace_until <= $2 AND locked_at IS NULL) OR synced_at IS NULL OR synced_at < $2::timestamptz - INTERVAL '1 day')))
        ORDER BY synced_at NULLS FIRST LIMIT 200`, [config.livemode, now(), workspaceIds]);
      let failed = 0;
      for (const { workspace_id: workspaceId } of rows) {
        try { await syncWorkspace(workspaceId); } catch (error) {
          failed += 1;
          logger.warn('Abgleich der Abrechnung fehlgeschlagen', { workspaceId, code: error.code });
        }
      }
      // Kostenlose Zeit: Erinnerungen und Lesemodus für Workspaces ohne laufendes Abo.
      // Vor dem Start nur, wenn die ersten Erinnerungen schon fällig sein können.
      let free = [];
      if (config.startsAt && now().getTime() >= config.startsAt.getTime() - 21 * DAY_MS) {
        ({ rows: free } = await db.query(`
          SELECT w.id AS workspace_id FROM workspaces w
          LEFT JOIN workspace_billing b ON b.workspace_id = w.id
          WHERE ($3::uuid[] IS NULL OR w.id = ANY($3::uuid[]))
            AND (b.workspace_id IS NULL
              OR ($1 AND NOT b.livemode)
              OR (b.livemode = $1 AND b.checkout_session_id IS NULL AND b.locked_at IS NULL AND (b.status IS NULL OR NOT (b.status = ANY($2::text[])))))
          ORDER BY w.created_at LIMIT 1000`, [config.livemode, [...RUNNING], workspaceIds]));
        for (const { workspace_id: workspaceId } of free) {
          try { await withRow(workspaceId, (client, row, mails) => applyAccess(client, row, mails)); } catch (error) {
            failed += 1;
            logger.warn('Prüfung der kostenlosen Zeit fehlgeschlagen', { workspaceId, code: error.code });
          }
        }
      }
      return { checked: rows.length + free.length, failed };
    },

    /** Höchstzahl der Nutzer aus dem laufenden Abo; ohne Abo (Beta, Self-Hosting) keine Grenze. */
    async assertMemberSlot(client, workspaceId) {
      if (!config.enabled) return;
      const row = (await client.query('SELECT plan_id, status, livemode, downgrade_from_plan_id, downgrade_effective_at FROM workspace_billing WHERE workspace_id = $1 FOR UPDATE', [workspaceId])).rows[0];
      const plan = row && row.livemode === config.livemode && RUNNING.has(row.status) ? paidPlanOf(row) : null;
      if (!plan) return;
      const count = await memberCount(client, workspaceId);
      // Ist ein kleinerer Tarif vorgemerkt, muss die Nutzung auch nach dem Wechsel hineinpassen (AGB 4.4).
      const scheduled = pendingOf(row) ? planById(row.plan_id) : null;
      if (scheduled && count >= scheduled.maxMembers) {
        throw new BillingError(409, 'MEMBER_LIMIT_SCHEDULED', `Zum ${pendingOf(row).effectiveAt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' })} ist der Wechsel zu ${scheduled.name} vorgemerkt. Nehmen Sie ihn unter Tarif & Abrechnung zurück, um weitere Nutzer einzuladen.`);
      }
      if (count < plan.maxMembers) return;
      throw new BillingError(409, 'MEMBER_LIMIT_REACHED', plan.id === 'solo'
        ? 'Im Tarif Solo arbeitet eine Person. Wechseln Sie unter Tarif & Abrechnung zu Team, um weitere Nutzer einzuladen.'
        : `Im Tarif ${plan.name} sind bis zu ${plan.maxMembers} Nutzer enthalten, offene Einladungen zählen mit.`);
    },

    /** Workspaces mit beendetem Abo, älteste zuerst. Liest nur den gespeicherten Stand. */
    async endedContracts({ limit = 500 } = {}) {
      if (!config.enabled) return [];
      const { rows } = await db.query(`
        SELECT b.*, w.name AS workspace_name, w.suspended_at,
          (SELECT u.email FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = w.id AND m.role = 'owner' ORDER BY m.created_at, u.id LIMIT 1) AS owner_email,
          (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.workspace_id = w.id) AS last_seen_at
        FROM workspace_billing b JOIN workspaces w ON w.id = b.workspace_id
        WHERE b.livemode = $1 AND b.stripe_subscription_id IS NOT NULL AND b.locked_at IS NOT NULL AND w.suspended_at IS NOT NULL AND b.checkout_session_id IS NULL
          AND (b.status IS NULL OR NOT (b.status = ANY($2::text[])))
        ORDER BY GREATEST(b.locked_at, w.suspended_at), w.id LIMIT $3`, [config.livemode, [...RUNNING], limit]);
      const ended = [];
      for (const row of rows) {
        const end = await contractEnd(db, row, row.suspended_at);
        if (end) ended.push({ workspaceId: row.workspace_id, name: row.workspace_name, ownerEmail: row.owner_email, lastSeenAt: row.last_seen_at, ...end });
      }
      return ended;
    },

    /**
     * Unmittelbar vor der endgültigen Löschung: Stand frisch bei Stripe holen und sperren.
     * Wirft, solange der Vertrag läuft oder die Frist zum Exportieren nicht vorbei ist.
     */
    async assertContractOver(client, workspaceId) {
      const refuse = message => { throw new BillingError(409, 'CONTRACT_NOT_OVER', message); };
      if (!config.enabled) refuse('Ohne eingerichtete Abrechnung lässt sich das Vertragsende nicht prüfen.');
      const row = await syncLocked(client, await lockRow(client, workspaceId), []);
      if (row.stripe_customer_id) {
        // Auch ein Abo mit unbekanntem Preis würde nach dem Löschen weiter abgebucht.
        const list = await stripe.get('/subscriptions', { customer: row.stripe_customer_id, status: 'all', limit: 100 });
        if (list.data.some(subscription => RUNNING.has(subscription.status) || subscription.status === 'incomplete')) refuse('Für diesen Workspace läuft noch ein Abo.');
      }
      const suspendedAt = (await client.query('SELECT suspended_at FROM workspaces WHERE id = $1', [workspaceId])).rows[0]?.suspended_at;
      const end = await contractEnd(client, row, suspendedAt);
      if (!end?.due) refuse('Der Vertrag ist nicht beendet oder die Frist zum Exportieren läuft noch.');
      return end;
    },

    /** Ein laufendes Abo würde nach dem Löschen weiter abgebucht. */
    async assertDeletable(client, workspaceId) {
      const row = (await client.query('SELECT status, cancel_at_period_end, livemode, stripe_subscription_id, checkout_session_id FROM workspace_billing WHERE workspace_id = $1 FOR UPDATE', [workspaceId])).rows[0];
      if (!row || (!RUNNING.has(row.status) && !row.checkout_session_id)) return;
      if (row.livemode !== config.livemode) {
        if (!row.livemode) return;
        throw new BillingError(503, 'BILLING_MODE_MISMATCH', 'Das Live-Abo kann gerade nicht geprüft werden. Bitte wenden Sie sich an den Support.');
      }
      try {
        if (!RUNNING.has(row.status)) return await closeCheckout(row);
        // Eine im Kundenportal zurückgenommene Kündigung kann lokal noch als aktiv vorgemerkt sein.
        if (row.cancel_at_period_end) {
          const current = await stripe.get(`/subscriptions/${row.stripe_subscription_id}`);
          if (current.status === 'canceled' || current.cancel_at_period_end === true) return;
        }
      } catch (error) {
        if (!(error instanceof StripeError)) throw error;
        throw new BillingError(503, 'STRIPE_UNAVAILABLE', 'Die Buchung konnte nicht geprüft werden. Bitte versuchen Sie das Löschen später erneut.');
      }
      throw new BillingError(409, 'SUBSCRIPTION_RUNNING', 'Für diesen Workspace läuft noch ein Abo. Bitte kündigen Sie es zuerst unter Tarif & Abrechnung.');
    },
  };
}
