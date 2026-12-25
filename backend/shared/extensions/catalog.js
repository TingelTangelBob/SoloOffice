/**
 * Prüft Definitionen und baut daraus den Katalog. Ein Fehler fällt damit beim
 * Start und in den Tests auf, nicht erst beim Kunden.
 *
 * Felder einer Definition:
 * - id, name, description   Pflicht. Die ID steht in der Datenbank und bei Stripe
 *                           und darf sich nie ändern.
 * - billing                 'included' (im Tarif enthalten) oder 'addon' (Zusatzfunktion
 *                           mit eigenem Preis im gehosteten Angebot).
 * - priceCents              Nur 'addon': Nettopreis je Workspace und Monat.
 * - audience, features      Für die Karte in den Einstellungen.
 * - requires                IDs, die dafür eingeschaltet sein müssen.
 * - requiresConsent         Erstes Einschalten nur mit bestätigtem Hinweis.
 * - legacyCompanyField      Bisherige Module mit Schalter in `company`.
 */
const ID_PATTERN = /^[a-z][A-Za-z0-9]{1,39}$/;

export function createExtensionCatalog(definitions) {
  const byId = new Map();
  for (const input of definitions) {
    const definition = { billing: 'included', priceCents: null, audience: null, features: [], requires: [], requiresConsent: false, ...input };
    const fail = message => { throw new Error(`Erweiterung ${definition.id || '?'}: ${message}`); };
    if (!ID_PATTERN.test(definition.id || '')) fail('ungültige ID');
    if (byId.has(definition.id)) fail('ID doppelt vergeben');
    if (!definition.name || !definition.description) fail('Name oder Beschreibung fehlt');
    if (!['included', 'addon'].includes(definition.billing)) fail('unbekannte Abrechnungsart');
    if (definition.billing === 'addon' && !(Number.isInteger(definition.priceCents) && definition.priceCents > 0)) fail('Zusatzfunktion ohne Preis');
    if (definition.billing === 'included' && definition.priceCents !== null) fail('Preis nur für Zusatzfunktionen');
    byId.set(definition.id, Object.freeze({ ...definition, features: Object.freeze([...definition.features]), requires: Object.freeze([...definition.requires]) }));
  }
  const visit = (id, path) => {
    if (path.includes(id)) throw new Error(`Erweiterung ${id}: Abhängigkeit im Kreis`);
    for (const required of byId.get(id).requires) {
      if (!byId.has(required)) throw new Error(`Erweiterung ${id}: unbekannte Abhängigkeit ${required}`);
      visit(required, [...path, id]);
    }
  };
  for (const id of byId.keys()) visit(id, []);
  return Object.freeze([...byId.values()]);
}
