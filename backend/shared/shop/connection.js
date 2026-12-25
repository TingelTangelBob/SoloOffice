export const SHOP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-9a-f][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Anschlussarten. `providers.js` ordnet jedes Shopsystem einer davon zu. */
export const SHOP_CONNECTION_KINDS = Object.freeze(['woocommerce', 'shopify', 'api']);
export const SHOP_TRIGGERS = Object.freeze({
  shipped: 'Beim Versand', paid: 'Bei Bezahlung', manual: 'Nur auf Klick',
});
export const SHOP_PAYMENT_SOURCES = Object.freeze({
  import: 'Aus Kontoauszug oder Zahlungsimport', shop: 'Direkt aus dem Shop',
});

export function validateShopConnection(input, { create = false } = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  if (!name || name.length > 80) return { error: 'Bitte einen Namen mit höchstens 80 Zeichen eingeben.' };
  if (create && !SHOP_CONNECTION_KINDS.includes(source.kind)) return { error: 'Bitte ein Shopsystem auswählen.' };
  const system = typeof source.system === 'string' && /^[a-z0-9]{1,30}$/.test(source.system) ? source.system : null;
  const trigger = source.trigger ?? 'shipped';
  if (!Object.hasOwn(SHOP_TRIGGERS, trigger)) return { error: 'Der Zeitpunkt für die Rechnung ist unbekannt.' };
  const paymentSource = source.paymentSource ?? 'import';
  if (!Object.hasOwn(SHOP_PAYMENT_SOURCES, paymentSource)) return { error: 'Die Herkunft der Zahlungen ist unbekannt.' };
  const numberSeriesId = source.numberSeriesId || null;
  if (numberSeriesId && !SHOP_ID.test(String(numberSeriesId))) return { error: 'Der Nummernkreis ist ungültig.' };
  return { data: { name, trigger, paymentSource, numberSeriesId, sendMail: source.sendMail === true, ...(create ? { kind: source.kind, system: system || source.kind } : {}) } };
}
