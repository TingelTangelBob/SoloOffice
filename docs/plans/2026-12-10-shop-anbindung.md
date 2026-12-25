# Erweiterung „Shop-Anbindung“

**Stand:** 10.12.2026 · **Status:** Entwurf zur Freigabe, nichts davon ist gebaut · **Paket:** SO-90
**Geprüfter Quellstand:** `4a655c1`

## 1. Worum es geht

Ein Onlineshop meldet eine Bestellung an SoloOffice. SoloOffice schreibt die Rechnung, vergibt die Nummer, verschickt sie und storniert sie bei Bedarf. Der Shop merkt sich nur Nummer und Status.

Die Schnittstelle ist offen: Jedes Shopsystem, das dieses Format schickt, kann sich anschließen. Für WooCommerce oder Shopify kommt später je ein Übersetzer davor. SoloOffice selbst kennt keine Besonderheiten einzelner Shops.

**Nicht Teil der Erweiterung:** Produkte, Lagerbestand, Fertigung, Versandetiketten, Zahlungsabwicklung. Das bleibt im Shop.

### Grenzen der ersten Fassung

- Nur Kleinunternehmer nach § 19 UStG. Grund: `calculateDocumentMoney` rechnet von Nettopreisen aus, Shops haben feste Endpreise. Mit Umsatzsteuer können dabei Centabweichungen entstehen. Ohne Umsatzsteuer sind beide gleich.
- Nur Verbraucher in Deutschland, nur Euro. Firmenkunden brauchen E-Rechnung und weitere Angaben.
- Nur vollständig bezahlte Bestellungen.

Was darüber hinausgeht, lehnt die Schnittstelle mit einem klaren Fehler ab, statt eine falsche Rechnung zu schreiben.

## 2. Ablauf

1. Der Nutzer schaltet die Erweiterung ein und legt eine Verbindung an, zum Beispiel „Mein Shop“. SoloOffice zeigt den Schlüssel genau einmal.
2. Der Nutzer trägt Adresse und Schlüssel im Shop ein. Der Shop prüft die Verbindung.
3. Ein Ereignis im Shop löst die Meldung aus. Entschieden: beim Versand.
4. SoloOffice legt Kunde, Rechnung und Verknüpfung in **einer** Datenbanktransaktion an und antwortet mit der Nummer.
5. PDF und Mail laufen danach in einer Warteschlange. Ein Mailfehler macht die Rechnung nicht ungültig.
6. Der Shop gleicht einmal täglich ab, ob zu jeder fälligen Bestellung eine Rechnung existiert, und meldet Lücken.

Ist SoloOffice nicht erreichbar, behält der Shop die Meldung und versucht es erneut. Die Bestellung im Shop läuft davon unabhängig weiter.

## 3. Schnittstelle `shop/v1`

Basis: `/api/shop/v1` · `Authorization: Bearer <Schlüssel>` · JSON · Beträge als ganze Cent.

| Methode und Pfad | Zweck |
|---|---|
| `GET /connection` | Verbindung prüfen: Name, bereit oder was noch fehlt |
| `POST /invoices` | Rechnung anlegen |
| `GET /invoices/{externalId}` | Nummer, Mailstatus, Gutschriften |
| `GET /invoices/{externalId}/pdf` | Unverändertes PDF abrufen |
| `GET /invoices?from=&to=&cursor=` | Liste für den täglichen Abgleich |
| `POST /invoices/{externalId}/credit-notes` | Storno oder Teilerstattung |

### Rechnung anlegen

```json
{
  "externalId": "order_1042-1",
  "orderNumber": "1042",
  "orderedAt": "2026-12-10",
  "serviceDate": "2026-12-14",
  "currency": "EUR",
  "customer": {
    "externalId": "cus_77",
    "type": "consumer",
    "name": "Kim Beispiel",
    "email": "kim@example.test",
    "address": { "line1": "Testweg 1", "line2": null, "postalCode": "12345", "city": "Musterstadt", "country": "DE" }
  },
  "lines": [
    { "externalId": "item_1", "type": "product", "description": "Schild, Text: Anna", "quantity": 2, "unitPriceCents": 2450, "discountCents": 490, "totalCents": 4410 },
    { "externalId": "ship_1", "type": "shipping", "description": "Versand", "quantity": 1, "unitPriceCents": 649, "discountCents": 0, "totalCents": 649 }
  ],
  "totalCents": 5059,
  "payment": { "status": "paid", "paidAt": "2026-12-10", "provider": "stripe", "reference": "pi_123" },
  "delivery": { "email": true }
}
```

Antwort `201`:

```json
{
  "externalId": "order_1042-1",
  "invoiceNumber": "SHOP-2026-014",
  "issueDate": "2026-12-14",
  "totalCents": 5059,
  "status": "issued",
  "email": { "status": "pending", "sentAt": null },
  "creditNotes": []
}
```

Regeln:

- **`externalId` gehört zur Rechnung, nicht zur Bestellung.** So sind bei Teillieferungen mehrere Rechnungen je Bestellung möglich.
- **SoloOffice vergibt Nummer und Rechnungsdatum.** Der Shop kann beides nicht vorgeben.
- **Die Summe muss stimmen.** Je Zeile gilt `quantity × unitPriceCents − discountCents = totalCents`, und die Zeilen ergeben `totalCents`. Sonst `422`, es wird nichts gerundet.
- **Gutscheine** verteilt der Shop als Rabatt auf die Zeilen. Gekaufte Wertgutscheine sind ausgeschlossen.
- **Personalisierung** gehört nur in die Beschreibung, soweit sie auf die Rechnung soll.
- Unbekannte Felder werden abgelehnt. Neue freiwillige Antwortfelder sind innerhalb von `v1` erlaubt, alles andere braucht `v2`.

### Nie doppelt

SoloOffice speichert je Verbindung und `externalId` einen Hash des Inhalts.

- Gleiche `externalId`, gleicher Inhalt: `200` mit der vorhandenen Rechnung. Keine neue Nummer, keine zweite Mail.
- Gleiche `externalId`, anderer Inhalt: `409`. Eine ausgestellte Rechnung wird nicht geändert.
- Zwei gleichzeitige Anfragen: Ein eindeutiger Datenbankschlüssel lässt nur eine durch.

### Storno und Erstattung

```json
{
  "externalId": "refund_88",
  "reason": "Widerruf",
  "lines": [ { "invoiceLineExternalId": "item_1", "quantity": 1, "totalCents": 2205 } ],
  "totalCents": 2205,
  "refund": { "status": "refunded", "refundedAt": "2026-12-20", "reference": "re_456" },
  "delivery": { "email": true }
}
```

- Es entsteht immer ein eigener Beleg mit eigener Nummer und Bezug zur Rechnung. Gelöscht wird nie.
- Ein vollständiges Storno listet alle Zeilen. Bei reinem Preisnachlass ist `quantity` `null`.
- Alle Gutschriften zusammen dürfen weder den Betrag noch die Menge der Rechnung überschreiten, auch nicht je Zeile. Diese Prüfung fehlt heute in `routes/creditNotes.js`.
- Wird vor der Rechnung storniert, meldet der Shop die Bestellung gar nicht erst.
- SoloOffice zahlt kein Geld zurück. Das macht der Shop, SoloOffice dokumentiert es.

### Fehler

| Code | Bedeutung | Shop soll |
|---|---|---|
| `400` | Anfrage nicht lesbar | Nicht wiederholen, anzeigen |
| `401` | Schlüssel fehlt, falsch oder gesperrt | Anhalten, anzeigen |
| `403` | Erweiterung aus, nicht gebucht oder Workspace gesperrt | Anhalten, anzeigen |
| `404` | Rechnung gibt es in dieser Verbindung nicht | Anzeigen |
| `409` | Gleiche ID, anderer Inhalt | Nicht wiederholen, anzeigen |
| `422` | Fachlich nicht möglich, mit Code und Feld, z. B. `company_incomplete`, `total_mismatch`, `vat_not_supported` | Ursache beheben, dann erneut |
| `429`, `5xx`, keine Antwort | Vorübergehend | Mit wachsendem Abstand wiederholen |

## 4. Schutz

- Jeder Schlüssel gehört zu genau einer Verbindung in genau einem Workspace. SoloOffice speichert nur den SHA-256-Hash.
- Er darf ausschließlich Rechnungen und Gutschriften **seiner** Verbindung anlegen und lesen. Kein Zugriff auf andere Rechnungen, Kunden, Belege, EÜR oder Einstellungen.
- Der Workspace ergibt sich aus dem Schlüssel, nie aus der Anfrage. Danach gilt dieselbe Row-Level Security wie überall.
- Anlegen, Erneuern und Sperren dürfen nur Nutzer mit dem Recht für Workspace-Einstellungen. Beim Erneuern gelten alter und neuer Schlüssel kurz parallel.
- Ratenlimit je Verbindung, Größenlimit je Anfrage, nur HTTPS. Keine Aufrufe aus dem Browser des Käufers, deshalb kein CORS.
- Protokoll mit Zeit, Verbindung, `externalId`, Ergebnis. Keine Adressen oder Schlüssel in Logs.
- Schlüssel werden nicht mit gesichert. Nach einer Wiederherstellung sind Verbindungen gesperrt und brauchen neue Schlüssel, damit ein alter Stand nicht unbemerkt weiterschreibt.

## 5. Was in SoloOffice heute da ist und was fehlt

| Thema | Vorhanden | Fehlt |
|---|---|---|
| Nummernkreis | `generateInvoiceNumber` mit Sperre; ein Muster je Dokumentart und Workspace | Mehrere benannte Nummernkreise, siehe unten |
| Anlage | `createInvoice` mit `transactionHook` für die Verknüpfung | Kundenanlage in derselben Transaktion |
| Eingefrorene Daten | `document_snapshot` mit Firma und Kunde | Gespeichertes PDF mit Prüfsumme |
| Gutschrift | Eigener Beleg mit Bezug zur Rechnung | Obergrenze je Rechnung und Zeile |
| PDF | jsPDF im Frontend (`src/utils/pdfGenerator.ts`) | Erzeugung auf dem Server mit demselben Aussehen |
| Mail | Versand im Backend, PDF kommt aber vom Browser | Warteschlange mit Wiederholung, Kontingent für Shopmails |
| Erweiterungen | Katalog, Schalter je Workspace, `requireExtension` | Eintrag `shopConnection`, Freischaltung als Zusatzfunktion |
| Zugang | Nur Sitzung; Dashboard-Listener ist ein anderer Zweck | Schlüssel je Verbindung, eigener Router vor `csrfProtection` und `requireAuth` |

**PDF auf dem Server (SO-93, umgesetzt):** Rechnung und Gutschrift entstehen in `src/utils/pdf/invoiceDocument.ts`, das Browser und Server gemeinsam nutzen. Weil das Backend-Image nur `backend/` sieht, bündelt `scripts/build-server-pdf.mjs` den Code nach `backend/utils/pdf/invoicePdfRenderer.generated.js`; ein Frontend-Test prüft per Quellen-Prüfsumme, dass die Datei aktuell ist, und vergleicht für alle Vorlagen, Gutschrift und lange Rechnungen das PDF beider Wege. jsPDF ist im Backend auf dieselbe Version festgelegt. Auf dem Server liest `pdfImage.js` PNG und JPEG; andere Logoformate (GIF, SVG, WebP) brechen mit `logo_unsupported` ab.

Offen aus diesem Schritt:

- Das ausgestellte PDF speichern (`invoice_files` mit SHA-256) samt Backup und Wiederherstellung.
- Logos beim Hochladen zusätzlich als PNG ablegen, damit auch GIF, SVG und WebP auf dem Server funktionieren.
- Für bezahlte Shop-Rechnungen die Zahlungsaufforderung durch „Bereits bezahlt am …“ ersetzen (Schritt D).
- ZUGFeRD auf dem Server erst mit Firmenkunden.

### Neue Daten

- `shop_connections`: Name, Schlüssel-Hash, Status, Einstellungen, zuletzt benutzt
- `shop_documents`: Verbindung, `externalId`, Inhalts-Hash, Verweis auf Rechnung oder Gutschrift, Bestellnummer; eindeutig je Verbindung und `externalId`
- `shop_document_lines`: externe Zeilen-ID zu Rechnungszeile
- `document_jobs`: Warteschlange für PDF und Mail
- `invoice_files`: ausgestelltes PDF mit SHA-256

Alle mit Workspace-RLS, Backup, Wiederherstellung, Löschung des Workspace und Demo-Modus.

**Nummernkreise:** Ein Workspace kann mehrere benannte Nummernkreise führen, zum Beispiel für Shop, App und Dienstleistungen. Das ist eine allgemeine Funktion von SoloOffice und nicht an die Shop-Anbindung gebunden.

- Jeder Kreis hat Name, Muster für Rechnungen, Muster für Gutschriften, Startnummer je Jahr und eigenen Zähler. Neue Tabelle `number_series`.
- Jede Rechnung und Gutschrift speichert ihren Kreis, und gezählt wird nur darin. Heute zählt `generateInvoiceNumber` über `legacyCounter` auch Nummern mit anderem Muster mit; `SHOP-2026-050` würde den Standardkreis auf 051 ziehen. Auch gelöschte Entwürfe in `invoice_history` brauchen die Zuordnung.
- Das bisherige Muster wird zum Standardkreis. Vorhandene Nummern ändern sich nicht.
- Jede Verbindung ist fest einem Kreis zugeordnet. Bei Rechnungen von Hand ist der Kreis wählbar, vorbelegt ist der Standardkreis.
- Muster müssen sich eindeutig unterscheiden, etwa durch das Kürzel am Anfang. Jede Nummer bleibt im ganzen Workspace einmalig (`invoices_workspace_number_idx`).
- Gilt für Bereiche **desselben** Unternehmens. Ein rechtlich eigenes Unternehmen braucht einen eigenen Workspace.

**Kunden:** Zuordnung nur über Verbindung und `customer.externalId`. Gäste ohne ID werden je Rechnung angelegt. Nie über die Mailadresse zusammenführen, sonst landen fremde Daten bei einem Kunden. Shopkunden sind in der Kundenliste filterbar und standardmäßig ausgeblendet.

## 6. Zahlung und EÜR

Hier drohen drei Fehler:

1. **Doppelte Einnahme.** Der Stripe-Import bucht Zahlungen direkt als Einnahme. Bucht die Shop-Anbindung dieselbe Zahlung noch einmal, steht sie zweimal in der EÜR. Der Import warnt heute nur bei gleichem Datum und Betrag.
2. **Falsche Mahnung.** Ohne gebuchte Zahlung gilt die Rechnung als offen und wird überfällig.
3. **Sammelauszahlung als Einnahme.** Stripe überweist mehrere Käufe in einem Betrag, abzüglich Gebühren und Erstattungen. Ein Kontoumsatz lässt sich deshalb keiner einzelnen Bestellung zuordnen. Werden Einzelzahlungen und Auszahlung beide als Einnahme gebucht, zählt das Geld doppelt.

Den dritten Punkt behandelt SO-91 (in Arbeit, Stand laut dortiger Planung): Der Stripe-Bericht wird je Auszahlung eingelesen, mit Einzelzahlungen brutto, Gebühren und Erstattungen getrennt, und danach mit dem Kontoumsatz abgeglichen. Die Shop-Anbindung baut das nicht noch einmal.

Vorschlag für die erste Fassung:

- Die Rechnung trägt den Vermerk „Bereits bezahlt am …“ und ist von Mahnungen ausgenommen, unabhängig von der EÜR.
- Je Verbindung ist genau **eine** Quelle für die EÜR eingestellt: *Shop* oder *Zahlungsimport*. Standard ist *Zahlungsimport*, dann bucht die Anbindung nichts.
- Die Zuordnung zur Rechnung über `payment.reference` (`pi_…`) ist in SO-91 nicht enthalten und kommt später. Dafür muss der Stripe-Bericht die Spalte `payment_intent_id` enthalten; sie gehört nicht zu den Standardspalten.
- Bis dahin steht die Einnahme in der EÜR ohne Verknüpfung zur Rechnung. Der Vermerk „Bereits bezahlt“ kommt allein aus der Meldung des Shops.

Ob Zahltag, Gutschrift beim Zahlungsdienst oder Auszahlung der maßgebliche Tag ist, klärt der Steuerberater.

## 7. Oberfläche

- **Einstellungen → Erweiterungen:** „Shop-Anbindung“ einschalten.
- **Verbindungen:** anlegen, Schlüssel einmal anzeigen, erneuern, sperren, letzte Meldung und Fehler.
- **Rechnungsliste:** Herkunft und Bestellnummer sichtbar, Filter „Shop“.
- **Fehlgeschlagene Mail:** Hinweis in SoloOffice mit „Erneut senden“.

## 8. Preis und Freischaltung

Die Shop-Anbindung wird im gehosteten Angebot eine **kostenpflichtige Zusatzfunktion** zum normalen Tarif. Beim Selbsthosten bleibt sie kostenlos enthalten. Der Code ist AGPL; bezahlt wird der Betrieb, nicht die Lizenz.

- **Ein Preis je Workspace und Monat**, unabhängig vom Umsatz. Höhe offen, siehe Abschnitt 10.
- **Dieselbe Regel für spätere Anbindungen:** Das offene Format und fertige Übersetzer (WooCommerce, Shopify) gehören zu einer Zusatzfunktion, nicht zu mehreren.
- **Einzeln buchbar**, nicht an einen größeren Tarif gebunden.

Technisch fehlt dafür etwas: Der Erweiterungskatalog kennt nur `free` und `pro`. Der Tarif wird zwar abgefragt (`req.auth.workspace.plan`), im Backend aber nirgends gesetzt, es gilt immer `free`. Mit `requiredPlan: 'pro'` wäre die Erweiterung also für alle gesperrt, auch beim Selbsthosten.

Nötig ist deshalb:

- Katalogfeld `billing: 'included' | 'addon'`
- Freischaltung je Workspace und Erweiterung mit Herkunft, Beginn und Ende; gesetzt nur über einen vertrauenswürdigen Serverweg, nie durch den Nutzer oder eine Wiederherstellung
- Selbsthosten: Zusatzfunktionen sind ohne Freischaltung verfügbar
- Freischaltung ohne Zahlung für den eigenen Shop und Testkunden

**Nach Kündigung** nimmt die Schnittstelle bis zum Ende des bezahlten Zeitraums normal an. Danach gibt es keine neuen Rechnungen (`403`, Code `addon_inactive`). Vorhandene Rechnungen und PDFs bleiben lesbar, und **Gutschriften zu bestehenden Rechnungen bleiben möglich**. Auch der Export bleibt.

Bezahlvorgang und Abrechnung sind nicht Teil dieses Plans. Sie folgen mit dem Tarifmodell des gehosteten Angebots. Die erste Fassung braucht nur die Freischaltung.

## 9. Bauabschnitte

| Schritt | Inhalt | Fertig, wenn |
|---|---|---|
| A | PDF auf dem Server (erledigt), gespeichert mit Prüfsumme (offen) | Server und Browser liefern für die Testfälle dasselbe Dokument |
| B | Warteschlange und Mailversand | Neustart und Mailausfall führen weder zu verlorenen Aufträgen noch zu neuen Rechnungen |
| C | Nummernkreise, Verbindungen, Schlüssel, Rechte, Freischaltung | Integrationstest belegt die Trennung zwischen zwei Workspaces und zwei Verbindungen |
| D | `shop/v1` für Rechnungen | Zehn gleichzeitige gleiche Anfragen ergeben eine Rechnung |
| E | Gutschriften mit Obergrenze | Summe aller Gutschriften kann die Rechnung nie übersteigen |
| F | Oberfläche, Demo, Backup, OpenAPI-Beschreibung | Ein fremder Entwickler kann nur mit der Anleitung anbinden |
| G | Erster Shop mit Testbestellungen | Bestellung, Ausfall, Wiederholung, Storno und Abgleich durchgespielt |

Bis nach G bleibt die Erweiterung für andere unsichtbar. Vor der Freigabe für alle: öffentliche Anleitung, manuelle Release-Prüfung und Regelung der Auftragsverarbeitung.

**Mailversand:** Bricht die Verbindung zum Mailserver genau nach der Annahme ab, lässt sich eine doppelte Mail nicht völlig ausschließen. Sie enthält dann dieselbe Rechnung. Unklare Fälle werden angezeigt und nicht automatisch wiederholt.

## 10. Offene Entscheidungen

**Produkt**

Entschieden am 10.12.2026: Rechnung beim Versand, eigener Nummernkreis je Geschäftsbereich, EÜR-Quelle ist der Zahlungsimport. Alle Bereiche gehören zu einem Unternehmen und damit in einen Workspace.

1. Preis der Zusatzfunktion im gehosteten Angebot

**Steuerberater**

1. Maßgeblicher Tag der Einnahme bei Zahlungsdiensten, Behandlung der Gebühren
2. Beleg bei Widerruf und Teilerstattung
3. Aufbewahrung der Übertragungsprotokolle und Umfang der Verfahrensdokumentation

**Recht**

1. Zustimmung der Käufer zur Rechnung per Mail im Bestellablauf
2. Auftragsverarbeitung, wenn Shop und SoloOffice von verschiedenen Stellen betrieben werden
