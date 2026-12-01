# Widerrufsbelehrung und Muster-Widerrufsformular (ENTWURF)

> **Status: Entwurf (SO-62), Auftrag von Steffen vom 27.11.2026.**
> Keine Rechtsberatung. Anwaltliche Prüfung offen. Nicht live geschaltet, nicht
> verlinkt, nicht im Checkout. Die Gesetzesmuster (Anlage 1 und 2 zu
> Art. 246a § 1 Abs. 2 Satz 2 EGBGB) sind hier sinngemäß für SoloOffice
> angepasst und vor Verwendung gegen den aktuellen Gesetzeswortlaut abzugleichen.
> Vorhandene AGB, Impressum, Datenschutzerklärung und AVV bleiben unverändert.

## 1. Einordnung

### 1.1 Nur für Verbraucher
Ein Widerrufsrecht nach § 312g BGB besteht nur für **Verbraucher** (§ 13 BGB).
Die Belehrung in Abschnitt 2 ist ausdrücklich nur für diese Kundengruppe
gedacht.

### 1.2 Offene Frage: Sind SoloOffice-Kunden Verbraucher? (Entscheidung Steffen)
- Die AGB-Entwürfe der Landingpage (`agb.astro`, Ziff. 1.2) richten das gehostete
  Angebot **ausschließlich an Unternehmer** (§ 14 BGB); Verbraucher sollen es
  nicht buchen können, und Kunden bestätigen bei der Bestellung die
  Unternehmereigenschaft. Das ist ein Entwurf, keine beschlossene Rechtslage.
- Laut Dashboard-Doku (DB-201) fragt der Stripe-Checkout die Unternehmereigenschaft
  aber derzeit nicht ab. Selbstständige können je nach Einzelfall auch
  Verbraucher sein (z. B. Existenzgründung oder privat veranlasste Nutzung).
- Das Dashboard führt je Vorgang `verbraucher = ja | nein | unklar`.
- **Zu entscheiden:** (a) reines B2B-Angebot mit belastbarer Unternehmer-Abfrage,
  dann ist diese Belehrung ggf. nur Vorsorge oder entfällt; oder (b) auch
  Verbraucher zulassen, dann ist die Belehrung Pflicht und muss vor
  Vertragsschluss erteilt werden.

### 1.3 Platzhalter
| Platzhalter | Bedeutung |
|---|---|
| `[ANBIETER_NAME]` | Name bzw. Firma des Anbieters |
| `[ANBIETER_ANSCHRIFT]` | ladungsfähige Anschrift |
| `[ANBIETER_EMAIL]` | E-Mail-Adresse für den Widerruf |
| `[ANBIETER_TELEFON]` | optional, Telefonnummer |
| `[ANBIETER_FAX]` | optional, nur falls vorhanden |
| `[ANBIETER_VERTRETER]` | optional, vertretungsberechtigte Person |
| `[ANBIETER_ENTGELT]` | Preis bzw. Entgelt je Abrechnungszeitraum der Beta |

Es wurden bewusst keine echten Anbieterdaten eingetragen.

### 1.4 Rechtliche Kernfragen für die Prüfung
- **Abo als Dienstleistung oder digitale Dienstleistung:** Ein laufendes Abo
  (Software als Dienst) ist regelmäßig ein Vertrag über Dienstleistungen bzw.
  digitale Dienstleistungen. Dann gilt für den Verlust des Widerrufsrechts
  § 356 Abs. 4 BGB (erst bei **vollständiger** Erbringung), und bei Widerruf
  schuldet der Verbraucher **Wertersatz** für die bis dahin erbrachte Leistung
  (§ 357a Abs. 2 BGB). Bei einem fortlaufenden Abo erlischt das Widerrufsrecht
  also typischerweise nicht schon mit Nutzungsbeginn.
- **Digitale Inhalte (§ 356 Abs. 5 BGB):** Das vorzeitige Erlöschen passt nur,
  wenn einzelne Angebote als nicht auf einem Datenträger gelieferte digitale
  Inhalte einzustufen sind (z. B. Download einer Vorlage). Ob das für
  SoloOffice zutrifft, ist zu prüfen.
- **Beginn der Frist:** 14 Tage ab Vertragsschluss (§ 355 Abs. 2, § 356 Abs. 3
  BGB). Fehlt die ordnungsgemäße Belehrung, endet die Frist erst 12 Monate und
  14 Tage nach Vertragsschluss (§ 356 Abs. 3 Satz 2 BGB).
- **Button-Lösung und Kündigung:** Pflichten nach § 312j BGB und § 312k BGB
  (Kündigungsbutton) sind nicht Gegenstand dieses Entwurfs.

## 2. Widerrufsbelehrung (Text für Verbraucher)

**Widerrufsbelehrung**

*Diese Belehrung gilt nur für Verbraucher im Sinne von § 13 BGB. Unternehmer
(§ 14 BGB) haben kein gesetzliches Widerrufsrecht.*

**Widerrufsrecht**

Sie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen
Vertrag zu widerrufen.

Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag des Vertragsabschlusses.

Um Ihr Widerrufsrecht auszuüben, müssen Sie uns (`[ANBIETER_NAME]`,
`[ANBIETER_ANSCHRIFT]`, E-Mail: `[ANBIETER_EMAIL]`, Telefon: `[ANBIETER_TELEFON]`)
mittels einer eindeutigen Erklärung (z. B. ein mit der Post versandter Brief
oder eine E-Mail) über Ihren Entschluss, diesen Vertrag zu widerrufen,
informieren. Sie können dafür das beigefügte Muster-Widerrufsformular
verwenden, das jedoch nicht vorgeschrieben ist.

Zur Wahrung der Widerrufsfrist reicht es aus, dass Sie die Mitteilung über die
Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absenden.

**Folgen des Widerrufs**

Wenn Sie diesen Vertrag widerrufen, haben wir Ihnen alle Zahlungen, die wir von
Ihnen erhalten haben, unverzüglich und spätestens binnen vierzehn Tagen ab dem
Tag zurückzuzahlen, an dem die Mitteilung über Ihren Widerruf dieses Vertrags
bei uns eingegangen ist. Für diese Rückzahlung verwenden wir dasselbe
Zahlungsmittel, das Sie bei der ursprünglichen Transaktion eingesetzt haben, es
sei denn, mit Ihnen wurde ausdrücklich etwas anderes vereinbart; in keinem Fall
werden Ihnen wegen dieser Rückzahlung Entgelte berechnet.

Haben Sie verlangt, dass die Dienstleistungen während der Widerrufsfrist
beginnen sollen, so haben Sie uns einen angemessenen Betrag zu zahlen, der dem
Anteil der bis zu dem Zeitpunkt, zu dem Sie uns von der Ausübung des
Widerrufsrechts hinsichtlich dieses Vertrags unterrichten, bereits erbrachten
Dienstleistungen im Vergleich zum Gesamtumfang der im Vertrag vorgesehenen
Dienstleistungen entspricht.

**Vorzeitiges Erlöschen des Widerrufsrechts** *(nur einzubauen, soweit die
Rechtsprüfung es für das jeweilige Angebot bestätigt, siehe 1.4)*

Bei Verträgen über die Lieferung nicht auf einem körperlichen Datenträger
befindlicher digitaler Inhalte erlischt Ihr Widerrufsrecht auch dann, wenn wir
mit der Ausführung des Vertrags begonnen haben, nachdem Sie ausdrücklich
zugestimmt haben, dass wir mit der Ausführung vor Ablauf der Widerrufsfrist
beginnen, und Sie Ihre Kenntnis davon bestätigt haben, dass Sie durch Ihre
Zustimmung mit Beginn der Ausführung des Vertrags Ihr Widerrufsrecht verlieren
(§ 356 Abs. 5 BGB). Bei Verträgen über Dienstleistungen erlischt das
Widerrufsrecht erst, wenn wir die Dienstleistung vollständig erbracht haben und
mit der Ausführung erst begonnen haben, nachdem Sie dazu Ihre ausdrückliche
Zustimmung gegeben und Ihre Kenntnis davon bestätigt haben, dass Sie Ihr
Widerrufsrecht bei vollständiger Vertragserfüllung durch uns verlieren
(§ 356 Abs. 4 BGB).

**Hinweis auf die Bestätigung im Checkout**

Im Bestellvorgang werden Sie gebeten, (1) ausdrücklich zuzustimmen, dass wir
vor Ablauf der Widerrufsfrist mit der Ausführung des Vertrags beginnen, und
(2) zu bestätigen, dass Sie wissen, dass Sie dadurch Ihr Widerrufsrecht
verlieren bzw. bei einer Widerrufserklärung Wertersatz schulden können. Ohne
diese Zustimmung beginnen wir mit der Leistung nicht vor Ablauf der
Widerrufsfrist.

*Ende der Widerrufsbelehrung*

> Hinweis zum Entwurf: Der Checkout wird durch diesen Entwurf **nicht**
> geändert. Die Checkout-Texte (Zustimmung, Kenntnis) und deren Speicherung
> müssen noch gebaut werden (siehe 5).

## 3. Muster-Widerrufsformular (gesetzliches Muster)

*(Wenn Sie den Vertrag widerrufen wollen, dann füllen Sie bitte dieses Formular
aus und senden Sie es zurück.)*

An `[ANBIETER_NAME]`, `[ANBIETER_ANSCHRIFT]`, E-Mail: `[ANBIETER_EMAIL]`:

Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag
über die Erbringung der folgenden Dienstleistung (*) / die Lieferung der
folgenden digitalen Inhalte (*):

- Bestellt am (*) / erhalten am (*): ______________________
- Name des/der Verbraucher(s): ______________________
- Anschrift des/der Verbraucher(s): ______________________
- Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier): ______________________
- Datum: ______________________

(*) Unzutreffendes streichen.

## 4. Angaben für die Dashboard-Übergabe (nicht Teil des rechtlichen Formulars)

Das gesetzliche Formular oben bleibt das rechtliche Formular. Für die spätere
Übergabe an das Dashboard (`POST /widerrufe`, siehe `110_Dashboard/docs/PRODUKT-BETRIEB.md`
Abschnitt 1.4) braucht die App zusätzlich folgende Angaben. **Es gibt keine
API-Anbindung und keinen Versand**; die Tabelle ist nur die Zuordnung.

| Ingest-Feld | Pflicht | Quelle bei späterer Einbindung | Zuordnung zum Formular |
|---|---|---|---|
| `referenz` | ja | die App vergibt sie beim Eingang (z. B. `RV-WR-2026-0001`); Idempotenzschlüssel | – |
| `eingegangenAm` | ja | Eingangszeitpunkt (ISO 8601, Europe/Berlin) | Datum |
| `vertragsart` | ja | `kauf`, `abo` oder `unbekannt`; bei SoloOffice-Beta-Abo `abo` | Art des Vertrags |
| `vertragsreferenz` | nein | Stripe `cs_…` oder `sub_…` | – |
| `vertragsschlussAm` | nein (nötig für die Fristprüfung) | Vertragsschluss; am nächsten `subscriptions.created_at`, sollte eigenes Feld werden | „Bestellt am“ |
| `nutzerRef` | nein | Nutzer-ID der App | – |
| `kontaktEmail` | nein | Kontakt-E-Mail der Kundin oder des Kunden | E-Mail/Anschrift |
| `verbraucher` | nein, Standard `unklar` | `ja`, `nein`, `unklar` (Unternehmer-Abfrage im Checkout, sonst `unklar`) | Name des Verbrauchers |
| `digitaleInhalte.zustimmungSofortigeAusfuehrung` | nein | gespeicherte Checkout-Zustimmung | – |
| `digitaleInhalte.kenntnisErloeschenBestaetigt` | nein | gespeicherte Checkout-Bestätigung | – |
| `betragCent` / `waehrung` | nein | gezahlter Betrag, z. B. 1800 / `EUR` | – |
| `ticketRef` | nein | Support-Ticket der App | – |
| `nachricht` | nein | Freitext der Erklärung | Freitext |

Hinweise: Das Dashboard entscheidet nichts rechtlich; die Einordnung trifft
Steffen. Mit reinem Leserecht sind Mailadressen und Kundennachrichten dort
verborgen. Der Widerruf wirkt durch die eindeutige Erklärung, nicht durch das
Formular; auch formlose E-Mails müssen erfasst werden.

## 5. Noch einzubinden (nicht Teil dieses Entwurfs)

1. **Entscheidung Verbrauchereigenschaft** (1.2), danach ggf. Unternehmer-Abfrage
   im Checkout (heute keine `consent_collection`/`terms_of_service`).
2. **Anbieterdaten** in die Platzhalter eintragen (Impressum ist Quelle, hier
   bewusst nicht übernommen).
3. **Checkout:** Zustimmung zur sofortigen Ausführung und Kenntnis vom
   Erlöschen als getrennte, bewusst zu setzende Bestätigungen; Speicherung samt
   Zeitstempel und Vertragsschluss-Feld. Belehrung muss vor Vertragsschluss
   in dauerhaft speicherbarer Form (Bestätigungsmail) bereitstehen.
4. **Veröffentlichung** der Belehrung auf solooffice.de (Landingpage) und
   Verlinkung aus Checkout, AGB und Kontomenü (`AuthPage.tsx`, `Layout.tsx`).
5. **Widerrufsprozess:** Eingang (E-Mail oder App-Formular), Erfassung,
   Übergabe an `POST /widerrufe`, Erstattung innerhalb 14 Tagen (manuell),
   Wertersatzberechnung.
6. **Anwaltliche Prüfung** des gesamten Textes inklusive 1.4.
