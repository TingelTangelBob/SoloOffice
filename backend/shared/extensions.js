import { createExtensionCatalog } from './extensions/catalog.js';
import courses from './extensions/definitions/courses.js';
import jobTracking from './extensions/definitions/jobTracking.js';
import quotes from './extensions/definitions/quotes.js';
import reporting from './extensions/definitions/reporting.js';
import shop from './extensions/definitions/shop.js';
import taxes from './extensions/definitions/taxes.js';

export { createExtensionCatalog } from './extensions/catalog.js';
export { extensionAccess } from './extensions/access.js';

/** Alle Erweiterungen. Anleitung für neue: docs/erweiterungen.md */
export const EXTENSION_CATALOG = createExtensionCatalog([jobTracking, quotes, reporting, taxes, courses, shop]);

export function getExtensionDefinition(id, catalog = EXTENSION_CATALOG) {
  return catalog.find(definition => definition.id === id) || null;
}

/**
 * Ansicht für die Oberfläche. `readOnly`: eingeschaltet, aber nicht mehr gebucht.
 * Vorhandene Daten bleiben dann sichtbar, neue kommen nicht hinzu.
 */
export function workspaceExtension(definition, state = {}, access = { allowed: definition.billing !== 'addon', reason: definition.billing === 'addon' ? 'booking_required' : 'included', until: null }, offer = {}) {
  const enabled = state.enabled === true;
  return {
    id: definition.id,
    name: definition.name,
    label: definition.name,
    description: definition.description,
    audience: definition.audience,
    features: definition.features,
    billing: definition.billing,
    requires: definition.requires,
    requiresConsent: definition.requiresConsent,
    legacyCompanyField: definition.legacyCompanyField,
    enabled,
    available: access.allowed,
    readOnly: enabled && !access.allowed,
    access: { reason: access.reason, until: access.until },
    // Selbsthoster zahlen nichts, dort gibt es auch keinen Preis zu zeigen.
    price: definition.billing === 'addon' && access.reason !== 'selfhosted'
      ? { cents: definition.priceCents, currency: 'EUR', interval: 'month', discountPercent: offer.discountPercent || 0 }
      : null,
    bookable: offer.bookable === true,
    acceptedAt: state.accepted_at ?? state.acceptedAt ?? null,
    updatedAt: state.updated_at ?? state.updatedAt ?? null,
  };
}
