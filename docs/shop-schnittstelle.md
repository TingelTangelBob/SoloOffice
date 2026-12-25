# Shop-Schnittstelle

Mit der Zusatzfunktion `shop` werden Bestellungen aus einem Onlineshop zu Rechnungen und Erstattungen zu
Gutschriften. Die Schnittstelle ist offen: Jeder Shop, der eine HTTP-Anfrage senden kann, lässt sich anbinden.

**Stand der Erprobung:** WooCommerce und Shopify sind nach deren Dokumentation umgesetzt und mit
nachgebauten Meldungen getestet, noch nicht mit einem echten Shop.

## Welche Shops?

| Shopsystem | Weg | Was zu tun ist |
| --- | --- | --- |
| WooCommerce | direkt | Webhook „Bestellung aktualisiert“ anlegen, Adresse und Geheimnis eintragen |
| Shopify | direkt | Webhook „Order update“ (JSON) unter Einstellungen → Benachrichtigungen anlegen, Signaturschlüssel in SoloOffice eintragen |
| Medusa | Schnittstelle | [Subscriber](#beispiel-medusa) im Shop |
| Shopware 6, PrestaShop, Magento Open Source, BigCommerce, Ecwid, Etsy | Schnittstelle | eigenes Modul oder ein Werkzeug wie n8n, das die Bestellung liest und an SoloOffice sendet |
| Eigener Shop | Schnittstelle | ein Aufruf je Änderung der Bestellung |

SoloOffice steht in keiner Verbindung zu den genannten Anbietern. Alle Namen sind Marken der jeweiligen Inhaber.

## Zugang

Unter **Shop → Verbindungen** eine Verbindung anlegen. Der Schlüssel erscheint einmal und gehört auf den Server
des Shops, nie in den Browser. Er steht in jeder Anfrage im Kopf:

```
Authorization: Bearer soshop_…
Content-Type: application/json
```

Ein Schlüssel gilt für eine Verbindung in einem Arbeitsbereich. Er kann nur Bestellungen dieser Verbindung
lesen und schreiben. Grenze: 300 Anfragen je Minute und Verbindung (`SHOP_API_LIMIT`), 1 MB je Anfrage.

## Aufrufe

| Aufruf | Zweck |
| --- | --- |
| `GET /api/shop/v1/connection` | Verbindung prüfen |
| `PUT /api/shop/v1/orders/{externalId}` | Bestellung melden oder aktualisieren (`POST /orders` geht auch) |
| `GET /api/shop/v1/orders/{externalId}` | Stand, Rechnungsnummer, Gutschriften |
| `GET /api/shop/v1/orders?page=1` | Bestellungen, 50 je Seite |
| `POST /api/shop/v1/orders/{externalId}/refunds` | Erstattung melden |
| `GET /api/shop/v1/orders/{externalId}/invoice.pdf` | Rechnung als PDF |
| `GET /api/shop/v1/orders/{externalId}/refunds/{refundId}/credit-note.pdf` | Gutschrift als PDF |

Die Bestellung immer vollständig senden: beim Eingang, bei Zahlung, Versand und Stornierung. Dieselbe Meldung
darf beliebig oft kommen, es entsteht trotzdem nur eine Rechnung.

```json
{
  "orderNumber": "1042",
  "orderedOn": "2027-02-03",
  "paidOn": "2027-02-03",
  "shippedOn": null,
  "updatedAt": "2027-02-03T09:15:00Z",
  "cancelled": false,
  "currency": "EUR",
  "customer": {
    "externalId": "cus_81", "name": "Erika Berger", "company": "", "email": "erika@example.com",
    "address": "Weg 1", "addressSupplement": "", "postalCode": "50667", "city": "Köln", "country": "DE"
  },
  "lines": [
    { "description": "Tischleuchte", "quantity": 1, "totalCents": 8900, "taxRate": 19, "discountCents": 500 },
    { "description": "Versand", "quantity": 1, "totalCents": 490, "taxRate": 19 }
  ],
  "totalCents": 9390
}
```

- Alle Beträge sind **Endpreise in Cent**, inklusive Umsatzsteuer und nach Abzug aller Rabatte.
  `totalCents` einer Zeile gilt für die ganze Menge. `discountCents` ist nur ein Hinweis im Text.
- Die Summe der Zeilen muss `totalCents` der Bestellung ergeben.
- `customer.externalId` weglassen, wenn jemand als Gast bestellt. SoloOffice führt Kunden nie über die
  E-Mail-Adresse zusammen.
- `updatedAt` verhindert, dass eine verspätete ältere Meldung den Inhalt zurückdreht.

Erstattung:

```json
{ "externalId": "ref_7", "totalCents": 1000, "refundedOn": "2027-02-10", "reason": "Kratzer" }
```

`lines` ist nur nötig, wenn die Rechnung mehrere Steuersätze hat und nicht alles erstattet wird.

## Antworten

`200` liefert den Stand der Bestellung: `state` (`open`, `invoiced`, `dismissed`, `cancelled`), `invoice`,
`refunds` und `problem`. Ein `problem` ist kein Fehler des Aufrufs. Es heißt, dass in SoloOffice jemand
entscheiden muss, etwa bei einem Kunden im Ausland.

| Status | Bedeutung | Erneut senden? |
| --- | --- | --- |
| 401 | Schlüssel oder Signatur falsch | nein, Schlüssel prüfen |
| 403 | Zusatzfunktion nicht aktiv oder Arbeitsbereich gesperrt | später |
| 404 | Bestellung unbekannt | erst die Bestellung melden |
| 409 | Bestellung nach der Rechnung geändert | nein, Erstattung melden |
| 422 | Format falsch, `error.message` nennt das Feld | nein, Inhalt korrigieren |
| 429 | zu viele Anfragen | ja, nach `Retry-After` |
| 5xx | Fehler in SoloOffice | ja |

## Beispiel: Medusa

`src/subscribers/solooffice.ts`, für Medusa v2. `SOLOOFFICE_URL` und `SOLOOFFICE_KEY` stehen in der `.env`.
Das Beispiel ist ein Ausgangspunkt und muss zu Steuereinstellung und Ereignissen des Shops passen. Es geht von
Bestellungen aus, die beim Kauf bezahlt werden.

```ts
import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework';
import { ContainerRegistrationKeys } from '@medusajs/framework/utils';

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

export default async function sendToSoloOffice({ event, container }: SubscriberArgs<{ id?: string; order_id?: string }>) {
  const id = event.data.order_id ?? event.data.id;
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data: [order] } = await query.graph({
    entity: 'order',
    fields: ['*', 'total', 'items.*', 'items.total', 'items.discount_total', 'items.tax_lines.*', 'shipping_methods.*',
      'shipping_methods.total', 'shipping_methods.tax_lines.*', 'billing_address.*', 'fulfillments.*'],
    filters: { id },
  });
  const rate = (lines: Array<{ rate: number }> = []) => lines.reduce((sum, line) => sum + Number(line.rate), 0);
  const address = order.billing_address;
  const shipped = order.fulfillments?.map(item => item.shipped_at).filter(Boolean).sort().at(-1);
  const day = (value: unknown) => value ? new Date(value as string).toISOString().slice(0, 10) : null;

  const response = await fetch(`${process.env.SOLOOFFICE_URL}/api/shop/v1/orders/${order.id}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${process.env.SOLOOFFICE_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      orderNumber: String(order.display_id), currency: order.currency_code.toUpperCase(), updatedAt: new Date(order.updated_at).toISOString(),
      orderedOn: day(order.created_at), paidOn: day(order.created_at), shippedOn: day(shipped), cancelled: order.status === 'canceled',
      customer: {
        externalId: order.customer_id, name: `${address?.first_name ?? ''} ${address?.last_name ?? ''}`.trim() || order.email, company: address?.company, email: order.email,
        address: address?.address_1, addressSupplement: address?.address_2, postalCode: address?.postal_code, city: address?.city, country: address?.country_code?.toUpperCase(),
      },
      lines: [
        ...order.items.map(item => ({ description: item.title, quantity: Number(item.quantity), totalCents: cents(item.total), discountCents: cents(item.discount_total), taxRate: rate(item.tax_lines) })),
        ...order.shipping_methods.filter(item => cents(item.total)).map(item => ({ description: `Versand: ${item.name}`, quantity: 1, totalCents: cents(item.total), taxRate: rate(item.tax_lines) })),
      ],
      totalCents: cents(order.total),
    }),
  });
  if (!response.ok) throw new Error(`SoloOffice antwortet mit ${response.status}: ${await response.text()}`);
}

export const config: SubscriberConfig = { event: ['order.placed', 'order.fulfillment_created', 'order.canceled'] };
```

## Regeln in SoloOffice

Regeln und Berechnungen liegen in `backend/shared/shop/` und gelten für Server und Demo.

- **Genau eine Rechnung je Bestellung.** `shop_orders.invoice_id` wird in derselben Transaktion wie die Rechnung
  gesetzt. Kommt eine zweite Meldung dazwischen, wird ihre Rechnung samt Nummer zurückgerollt.
- **Betrag auf den Cent.** Nettopreise werden aus den Endpreisen verteilt, `agreed_total` hält den Endbetrag fest.
- **Zahlungen.** `import`: Die Rechnung gilt als bezahlt, gebucht wird über Kontoauszug oder Zahlungsimport.
  `shop`: Die Zahlung wird am Zahltag in der EÜR gebucht. Gebühren und Rückzahlungen bucht SoloOffice dabei nicht.
- **Rückfrage statt Raten** bei Fremdwährung, Auslandskunden, fremden Steuersätzen, fehlender Umsatzsteuer,
  fehlender Anschrift über 250 € und Änderungen nach der Rechnung.
- **E-Mails** gehen höchstens einmal von selbst raus. Bleibt offen, ob eine Mail ankam, entscheidet der Nutzer.
- **Datenschutz.** Die Kundendaten in `shop_orders.data` werden 90 Tage nach Abschluss entfernt. Schlüssel liegen
  als SHA-256 oder mit `ENCRYPTION_KEY` verschlüsselt vor und stehen nicht im Backup. Nach einer
  Wiederherstellung sind Verbindungen gesperrt, bis ein neuer Schlüssel vergeben ist.
- **Ohne Buchung** werden neue Bestellungen mit 403 abgelehnt. Erstattungen zu vorhandenen Rechnungen gehen weiter.

## Quellen

- WooCommerce: [Webhooks](https://woocommerce.com/document/webhooks/), [REST-API Webhooks](https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/), [Bestellungen](https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/), [Markenrichtlinie](https://woocommerce.com/trademark-guidelines/)
- Shopify: [Webhooks im Adminbereich](https://help.shopify.com/en/manual/fulfillment/setup/notifications/webhooks), [Zustellung und Signatur](https://shopify.dev/docs/apps/build/webhooks/subscribe/https), [Order](https://shopify.dev/docs/api/admin-rest/latest/resources/order), [Refund](https://shopify.dev/docs/api/admin-rest/latest/resources/refund), [Marken](https://www.shopify.com/legal/trademarks)
- [Medusa-Ereignisse](https://docs.medusajs.com/resources/references/events), [Shopware-Webhooks](https://developer.shopware.com/docs/guides/plugins/apps/lifecycle/webhook.html), [PrestaShop-Webservice](https://devdocs.prestashop-project.org/9/webservice/), [BigCommerce-Webhooks](https://docs.bigcommerce.com/docs/integrations/webhooks), [Etsy-API](https://developers.etsy.com/documentation/)

## Vor dem Verkauf offen

- Je eine echte Bestellung aus WooCommerce und Shopify durchspielen, samt Rabatt, Erstattung und Stornierung.
- Kauf der Zusatzfunktion in der Stripe-Sandbox durchspielen.
