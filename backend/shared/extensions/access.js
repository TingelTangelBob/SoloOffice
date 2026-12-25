/**
 * Darf der Workspace eine Erweiterung nutzen? Reine Regel ohne Datenbank und Netz.
 *
 * Bezahlt wird im gehosteten Angebot der Betrieb, nicht die Lizenz (AGPL).
 * Selbsthoster nutzen Zusatzfunktionen deshalb immer ohne Buchung. Im gehosteten
 * Angebot sind sie in der kostenlosen Zeit frei, danach zählt eine Buchung oder
 * eine Freischaltung des Betreibers.
 *
 * Der Kontext stammt ausschließlich vom Server (services/extensionAccess.js).
 */
export function extensionAccess(definition, context = {}, now = new Date()) {
  const allow = (reason, until = null) => ({ allowed: true, reason, until });
  if (!definition) return { allowed: false, reason: 'unknown', until: null };
  if (definition.billing !== 'addon') return allow('included');
  if (context.hosted === false) return allow('selfhosted');

  const active = source => (context.entitlements || []).find(entry => entry.extensionId === definition.id && entry.source === source
    && (!entry.endsAt || new Date(entry.endsAt) > now));
  const booked = active('stripe');
  if (booked) return allow('booked', booked.endsAt || null);
  const granted = active('grant');
  if (granted) return allow('granted', granted.endsAt || null);
  if (context.hosted === true && context.billingEnabled === false) return allow('trial');
  if (context.hosted === true && context.free === true) return allow('trial', context.freeUntil || null);
  return { allowed: false, reason: 'booking_required', until: null };
}
