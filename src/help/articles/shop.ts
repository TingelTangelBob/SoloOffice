import type { HelpArticle } from '../types.js';

export const shopArticles: HelpArticle[] = [
  {
    id: 'shop-verbinden',
    category: 'rechnungen',
    title: 'Shop: Onlineshop verbinden',
    summary: 'WooCommerce und Shopify direkt anbinden, andere Shops über die offene Schnittstelle.',
    keywords: ['shop', 'onlineshop', 'woocommerce', 'shopify', 'medusa', 'shopware', 'webhook', 'schnittstelle', 'api', 'schlüssel', 'verbinden', 'etsy', 'n8n'],
    requires: 'shop',
    blocks: [
      {
        type: 'steps',
        items: [
          'Öffnen Sie **Shop** und dort **Verbindungen**. Klicken Sie bei Ihrem Shopsystem auf **Verbinden**.',
          'Wählen Sie, wann die Rechnung entsteht. Beim Versand ist meist richtig, dann stimmt auch das Leistungsdatum.',
          'Tragen Sie die angezeigte Adresse und den Schlüssel im Shop ein. Der Schlüssel erscheint nur einmal.',
          'Prüfen Sie die ersten Rechnungen. Schalten Sie danach den Versand per E-Mail ein.',
        ],
      },
      { type: 'heading', text: 'Zahlungen nicht doppelt zählen' },
      { type: 'paragraph', text: 'Importieren Sie Kontoauszug oder Stripe, lassen Sie die Einstellung auf **Aus Kontoauszug oder Zahlungsimport**. Die Rechnung gilt dann als bezahlt, die Einnahme bucht der Import. Ohne Import wählen Sie **Direkt aus dem Shop**.' },
      { type: 'note', tone: 'info', text: 'Für den Shop können Sie unter **Einstellungen**, **Rechnungen & Zahlung** einen eigenen Nummernkreis anlegen.' },
      { type: 'link', label: 'Zu den Verbindungen', page: 'shop/connections' },
    ],
    related: ['shop-bestellungen'],
  },
  {
    id: 'shop-bestellungen',
    category: 'rechnungen',
    title: 'Shop: Bestellungen und Erstattungen',
    summary: 'Was von selbst passiert und wann SoloOffice nachfragt.',
    keywords: ['bestellung', 'bestellungen', 'erstattung', 'retoure', 'widerruf', 'storno', 'gutschrift', 'shop', 'auslandskunde'],
    requires: 'shop',
    blocks: [
      { type: 'paragraph', text: 'Jede Bestellung wird genau einmal berechnet, auch wenn der Shop sie mehrfach meldet. Der Rechnungsbetrag stimmt auf den Cent mit dem Shop überein.' },
      {
        type: 'list',
        items: [
          'Erstattet der Shop Geld, entsteht eine Gutschrift. Eine Bestellung, die vor der Rechnung storniert wird, bekommt keine.',
          'Unter **Zu erledigen** steht, was SoloOffice nicht allein entscheidet, etwa Kunden im Ausland, fehlende Umsatzsteuer oder eine Stornierung nach der Rechnung.',
          'Wird eine Bestellung nach der Rechnung geändert, bleibt die Rechnung stehen und Sie bekommen einen Hinweis.',
          'Scheitert eine E-Mail, sendet SoloOffice sie nicht von selbst noch einmal.',
          'Kundendaten in erledigten Bestellungen werden nach 90 Tagen entfernt. Die Rechnung bleibt vollständig.',
        ],
      },
      { type: 'note', tone: 'warning', text: 'Verkaufen Sie an Privatkunden in anderen EU-Ländern, gilt ab 10.000 € im Jahr deren Steuersatz. SoloOffice erstellt aus dem Shop nur Rechnungen mit deutscher Umsatzsteuer.' },
      { type: 'link', label: 'Zu den Bestellungen', page: 'shop' },
    ],
    related: ['shop-verbinden'],
  },
];
