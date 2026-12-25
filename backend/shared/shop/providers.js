/**
 * Übersicht der Shopsysteme. `kind` ist die Anschlussart in SoloOffice, `level`
 * sagt ehrlich, wie viel Arbeit nötig ist:
 * - direct: Adresse und Schlüssel im Shop eintragen, fertig
 * - bridge: eine kleine Brücke ruft die offene Schnittstelle auf (Entwickler oder n8n)
 * Namen stehen nur als Text da, ohne Logos. Quellen: docs/shop-schnittstelle.md
 */
export const SHOP_SYSTEMS = Object.freeze([
  { id: 'woocommerce', name: 'WooCommerce', kind: 'woocommerce', level: 'direct', openSource: true, note: 'Webhook in WooCommerce anlegen, ohne zusätzliches Plugin.' },
  { id: 'shopify', name: 'Shopify', kind: 'shopify', level: 'direct', openSource: false, note: 'Webhooks in den Einstellungen anlegen, ohne App.' },
  { id: 'medusa', name: 'Medusa', kind: 'api', level: 'bridge', openSource: true, note: 'Ein Subscriber im Shop meldet Bestellungen. Fertiges Beispiel in der Anleitung.' },
  { id: 'shopware', name: 'Shopware 6', kind: 'api', level: 'bridge', openSource: true, note: 'Über den Flow Builder, eine kleine App oder n8n.' },
  { id: 'prestashop', name: 'PrestaShop', kind: 'api', level: 'bridge', openSource: true, note: 'Über ein kleines Modul oder n8n mit der Webservice-API.' },
  { id: 'magento', name: 'Magento Open Source', kind: 'api', level: 'bridge', openSource: true, note: 'Über ein kleines Modul oder n8n mit der REST-API.' },
  { id: 'bigcommerce', name: 'BigCommerce', kind: 'api', level: 'bridge', openSource: false, note: 'Der Shop meldet nur Nummern, die Brücke lädt die Bestellung nach.' },
  { id: 'ecwid', name: 'Ecwid', kind: 'api', level: 'bridge', openSource: false, note: 'Über Webhooks und n8n.' },
  { id: 'etsy', name: 'Etsy', kind: 'api', level: 'bridge', openSource: false, note: 'Über einen eigenen API-Zugang bei Etsy und n8n.' },
  { id: 'custom', name: 'Eigener Shop', kind: 'api', level: 'bridge', openSource: false, note: 'Ein Aufruf je Bestellung genügt, in jeder Programmiersprache.' },
]);

export const SHOP_TRADEMARK_NOTE = 'SoloOffice ist unabhängig und steht in keiner Verbindung zu den genannten Anbietern. Alle Namen sind Marken der jeweiligen Inhaber. WooCommerce ist eine Marke der Automattic Inc., Shopify eine Marke der Shopify Inc.';

export const shopSystem = id => SHOP_SYSTEMS.find(system => system.id === id) || null;
