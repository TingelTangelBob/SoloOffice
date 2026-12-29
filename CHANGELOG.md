# Changelog

Alle relevanten Änderungen an SoloOffice werden hier versioniert dokumentiert.

Hinweis zur Versionszählung: Seit v1.0.0-beta.1 zählt nur die Beta weiter (Beta 1.1, 1.2, …). Die früheren Bezeichnungen v1.0.0-beta.2, v1.0.1-beta.2, v1.0.2-beta.2 und v1.0.3-beta.2 heißen jetzt v1.0.0-beta.1.1 bis v1.0.0-beta.1.4.

## Unreleased

## v1.0.3 – Zusatzfunktionen bei kostenlosem Tarif (29. Dezember 2026)

Keine Änderung an der Datenbank.

- Gehostetes Angebot: Stellt der Betreiber bei laufendem Abo den Tarif kostenlos, werden dazugebuchte Zusatzfunktionen weiter berechnet. Bisher wären auch sie kostenlos gewesen. Ein Beta-Rabatt gilt für sie weiter.
- Erweiterungen: Ein eigener Rabatt heißt beim Preis einer Zusatzfunktion nicht mehr „Beta-Rabatt“.

## v1.0.2 – Tarife je Kunde und ruhigere Farben (29. Dezember 2026)

Vor dem Update bitte ein Backup erstellen; die Migration 083 läuft beim Start automatisch.

- Gehostetes Angebot: Der Betreiber kann über das BP-Dashboard je Arbeitsbereich Zusatzfunktionen freischalten, den Tarif kostenlos stellen (befristet oder auf Widerruf) oder einen dauerhaften Rabatt geben. Bei laufendem Abo wirkt das als Gutschein bei Stripe. Fällt der eigene Rabatt weg, gilt ein zugesagter Beta-Rabatt wieder. Vor dem Ende einer befristeten Freischaltung bekommt der Kunde zwei Erinnerungen. Selbst betriebene Installationen sind nicht betroffen. Migration 083 läuft beim Start automatisch (SO-123).
- Versanddialog: Der Dialog zum Verschicken von Rechnungen und Angeboten hat im hellen und dunklen Modus ruhigere Farben.
- Shop-Schnittstelle: Das Beispiel für Medusa meldet jetzt auch Versand, Zahlung und Erstattung (docs/shop-schnittstelle.md).

## v1.0.1 – Shop-Anbindung, Kurse und selbst löschen (28. Dezember 2026)

Vor dem Update bitte ein Backup erstellen; die Migrationen 080 bis 082 laufen beim Start automatisch.

- Löschen: Im gehosteten Angebot können Eigentümer jetzt auch ihren letzten Workspace löschen, das Konto wird dabei mit gelöscht. Das geht auch im Lesemodus nach Testphase, Beta oder Abo-Ende. Ein laufendes Abo muss vorher gekündigt sein (SO-119).
- Testphase und Beta: Ist die kostenlose Zeit ohne Buchung abgelaufen, bleiben die Daten im Lesemodus gespeichert. Die Mail kündigt keine Löschung mehr an, und der Arbeitsbereich steht nicht auf der Löschliste. Dort stehen nur noch beendete Abos (SO-117).
- Löschliste nach Vertragsende: Der Betreiber sieht im BP-Dashboard, welche Arbeitsbereiche nach 30 Tagen Lesemodus zu löschen sind, und bestätigt jede Löschung einzeln. Nach einem beendeten Abo nennt die Mail zum Lesemodus dem Kunden jetzt das Datum, ab dem gelöscht wird (SO-116).
- Löschfristen: Im gehosteten Angebot entfernt der Server unbestätigte Registrierungen nach 30 Tagen, Support-Anfragen zwölf Monate nach Abschluss und Beta-Anfragen zwölf Monate nach dem Start. Registrierungen gelöschter Konten verschwinden ebenfalls. Selbst betriebene Installationen sind nicht betroffen (SO-115).
- Shop-Anbindung: Neue Zusatzfunktion für Onlineshops. Bestellungen aus WooCommerce und Shopify werden ohne zusätzliche App zu Rechnungen, jeder andere Shop lässt sich über eine offene Schnittstelle anbinden (docs/shop-schnittstelle.md). Rechnungen entstehen beim Versand, bei Bezahlung oder auf Klick, Erstattungen werden zu Gutschriften, der Versand per E-Mail ist möglich. Mit echten Shops ist die Anbindung noch nicht erprobt. Für WooCommerce und Shopify braucht der Server einen `ENCRYPTION_KEY`. Migration 082 läuft beim Start automatisch (SO-113).
- Nummernkreise: Neben dem Standard lassen sich weitere Nummernkreise anlegen, etwa für den Shop, und beim Schreiben einer Rechnung auswählen (SO-113).
- Rechnungen, die im Shop schon bezahlt sind, weisen das in PDF, XRechnung und ZUGFeRD aus und nennen kein Konto zur Überweisung (SO-113).
- Der Server erzeugt Rechnungs-PDFs jetzt selbst, mit eingebetteten Schriften (SO-93).
- Kurse & Unterricht: Neue Zusatzfunktion für Musiklehrer, Nachhilfe, Trainer und Kursleiter. Sie führt Gruppen mit Teilnehmern, Warteliste, Terminen und Anwesenheit, erstellt die Monatsbeiträge in einem Lauf als Rechnungsentwürfe (eine Rechnung je Zahler) und erzeugt SEPA-Lastschriftdateien (pain.008.001.08) mit Mandaten und Rücklastschriften. Die Bankdatei ist noch nicht mit einer echten Bank erprobt. Für Mandate braucht der Server einen `ENCRYPTION_KEY`. Migration 081 läuft beim Start automatisch (SO-111).
- Erweiterungen: Neue Erweiterungen lassen sich jetzt als eigene Bausteine ergänzen, mit Menüpunkt, Seite und Schalter. Im gehosteten Angebot können Zusatzfunktionen künftig einzeln zum Tarif gebucht und zum Monatsende gekündigt werden, auf dem eigenen Server sind sie ohne Buchung nutzbar. Migration 080 läuft beim Start automatisch (SO-110).
- Stripe-Import: Die Knöpfe im Importdialog sehen wieder aus wie in den übrigen Dialogen.
- EÜR starten: Auf dem Smartphone sind „Geldtransit (Stripe)“ und die Begründung dazu vollständig zu lesen.
- Zusammenfassende Meldung: Auf dem Smartphone ist die Summe ohne seitliches Schieben zu sehen.
- Rechnungen: Wer für einen Kunden im Ausland „Inland: Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)“ wählt, bekommt einen Hinweis.
- Darstellung: Die Rollbalken sind im Dunkelmodus dunkel.

## v1.0.0 – Erstes stabiles Release (22. Dezember 2026)

Die erste stabile Version für den eigenen Server. Das gehostete Angebot bleibt bis zu seinem Start eine geschlossene Beta. Vor dem Update bitte ein Backup erstellen; die Migrationen 077 bis 079 laufen beim Start automatisch.

- ZUGFeRD: Die PDFs sind jetzt vollständiges PDF/A-3 mit eingebetteten Schriften, Farbprofil und Factur-X-Metadaten. Die CI prüft sie bei jeder Änderung mit dem Mustang-Validator, die XRechnung wie bisher mit KoSIT (je 15 Beispielfälle). Namen mit polnischen, tschechischen und anderen Sonderzeichen erscheinen in allen PDFs richtig.
- Rechnungen mit 0 % Umsatzsteuer unterscheiden jetzt Ausfuhr, Steuerbefreiung (z. B. § 4 Nr. 21 UStG) und Nullsteuersatz (§ 12 Abs. 3 UStG). E-Rechnung und Voranmeldung (Kennzahlen 43, 48 und 87) richten sich danach. Wer im Steuerprofil die Bildungsbefreiung gewählt hat, bekommt sie vorgeschlagen.
- Datum: Läuft der Server in einer Zeitzone östlich von UTC (z. B. `TZ=Europe/Berlin`), stehen Rechnungs- und Fälligkeitsdatum in Editor, CSV-Dateien und E-Rechnung nicht mehr einen Tag zu früh. Mit den Standardeinstellungen unter Docker trat der Fehler nicht auf.
- E-Rechnung: Ohne eigene USt-IdNr. steht die Steuernummer in XRechnung und ZUGFeRD.
- Darstellung: In der Rechnung sind Preis, MwSt. und Rabatt je Position ganz zu lesen, auch bei fünfstelligen Beträgen. Bei den Mahnungen überdeckt die Forderung nicht mehr die nächste Mahnstufe. Die Quellenhinweise zu den Steuerwerten sind verständlich formuliert.
- Rechnungen ohne deutsche Umsatzsteuer erhalten eine steuerliche Behandlung: Reverse Charge im Inland, Dienstleistung oder Lieferung an EU-Unternehmen oder Leistung ins Drittland. Die Auswahl wird aus dem Kundenland vorgeschlagen und bestimmt den Pflichthinweis, die Steuerkategorie der E-Rechnung samt USt-IdNr. des Kunden und die Kennzahlen 21, 41, 45 und 60 der Voranmeldung.
- Die Umsatzsteuer-Seite zeigt die Zusammenfassende Meldung je Quartal mit Abgabefrist und bietet eine CSV-Datei für den Import im BZSt-Portal an.
- GbR und andere Personengesellschaften: In den Firmendaten lassen sich Gesellschafter mit Gewinnanteil eintragen. Die Steuerschätzung rechnet die Gewerbesteuer einmal für die Gesellschaft (mit Freibetrag 24.500 €), Einkommensteuer und Sozialbeiträge nur auf den eigenen Anteil, zeigt die Gewinnverteilung und weist auf die Feststellungserklärung hin.
- EÜR starten: Stripe-Auszahlungen und -Abbuchungen im Kontoauszug werden als Geldtransit erkannt und mit einem Klick als erledigt markiert, ohne Buchung. Die Stripe-Umsätze kommen über den Stripe-Import und zählen so nur einmal. Der Stripe-Import warnt, wenn Stripe-Auszahlungen aus dem Kontoauszug schon als Einnahme gebucht sind (SO-105).
- E-Rechnung: Rechnungen mit Rabatt weisen Zwischensumme, Rabatt und Gesamtbetrag in XRechnung und ZUGFeRD widerspruchsfrei aus (EN 16931, BR-CO-10 und BR-CO-13).
- E-Rechnung: Gutschriften gehen als eigene Belegart mit positiven Beträgen und Bezug zur ursprünglichen Rechnung raus.
- Rechnungen: Scheitert nach dem Anlegen nur das Neuladen der Liste, meldet die App keinen Fehler mehr. Erneutes Speichern legt die Rechnung nicht doppelt an.
- Zahlungen: Auf eine voll bezahlte Rechnung lässt sich kein weiterer Cent buchen.
- Umsatzsteuer-Voranmeldung: Bei Ist-Versteuerung weist ein Hinweis auf versendete Gutschriften hin, die in der Berechnung noch nicht berücksichtigt sind.
- Auswertungen mit ungültiger Jahresangabe melden einen Eingabefehler statt eines Serverfehlers. Auftragsnummern und wiederkehrende Ausgaben richten sich nach dem Datum in Deutschland.
- Unter „Belege → E-Rechnungen“ lassen sich ZUGFeRD- und Factur-X-PDFs einlesen. SoloOffice übernimmt die Daten aus der eingebetteten Rechnungs-XML und bewahrt das Original zum Herunterladen auf. Die Rechnungsnummer wird auch bei separaten CII-Dateien aus dem Rechnungskopf gelesen.
- Tarif & Abrechnung: Ein Wechsel in einen kleineren Tarif gilt wie in den AGB (4.4) erst zum nächsten Abrechnungszeitraum. Bis dahin bleiben der bisherige Tarif und seine Nutzerzahl erhalten, die App zeigt den vorgemerkten Wechsel, und er lässt sich ohne Nachberechnung zurücknehmen (SO-98).

## v1.0.0-beta.1.15 – Rechnungen, Abrechnung und Beta-Zugang (12. Dezember 2026)

- Aus einem Angebot, das bereits zu einem Auftrag wurde, lässt sich keine zweite Rechnung direkt erstellen. Zahlungsziele und die nächsten Angebots- und Auftragsnummern werden auch bei importierten Daten berücksichtigt.
- Die gehostete Beta bleibt ohne Buchung bis einschließlich 30. April 2027 kostenlos. Wer schon jetzt in der App einen kostenpflichtigen Tarif bucht, zahlt ab der Buchung. Die Registrierung bleibt vorerst auf Einladung beschränkt.
- Die Abrechnung erkennt ausstehende Zahlungen und prüft offene Buchungen auch dann erneut, wenn die Rückkehr aus dem Bezahlvorgang ausbleibt. Während eine Zahlung geklärt wird, verhindert die App eine erneute Buchung und die Löschung des Arbeitsbereichs.
- Auf dem Smartphone ist der Weg von der Demo zur Einladung leichter zu finden. Bei der Registrierung kann die Bestätigungsmail erneut angefordert werden.

## v1.0.0-beta.1.14 – Tarife in der App und kostenlose Testphase (11. Dezember 2026)

- Tarif & Abrechnung: Nach dem Start des gehosteten Angebots gilt ohne Abo eine kostenlose Zeit: für Beta-Teilnehmer bis drei Monate nach dem Start, für neue Workspaces 30 Tage. Vor dem Ende kommen zwei Erinnerungen per Mail, danach wechselt der Arbeitsbereich in den Lesemodus, bis ein Tarif gebucht ist. Die App zeigt, wie lange die kostenlose Zeit noch läuft.
- Tarif & Abrechnung: Solo und Team lassen sich im gehosteten Betrieb direkt in der App über Stripe buchen und wechseln, vorerst im Testmodus. Beta-Teilnehmer zahlen dauerhaft 30 % weniger. Bleibt eine Zahlung 14 Tage offen, wechselt der Arbeitsbereich in den Lesemodus und wird nach der Zahlung automatisch frei (SO-92). Für Self-Hosting ändert sich nichts.
- Betrieb: Der gehostete Betrieb ist mit `SOLOOFFICE_HOSTED=true` gekennzeichnet (fest in `docker-compose.saas.yml`). Registrierung auf Einladung, gesperrte Mailserver im internen Netz und die übrigen Regeln gelten damit auch ohne Control Plane (SO-89). Für Self-Hosting ändert sich nichts.

## v1.0.0-beta.1.13 – Korrekturen bei Backup, Rechnung aus Auftrag und Auswertungen (10. Dezember 2026)

- Backup: Sicherungen mit Serienrechnungen lassen sich wieder einspielen. Bisher brach die Wiederherstellung ab, weil die Positionen der Serie falsch übergeben wurden. Ein Test gleicht jetzt alle JSON-Spalten der gesicherten Tabellen mit dem Datenbankschema ab.
- Rechnung aus Auftrag: Das Erstellen scheitert nicht mehr an einem großen Firmenlogo. Logo und Unterschrift werden im PDF komprimiert, und Rechnungen, Angebote und Aufträge nehmen mit gültiger Sitzung Anfragen bis 35 MB an (vorher 2 MB).
- Auswertungen: Gemahnte Rechnungen zählen in Rechnungsjournal, Journal-PDF, Monats- und Jahreswerten mit ihrem offenen Betrag als überfällig.
- E-Mail-Versand: Die Empfängeradresse im Versanddialog wird nicht mehr von einer blauen Fläche verdeckt.

## v1.0.0-beta.1.12 – Einheitliche Formulare und Kategorien für Positionen (10. Dezember 2026)

- Formulare: Einheiten wie „€“, „%“ oder „€ / h“ stehen jetzt im Eingabefeld statt in der Beschriftung, Dialoge haben einheitliche Aktionen (mobil als Symbolknöpfe), und Formularabschnitte haben einheitliche Überschriften. Positionsvorlagen haben eine Kategorie (Migration 074). Fotos von Belegen lassen sich vor dem Hochladen verkleinern. Die mobile Monatsübersicht der EÜR ist kompakter.
- Darstellung: „Grundinformationen“ in „Neue Rechnung“ ist im Dunkelmodus wieder lesbar, der MwSt.-Satz in „Neue Position“ ist vollständig zu sehen, und der Knopf „Rabatt“ im Angebot ist mobil nicht mehr abgeschnitten.

## v1.0.0-beta.1.11 – Vorschläge in „EÜR starten“, Einnahmen je Quelle, Sicherheit (8. Dezember 2026)

- EÜR: Sind Einnahmen einer Einnahmequelle zugeordnet, zeigt die Aufstellung die Betriebseinnahmen je Quelle, mit „Ohne Einnahmequelle“ am Ende (SO-82). Auch Rechnungszahlungen lassen sich jetzt einer Quelle zuordnen; bei einer neuen Zahlung ist die Quelle der letzten zugeordneten Zahlung desselben Kunden vorausgewählt. Der CSV-Export hat eine Spalte „Einnahmequelle“. Die Demo prüft die Quelle wie der Server.
- EÜR starten: Beim Buchen ohne Beleg sind Kategorie und Steuersatz vorausgewählt (SO-70). Zuerst zählt eine frühere Buchung mit derselben Gegenstelle, sonst ein Stichwort wie „Tankstelle“, „Kontoführung“ oder „IHK“. Der Grund steht als „Vorschlag …“ neben der Auswahl. Bei Sammelbuchungen gilt der Vorschlag, wenn er für alle markierten Umsätze gleich ist. Kleinunternehmer buchen weiter ohne Steuersatz.
- Sicherheit (SO-63): Endpunkte mit großen Uploads (E-Mail, Belege, E-Rechnungen, Backup, Importe, Datenübernahme) lesen den Body erst nach einer gültigen Sitzung ein. Ohne Anmeldung lassen sich die großen Limits nicht mehr ausnutzen.
- Sicherheit (SO-63): Das Frontend sendet eine Content-Security-Policy (nur eigene Skripte, keine fremden Ziele, kein Einbetten in fremde Seiten). Die Sicherheitskopfzeilen kommen jetzt auch bei `index.html` und den statischen Dateien an; vorher fielen sie dort durch eigene `add_header`-Angaben weg. `scripts/csp-hash.mjs` prüft im CI den Hash des Inline-Skripts.
- Sicherheit (SO-63): Im gehosteten Betrieb lassen sich keine weiteren Workspaces mehr per Selbstbedienung anlegen, und die Zahl der Workspaces auf der Instanz wird dort nicht angezeigt. Selbst gehostete Instanzen sind unverändert; `WORKSPACE_SELF_SERVICE=true` erlaubt es ausdrücklich.
- Sicherheit (SO-63): Ohne gesetztes `COOKIE_SECURE` werden Cookies automatisch als „Secure“ markiert, wenn `CORS_ORIGIN` nur `https://`-Adressen enthält. Ein ausdrücklicher Wert gilt wie bisher.

## v1.0.0-beta.1.10 – EÜR verdichtet, Auswertungen und Dashboard (5. Dezember 2026)

- Fixkosten: „Heute“ (Zahlungsdatum, Fälligkeiten, Ende/Pause) gilt in der Zeitzone des Unternehmens statt als UTC-Tag. Zwischen 0 und 2 Uhr deutscher Zeit wurde sonst noch der Vortag eingetragen. Oberfläche, Demo und Server rechnen gleich.
- Serienrechnungen: Monats-, Quartals- und Jahresserien halten den Kalendertag des Startdatums. Eine Serie ab 30. Januar läuft jetzt 28. Februar, 30. März, 30. April statt über den 31. März zu springen. Serien ab Monatsende bleiben am Monatsende. Von Hand verschobene Termine setzen die Serie vom gewählten Tag aus fort.
- E-Mail-Verlauf: Eine langsamere ältere Antwort überschreibt die Liste einer neueren Suche oder Seite nicht mehr.
- Dokumentation: `docs/Aktueller_Stand.md` verweist auf Changelog und Releases; der Stand vom Oktober ist als historisch gekennzeichnet.
- EÜR: Die Seite ist verdichtet. Eine Aktionsleiste („EÜR starten“ bzw. „Kontoauszug“, „Buchung erfassen“, „Beleg hochladen“) ersetzt die großen Kacheln, „Ihre EÜR“ mit der Aufstellung und alle Hinweise (Zahlungen, Belege, Fixkosten, Prüfhinweise, USt-Angaben) sind je ein einklappbares Feld, und die Monatsübersicht steht direkt darunter. Mobil zeigt sie zunächst drei Monate. Belege lassen sich direkt von der Seite hochladen.
- Beleg prüfen: Die Zeile „Satz in % / Netto / Steuer / Brutto“ bleibt auf einer Linie, auch wenn ein „geändert“-Zeichen erscheint; Beschriftungen brechen nicht mehr um.
- Beleg prüfen und EÜR-Buchung: Fehlende Beträge werden aus den übrigen Angaben vorgeschlagen (Brutto und Satz ergeben Netto und Steuer, Netto und Satz ergeben Steuer und Brutto, Netto und Brutto ergeben Steuer und einen üblichen Satz von 0, 7 oder 19 %). Eigene Eingaben bleiben unverändert.
- EÜR: Der Prüfhinweis „weder Notiz noch Beleg“ erscheint nicht mehr bei Buchungen, die mit einem Beleg verknüpft sind. Prüfhinweise lassen sich einzeln ausblenden und über „ausgeblendete Hinweise anzeigen“ wiederherstellen; der Steuerberater-Export enthält weiterhin alle Hinweise.
- EÜR-PDF: Jahres- und Monatsübersicht nennen das Erstellungsdatum.
- Dashboard: Das Umsatzdiagramm zeigt zusätzlich die Ausgaben je Monat als rote Linie. Sie nutzt wie die EÜR das Zahlungsdatum, Teilzahlungen zählen einzeln. Im Menü „Ausgaben im Diagramm“ lässt sie sich ein- und ausblenden; die Auswahl bleibt gespeichert, Standard ist an.
- Dashboard: Bei „Gesamter Zeitraum“ wählt das Diagramm die Auflösung selbst (bis 36 Monate monatlich, bis 10 Jahre quartalsweise, darüber jährlich) und lässt sich auf Monate, Quartale oder Jahre umstellen. Achsenbeschriftung und Tooltips folgen der Auflösung; Umsatz, Ausgaben und die Karte „Einnahmen und Ausgaben“ nutzen dieselben Zeiträume.
- Dashboard: Neue Kachel „Kategorien“ (standardmäßig ausgeblendet, im Bearbeiten-Modus unter „Kacheln“ hinzufügbar) zeigt Einnahmen und Ausgaben nach EÜR-Kategorie mit Anteil. Die Kategorie-Bezeichnungen sind dieselben wie in der EÜR.
- Auswertungen: Seite überarbeitet. Jahresfilter und Kennzahlen (Rechnungen, Zahlungseingänge, Ausgaben, Überschuss ohne AfA, Überfällig) stehen oben; das Diagramm „Einnahmen und Ausgaben pro Monat“ mit Monatstabelle und die Kategorien-Auswertung folgen, danach Top-Kunden und Rechnungsjournal. Alle Diagramme nutzen dieselben Farben im hellen und dunklen Modus (Einnahmen in der Akzentfarbe, Ausgaben in Rot); Jahre ohne Buchungen zeigen einen leeren Zustand mit Link zur EÜR. Kategorien und Monatswerte lassen sich als CSV exportieren.
- Dashboard: Die Ausgabenbalken in „Einnahmen und Ausgaben“ sind rot statt grau, passend zur neuen Ausgaben-Linie und zu den Auswertungen.
- Belegerkennung: Alibaba-Quittungen (und ähnliche Marktplatz-Belege) werden erkannt. Der Verkäufer kommt aus „Sold by“, die Bestellnummer dient als Belegnummer, das Bestelldatum als Belegdatum. Nennt ein Beleg EUR und USD, gilt die Währung der Zahlung; Preise „excl. tax“ ohne Steuerzeile werden mit Steuer 0 und Prüfhinweis übernommen.

- Dashboard: „Aktuelle Aufträge“ und „Aktuelle Rechnungen“ stehen standardmäßig nebeneinander (halbe Breite; eine gespeicherte andere Größe bleibt erhalten). In der Rechnungstabelle steht der Status als eigene Spalte ganz rechts, die Spalten richten sich nach dem Inhalt, und die Kachel hat denselben Kopf wie die Aufträge. Bei halber Breite zeigt die Kachel auf kleineren Bildschirmen die Kartenliste statt der Tabelle.
- Registrierung: Nach dem Klick auf den Bestätigungslink geht es direkt weiter zum Formular für Name und Passwort, ein zweiter Link per E-Mail entfällt. Der Bestätigungslink bleibt bis zu seinem Ablauf gültig und stellt bei jedem weiteren Aufruf einen frischen Einrichtungslink aus, solange es zur Adresse noch kein Konto gibt; so überstehen verlorene Antworten und Mailscanner den Ablauf. Die Beta-Einladung kommt im Stil der übrigen Systemmails.
- Anmeldung: Die Anmeldeseite folgt der zuletzt gewählten Darstellung (hell oder dunkel) dieses Browsers, sonst dem System, mit eigenen Feld- und Autofill-Farben statt dunkler Felder auf heller Karte.
- Kleinigkeiten aus der Projektprüfung: Angebot lässt sich aus dem Kundenprofil starten, Erinnerungen vergleichen Kalendertage, das Journal-PDF nutzt die zentralen Statusbezeichnungen, die Einstellungsnavigation ist mobil eine Auswahl, und das Zahlungsdatum einer Monatsausgabe ist auf den Monat begrenzt. Ungenutzte Exporte sind entfernt.

## v1.0.0-beta.1.9 – Teilzahlungen für Belege und Sammelzuordnung (4. Dezember 2026)

- Belege: Ein Beleg kann in mehreren Raten bezahlt werden. Mehrere EÜR-Buchungen lassen sich einem Beleg zuordnen, solange ihre Summe den Belegbetrag nicht übersteigt (wie bisher schon bei Rechnungen). Beleg, EÜR-Buchung und Assistent zeigen „bezahlt X von Y, offen Z“; angezahlte Belege erscheinen in der EÜR unter „Belege mit offenem Rest“. Vorher blieb nach der ersten Zahlung der Rest unsichtbar offen.
- EÜR-Assistent: Mehrere markierte Umsätze lassen sich als einzelne Zahlungen auf einen Beleg oder eine Rechnung verteilen (zum Beispiel fünf Abbuchungen auf zwei Belege); jede Zahlung zählt mit ihrem eigenen Datum, der Rest bleibt offen. Schritt 2 hat den Filter „Manuell gebucht“, füllt die Fensterhöhe und lässt die Trennlinie über „Zurück/Weiter“ weg; zu jedem erledigten Umsatz lässt sich die EÜR-Buchung öffnen und bearbeiten, auch bei Rechnungen.
- EÜR: Hat das Jahr noch keinen Kontoauszug, bietet die Info-Karte „Kontoauszug hochladen“ an.
- Beleg prüfen: Abbrechen, Speichern und „EÜR-Buchung bearbeiten“ stehen in einer Zeile.

## v1.0.0-beta.1.8 – EÜR-Korrektur, Anlagen und Steuerprognose (4. Dezember 2026)

- EÜR: Korrektur aus v1.0.0-beta.1.7 – der Überschuss bei Regelbesteuerung enthält wieder vereinnahmte Umsatzsteuer und Vorsteuer (Zufluss minus Abfluss, § 4 Abs. 3 EStG). Vorher wurde die gezahlte Zahllast abgezogen, die vereinnahmte Umsatzsteuer aber nicht angesetzt; der Überschuss war dadurch zu niedrig.
- Anlagen: Abschreibungsmethode wählbar (lineare AfA, GWG-Sofortabschreibung bis 800 €, Sammelposten über 250 € bis 1.000 €, digitales Wirtschaftsgut). Bei Abgang im Anschaffungsjahr zählt der Abgangsmonat, der Restbuchwert wird im Abgangsjahr angesetzt.
- EÜR und Steuerprognose: Die AfA des Jahres fließt in den Überschuss und in die Gewinnschätzung ein.
- EÜR: Ausgaben, die nach Betrag und Datum zu einer Anlage passen, werden als möglicher Anlagenkauf gemeldet und lassen sich mit der Anlage verknüpfen. Eine verknüpfte Kaufbuchung zählt nur noch über die AfA; abziehbare Vorsteuer bleibt Betriebsausgabe im Zahlungsjahr. So wird ein Kauf nicht doppelt abgezogen.
- Steuerprognose: Die Betriebsart aus den Firmendaten wird berücksichtigt. Widerspruch zum Tätigkeitsprofil wird gemeldet, gemeinnützige Organisationen werden nicht als Einzelunternehmer geschätzt, Land- und Forstwirtschaft ohne Gewerbesteuer und mit Hinweis, „Sonstige“ mit Hinweis. Ein Hebesatz unter 200 % wird auf den Mindesthebesatz angehoben.
- EÜR-PDF: Betriebsart und Rechtsform stehen mit deutschem Namen statt Kürzel.
- EÜR-Assistent: Wird eine Buchung nach dem Zuordnen gelöscht oder storniert, ist der Kontoumsatz wieder offen und der Beleg wieder frei. Vorher blieb der Umsatz als erledigt markiert und der Beleg war nicht mehr wählbar.
- EÜR: Neue Hinweise „Kontoauszug“ (offene und wieder geöffnete Umsätze) und „Belege ohne EÜR-Buchung“ mit Direktbuchung aus dem Beleg. Die Kachel heißt „Kontoauszug“, sobald einer eingelesen wurde, und öffnet die Umsätze.
- Belegauswahl in der EÜR und im Assistenten zeigt Belegdatum und Belegnummer; gleichnamige Belege sind unterscheidbar. Der Assistent zeigt in Schritt 1 bis zu 300 statt 15 Umsätze und in Schritt 3 Sprungziele zu offenen oder allen Umsätzen.
- Belegerkennung: Englische Rechnungen (häufig bei Software-Diensten) liefern jetzt Belegdatum („March 3, 2026“, „Date of issue“, „Issued“) und Belegnummer („Invoice #…“, „Receipt number“). Fälligkeits- und Zahlungsdaten („Date due“, „Date paid“) zählen nicht als Belegdatum. Bei Daten mit Schrägstrich entscheidet eine Zahl über 12 über die Reihenfolge; sind beide Zahlen bis 12 (03/04/2026), gilt das eingestellte Datumsformat der Firma, und die Erkennung weist darauf hin. Belege ohne erkannten Betrag erscheinen in der EÜR mit Hinweis „Prüfen“, statt unsichtbar zu bleiben.
- Beleg buchen: Eine Verknüpfung mit einer stornierten Buchung blockiert den Beleg nicht mehr.
- Tabellen: Fixkosten und Anlagenverzeichnis lassen sich wie die übrigen Listen über die Spaltenköpfe sortieren; ohne Klick bleibt die bisherige Reihenfolge. Die Auftragsliste lässt bei Tablet-Breite mehr Platz für den Auftragstitel. Gekürzte Texte in Aufträgen, Belegen, Positionen und Auswertungen zeigen den vollen Wortlaut als Tooltip.
- Demo: Die Prognose meldet, wenn Betriebsart des Demo-Unternehmens und Tätigkeitsprofil nicht zusammenpassen.

## v1.0.0-beta.1.7 – Einnahmequellen, Belege und Darstellung (4. Dezember 2026)

- Neu: Einnahmequellen lassen sich unter Einstellungen → Steuern anlegen und umbenennen. In der EÜR lässt sich eine Einnahme optional einer Quelle zuordnen.
- EÜR-Assistent: Filter und Sortierung bleiben beim Verlassen erhalten. Mehrere markierte Umsätze lassen sich gesammelt zuordnen.
- EÜR: Export-Menü für Steuerberater (CSV, JSON, PDF).
- Belege: Kategorie für mehrere ausgewählte Belege gesammelt setzen.
- OCR: Zahlungsziele werden nicht mehr als Belegdatum oder Belegnummer erkannt. Tankstellen und Parkgebühren gelten nicht mehr als Fahrzeugkosten; Hosting und Webspace werden der Kategorie Software zugeordnet.
- Darstellung: Akzentfarben müssen auf hellem und dunklem Hintergrund ausreichend lesbar sein; sehr dunkle Akzentfarben werden abgelehnt. Der dunkle Modus ist etwas heller abgestimmt.
- Firmendaten: Demo-Unternehmen mit vollständigen Pflichtangaben (Betriebsart, Rechtsform). Das Speichern der Darstellung springt dadurch nicht mehr zu den Firmendaten.
- EÜR: Der Überschuss bei Regelbesteuerung ist netto (Einnahmen netto minus Ausgaben netto, abzüglich gezahlter und zuzüglich erstatteter Umsatzsteuer). Vereinnahmte Umsatzsteuer und Vorsteuer fließen nicht mehr in den Überschuss ein. Kleinunternehmer rechnen weiter brutto.
- EÜR: Die Buchungstabelle lässt sich nach Spalten sortieren, wie in den anderen Listen der App. Der Export „Monatsübersicht“ (CSV oder PDF) enthält nur die Monatsübersicht.
- Import: Ist neben dem Belegdatum eine Valuta- oder Buchungstagsspalte vorhanden, wird das Zahlungsdatum daraus übernommen und nicht mehr aus dem Belegdatum.

## v1.0.0-beta.1.6 – EÜR-Zuordnung und Auswertung (3. Dezember 2026)

- EÜR-Assistent: Bestätigte Belege lassen sich Kontoumsätzen zuordnen, ohne eine zweite Ausgabe anzulegen. Mehrdeutige Vorschläge werden nicht gesammelt gebucht; Überzahlungen bleiben zur Prüfung offen.
- Kontoauszüge: Überschneidungen beim gleichzeitigen Einlesen werden erkannt. Bei unklarer Kontozuordnung ist eine Prüfung erforderlich.
- Auswertung: Ungeklärte USt-Angaben werden nicht still ergänzt. Die Aufstellung kennzeichnet betroffene Beträge als vorläufig; Steuerangaben zu Rechnungszahlungen lassen sich ergänzen.
- Steuerberater-Exporte enthalten weitere USt- und Belegangaben. Gebuchte Jahre bleiben in der Jahresauswahl erreichbar.
- Steuerpflichtige Gegenbuchungen sind bis zu einer fachgerechten Umsetzung gesperrt; stattdessen Buchung stornieren und bei Bedarf neu erfassen.

## v1.0.0-beta.1.5 – EÜR starten und überarbeitete Belege (3. Dezember 2026)

- Neu: EÜR → „EÜR starten“ führt in drei Schritten durch den Jahresbeginn. Kontoauszug oder Tabelle (Excel, CSV, TSV, JSON) einlesen, Umsätze Rechnungen und Belegen zuordnen, prüfen und abschließen. Sichere Vorschläge lassen sich gesammelt buchen, bereits gebuchte Umsätze werden erkannt. Umsätze lassen sich nach Datum, Name, gruppiert nach Name oder nach Betrag sortieren. Ein angefangener Stand bleibt als Entwurf in der Seitenleiste und kann dort fortgesetzt werden.
- EÜR: Schnellkacheln oben auf der Seite (EÜR starten, Buchung erfassen, Beleg hochladen, Rechnungszahlung, Pauschale).
- Belege: Mehrere Belege lassen sich gesammelt löschen (mit Rückfrage). Die EÜR-Buchung aus einem Beleg kennt Zahlungsdatum und Vorsteuerabzug und zeigt bei abweichender Steuer den erwarteten Betrag an. Der Prüfdialog ist überarbeitet.
- E-Rechnung: Der Detaildialog eingehender E-Rechnungen ist überarbeitet.
- EÜR-Buchungen: Netto und Steuer werden centgenau geprüft. Ein Cent Rundungsdifferenz scheitert nicht mehr an Gleitkommafehlern.
- Oberfläche: Steuern, Umsatzsteuer und Dialoge im hellen und dunklen Modus vereinheitlicht, Hinweisfelder und Tooltips überarbeitet.

## v1.0.0-beta.1.4 – Bankimport (3. Dezember 2026)

- Stripe-Import: Exporte ohne Erstattungen werden nicht mehr als ungültig abgelehnt.
- Bankimport: Kontoauszüge von Sparkasse und Volksbank werden automatisch richtig zugeordnet (Gegenpartei als Kunde, Umsatz als Betrag, Soll/Haben als Art). Zahlungen werden der passenden Rechnung zugeordnet.
- Bankimport: Bei Regelbesteuerung muss für Zeilen ohne Steuersatz eine Spalte oder ein fester Satz gewählt werden. Bisher wurde still mit 0 % gebucht. Kleinunternehmer buchen weiter mit 0 %.
- Bankimport: Vorgemerkte Umsätze, Privatentnahmen/-einlagen und Umbuchungen werden nicht als Betriebseinnahme oder -ausgabe gebucht. Stripe-Auszahlungen zählen nicht doppelt zum Stripe-Import.
- Stripe-Import: Nach „Rückgängig“ lässt sich dieselbe Zahlung erneut importieren, etwa mit korrigiertem Steuersatz.
- Import: Die Stripe-Vorschau zeigt die richtigen Zeilennummern. Gleichzeitige Übernahmen buchen nicht doppelt. Für Kontoauszüge wird „Einnahmen und Ausgaben“ als Ziel vorgeschlagen.
- Datenbank: Migration 071 (Zahlungsreferenz nur unter aktiven Buchungen eindeutig). Vor dem Update ein Backup anlegen.

## v1.0.0-beta.1.3 – Zahlungsdienstleister-Import (3. Dezember 2026)

- Neu: EÜR → „Zahlungsdienstleister importieren“ liest den Stripe-Zahlungsexport (CSV) mit Vorschau. Pro Zahlung entstehen eine Einnahme und eine getrennte Gebührenausgabe; wiederholte Importe erkennen bereits übernommene Zahlungen. Erstattungen, Fremdwährungen und Rechnungsbezüge werden nicht automatisch übernommen.
- Datenbank: Migration 070 (eindeutige Zahlungsreferenz je Workspace). Vor dem Update ein Backup anlegen.

## v1.0.0-beta.1.2 – Import, Belegerkennung und EÜR-Ausgabe (3. Dezember 2026)

- Neu: Im Import-Assistenten lassen sich fehlende Namen in der Vorschau direkt nachtragen. Nachgetragene Werte gelten erst nach „Neu prüfen“ und sind noch nicht geprüft.
- Import: Rechnungen mit Empfänger-KdNr und Gesamtbetrag Brutto/Netto werden erkannt.
- Belege: OCR-Netto und -Steuer werden nur übernommen, wenn die Summe zum Bruttobetrag passt. Sonst wird aus Brutto und Steuersatz neu berechnet.
- Belege: Beträge kommen aus Summen- und Steuertabelle mit Plausibilitätsprüfung. Die Belegnummer wird nie als Betrag gelesen.
- Belege: Die Belegseite zeigt Tabellen mit Plausibilitätsstatus. Der Prüfdialog markiert unstimmige Werte.
- EÜR: Bei Kleinunternehmern wird ohne Steuer ausgewiesen, der Steuersatz entfällt.

## v1.0.0-beta.1.1 – Fachapp ohne Control Plane, EÜR-Prognose, XRechnung (2. Dezember 2026)

- Neu: Support-Tickets laufen in der Fachapp selbst. Anfragen zeigen den betroffenen Bereich, im Kontomenü gibt es einen direkten Zugang.
- Neu: Registrierung und Beta-Anfragen in der Fachapp. Einladungslink per E-Mail, Bestätigungsmail an Interessenten, Warteliste. Die Anfragen lassen sich im BP-Dashboard bearbeiten (Schnittstelle `bp-dashboard/v1`).
- Neu: Kennzahlen, Workspace-Anlage und Mitteilungen in der Fachapp (über `bp-dashboard/v1`).
- Neu: EÜR-Prognose mit tatsächlichen, automatischen und geplanten Anteilen. Automatische Fixkosten bei Regelbesteuerung netto, bei Kleinunternehmern brutto. Allgemeine Pauschalen, Einkommensteuer-Bereich.
- Neu: Beta-Preis und Empfehlungslink in „Tarif & Abrechnung“.
- XRechnung: Zahlungshinweise werden immer ausgegeben (BG-16, BR-DE-1). Die Prüfung läuft in der CI und lokal über dasselbe Prüfskript.
- Betrieb: tägliche Instanz-Backups mit Rotation, Begrenzung der Workspace-Kapazität (`REGISTRATION_MAX_WORKSPACES`), dokumentierte OCR-Grenzen und Frontend-Update für Produktion mit Rückfall.
- Datenbank: Migrationen 065 bis 069 (EÜR-Pauschalen, Einkommensteuer-Posten, Tickets, Registrierung und Beta-Anfragen, Dashboard-Betrieb). Vor dem Update ein Backup anlegen.
- Bekannt: Das BP-Dashboard braucht noch Anpassungen (Admin-Schlüssel bei Ticket-Antworten, Kennzahlen-Quelle). Die Prod-Mitteilung zu dieser Version fehlt noch.

## v1.0.0-beta.1 – Sicherheit und Beta-Vorbereitung (28. November 2026)

- Sicherheit: Anmeldedrosselung, strengere Prüfung von Kontomails und Dateitypen, abgesicherter Mailversand (Ziele, Anhänge, 60 Mails je Stunde und Workspace).
- Dashboard: privater Listener `bp-dashboard/v1` in der Fachapp (nur lokal erreichbar).
- Registrierung: Formular der Website für Einladungscode und Warteliste, überarbeiteter Neukundenweg.
- XRechnung in der CI mit gepinntem KoSIT-Validator. Fixkosten-Prüfungen unabhängig vom Kalendertag. Datenbanksitzungen in UTC.

## v0.9.14b – Konto, Tarif und Registrierung in der App (13. November 2026)

- Neu: „Konto erstellen“ auf der Anmeldeseite gehosteter Instanzen. Nach der
  Bestätigung der E-Mail-Adresse und gegebenenfalls der Zahlung entsteht der
  Arbeitsbereich automatisch; das Passwort wird einmal in der App gesetzt.
- Neu: Einstellungen → „Tarif & Abrechnung“ für den Eigentümer des
  Arbeitsbereichs: aktueller Tarif, Tarif buchen, Zahlungsart und Rechnungen
  über den Zahlungsanbieter, Zahlungsverlauf und Rechnungsanschrift. Der
  Menüpunkt „Tarif“ führt dorthin.
- Ein gesperrter Arbeitsbereich kann Zahlung und Rechnungsanschrift weiter
  bearbeiten, damit sich eine Sperre wegen offener Zahlung beheben lässt.
- Bei angebundener Kontoverwaltung ist die eigene Registrierung der App nur
  noch per Einladung möglich. Selbst gehostete Installationen ohne
  Kontoverwaltung bleiben unverändert.
- Hilfe: neue Artikel zum Erstellen eines Kontos und zu Tarif und Abrechnung.

## v0.9.13b – Angebot in Auftrag, Mahngebühren und Verzugszinsen, Hilfe (13. November 2026)

- Neu: Versendete und akzeptierte Angebote lassen sich in einen Auftrag
  umwandeln. Der Auftrag übernimmt Kunde und Positionen und zeigt die
  Angebotsnummer als Herkunft. Wird er abgerechnet, gilt das Angebot als
  abgerechnet. Der direkte Weg vom Angebot zur Rechnung bleibt.
- Neu: Hilfe & Support mit Suche, zehn Themenbereichen und 73 Artikeln,
  erreichbar über das Kontomenü. Die Support-Anfragen liegen dahinter.
- Mahnwesen: Neue Workspaces starten mit Mahngebühren von 0,00 €, 2,50 € und
  5,00 €. Verzugszinsen lassen sich einschalten (Basiszinssatz pflegbar,
  Aufschlag 5 Prozentpunkte bei Personen, 9 bei Organisationen). Mahndialog,
  Liste, PDF und E-Mail zeigen dieselbe Aufstellung aus offenem Betrag,
  Gebühren, Zinsen und Gesamtforderung. Die Stufen heißen überall 1., 2. und
  3. Mahnung. Bestehende Workspaces behalten ihre Werte.
- Die Mahn-Einstellungen sind über Einstellungen → Rechnungen und über die
  Einstellungssuche erreichbar.
- EÜR: Zahlungen auf Rechnungen laufen unter „Betriebseinnahmen (Rechnungen)“;
  bestehende automatisch erzeugte Buchungen werden umgestellt. Regelbesteuerer
  sehen Einnahmen und Ausgaben netto mit Umsatzsteuer und Vorsteuer als eigene
  Zeilen, Kleinunternehmer Ausgaben brutto. Der Gewinn ändert sich nicht.
- Leistungsdatum: Bei einer Rechnung aus Aufträgen wird es aus dem
  Ausführungstag vorbelegt (bei mehreren Tagen der späteste) und ist im Dialog
  änderbar.
- Behoben: Rechnungen aus Aufträgen und im Formular oder Kalender gesetzte
  Auftragstage wurden östlich von UTC mit dem Vortag gespeichert. Bereits
  gespeicherte Daten werden nicht korrigiert.
- Behoben in der Demo: Wiederkehrende Rechnungen hatten den Status
  „Unbekannt“; die Fälligkeit bei Angebot zu Rechnung lag einen Tag zu früh.
- Angebotseditor: Die Ersparnis in Prozent rechnet mit dem richtigen Nenner
  und zeigt ein Komma.
- Datenübernahme und Ersteinrichtung: Zähler und Filter stimmen überein,
  doppelte Rechnungsnummern werden je Zeile gemeldet, das Protokoll steht in
  der Vergangenheit, Schritt 5 erkennt einen abgeschlossenen Umzug, eine alte
  Fehlermeldung verschwindet beim nächsten Versuch.
- Bedienung: Dialoge führen den Fokus hinein und zurück, die mobile Navigation
  ist per Tastatur bedienbar, die Kopfzeile läuft zwischen 768 und 1440 px
  nicht mehr über.
- Datenbank: Migrationen 062 (Herkunft des Auftrags), 063 (Verzugszinsen) und
  064 (EÜR-Kategorie).

## v0.9.12b – Berechtigungen, Schutz vor Datenverlust und klare Fehlermeldungen (10. November 2026)

- Sicherheit: Die Rechteprüfung für Firmeneinstellungen, Sicherungen und die
  E-Mail-Verwaltung lässt sich nicht mehr durch gemischte Groß- und
  Kleinschreibung im Pfad umgehen.
- Konten ohne Schreibrecht sehen Anlege-, Bearbeiten-, Lösch- und
  Versandaktionen für Aufträge, Angebote, Rechnungen, Mahnungen, Gutschriften,
  wiederkehrende Rechnungen und Anlagen nur noch gesperrt.
- Überfällige Rechnungen werden nur von Konten mit Schreibrecht automatisch
  markiert. Parallele Läufe schreiben dieselben Rechnungen nicht mehr doppelt.
- Angebote lassen sich nicht mehr doppelt speichern.
- Dialoge und Editoren fragen vor dem Verwerfen ungespeicherter Eingaben nach,
  auch beim Wechsel des Menüpunkts.
- Ein Lesezeichen auf ein gelöschtes oder umgewandeltes Angebot öffnet kein
  leeres Formular mehr, sondern führt zur Angebotsliste.
- Abgerechnete Aufträge lassen sich in der Demo wie auf dem Server nicht mehr
  bearbeiten oder löschen.
- Fehlgeschlagene Aktionen melden den Fehler mit der Servermeldung, statt still
  zu scheitern. Ein Ladefehler bei Mahnungen erscheint als Fehler und nicht als
  leere Liste.
- Versand einer Rechnung per E-Mail: Scheitert nur das Setzen des Status
  „versendet“, wird die Mail nicht erneut verschickt; die Meldung nennt das
  Problem. Der Dateidownload markiert nur noch Entwürfe als versendet.
- Fixkosten: Ein unbekannter Status wird abgelehnt. Ohne Angabe gilt „aktiv“;
  ein Update ohne Status überschreibt einen pausierten oder beendeten Eintrag nicht.

- Fixkostenvorlagen mit bestätigter oder übersprungener Historie werden beim
  Entfernen archiviert. Künftige Läufe werden entfernt; offene bereits fällige
  Läufe müssen zuerst gebucht oder übersprungen werden.
- Der Fixkostendialog zeigt den Umsatzsteuersatz direkt bei den Grunddaten und
  bündelt weitere Angaben unter einem aufklappbaren Abschnitt.
- EÜR-Prognosen lassen sich unabhängig von Ist-Buchungen erfassen, bearbeiten
  und löschen. Sie werden getrennt ausgewiesen und fließen nicht in Exporte,
  USt-Auswertungen oder Steuerberechnungen ein.
- EÜR-Buchungszeilen wurden in Tabellen- und Mobilansicht verdichtet.
- Pauschalen haben eine Art mit Rechenweg: zeitanteilig (Jahresbetrag auf
  Monate verteilt, Restcent im letzten Monat), pro Einheit (z. B. Tage,
  Kilometer, Verpflegungsstufen mit eigenem Satz und optionalen Jahresgrenzen)
  oder einmalig. Gesetzliche Werte werden weiterhin nicht vorgegeben.
- Prüfhinweise erkennen doppelt erfasste Pauschalen, Homeoffice neben
  Arbeitszimmer, überschrittene eigene Grenzen und private Posten in der EÜR.
- Posten nur für die Einkommensteuererklärung werden getrennt geführt und
  zählen nicht zur EÜR.
- Die EÜR-Prognose trennt Ist, automatisch (künftige Fixkosten, offene
  Pauschalmonate, optionale Einnahmen-Hochrechnung) und manuell geplant; die
  Monatsübersicht kann Werte inklusive Prognose mit Jahressumme zeigen.

## v0.9.11b – Vorlagen, Dokumente und verlässliche Auswertungen (23. Oktober 2026)

- Ein gemeinsames PDF-Design mit fünf Layouts, Farbe, Schrift und Optionen
  gilt für Rechnungen, Angebote, Bestätigungen und Mahnungen. Die Vorschau
  verwendet denselben Renderer wie die PDF-Ausgabe.
- Designänderungen werden seriell auf dem aktuellen Firmenstand gespeichert.
  Textänderungen und das Wiederherstellen der Standardtexte wirken auch bei
  älteren Vorlagen mit eigenen Texten; ein späterer Autosave setzt sie nicht zurück.
- Verzögerte Firmenspeicherungen werden bei Sitzungs- und Workspace-Wechseln
  gesperrt und zusätzlich serverseitig dem erwarteten Benutzer und Workspace zugeordnet.
- Lange Tabellenpositionen, Zahlungsbedingungen, Bankfelder und Signaturtexte
  umbrechen vor dem PDF-Fuß. Tabellenköpfe erscheinen auf Fortsetzungsseiten erneut.
- Firmenlogos werden für Vorschau und PDF gemeinsam in PNG umgewandelt,
  einschließlich im Browser lesbarer SVG- und WebP-Logos.
- Das Rechnungsjournal wechselt Jahr und Standardzeitraum gemeinsam. Veraltete
  Antworten dürfen neue Filter, CSV-Daten oder Ladezustände nicht überschreiben.
- Wiederkehrende Rechnungen und Anlagen zeigen die konfigurierte Firmenwährung.
  Belege erlauben frei eingegebene dreistellige Währungscodes und speichern
  einen fehlenden Wert einheitlich als EUR.
- Kalenderhinweise sind per Touch und Tastatur erreichbar. Angebotstabellen
  wechseln bei schmaler Inhaltsbreite auf Karten; die mobile Aktionsleiste kann schrumpfen.
- Zahlreiche Dialoge, Listen, EÜR- und Steueransichten wurden vereinheitlicht und verdichtet.
- Sicherheitspatches: Vite 8.3.5, DOMPurify 3.4.17 und CSS-Parser 7.1.7.
  Tailwind bleibt auf Version 3; ein Kompatibilitätstest deckt den Parser-Override ab.
- Weiterhin Beta: keine v1 und keine öffentliche SaaS-Freigabe. Die manuellen
  Abnahmen in `docs/manual-release-checklist.md` bleiben gesondert offen.

## v0.9.10b – EÜR-Erfassung und Oberfläche

- Ausgaben lassen sich mit einem Beleg verknüpfen. Die Auswahl zeigt die noch
  offenen Belege und füllt Beschreibung, Betrag, MwSt.-Satz und Belegdatum
  vor.
- Der Dialog „Ausgabe erfassen“ ist schlanker: ohne Abschnittsboxen und
  Untertitel, Felder ab 640 px nebeneinander, Art und Buchungsart entfallen.
- Die EÜR-Monatsübersicht und die Buchungen sind auf Smartphone und Tablet
  kompakter. Die Tabelle erscheint erst ab 1280 px.
- Die Spalten der EÜR-Buchungstabelle sind neu verteilt, damit Kategorien
  nicht mehr abgeschnitten werden.
- Hinweis „Zahlung nachtragen“ listet alle betroffenen Rechnungen mit eigenem
  Button und dem fehlenden Betrag.
- Fällige Fixkosten: Datum, Bezahlt-Button und Überspringen liegen in einer
  Reihe und brechen auf schmalen Geräten sauber um.
- Listen für Rechnungen, Angebote, Gutschriften, Kunden, Aufträge, Vorlagen,
  Auswertungen und Umsatzsteuer: flachere Zeilen und passendere Spaltenbreiten.
- Einstellungen: Auf dem Smartphone sind alle Bereiche als Auswahl sichtbar,
  statt eines Auswahlfelds. Die Suchfelder haben den gleichen Radius.

## v0.9.9b – Konsolidierung der Beta-Linie

- Pflichtfelder der Firmendaten werden serverseitig und in der Oberfläche
  geprüft. Fehlende Angaben werden direkt am Feld markiert.
- Auftragsformular sperrt Buttons während des Speicherns und übernimmt
  wiederkehrende Regeln einheitlich.
- Die EÜR-Pauschalen sind überarbeitet; Dokumentvorschau und Restbetrag
  berücksichtigen den bearbeiteten Eintrag.
- Die Steuerübersicht zeigt den noch aufzubringenden Betrag für Steuern und
  Sozialbeiträge als Jahresbedarf abzüglich erfasster Zahlungen.
- Der E-Mail-Bereich übernimmt die Fixes aus v0.9.7 für Tab-Beschriftung und
  Überschrift.
- Das Release bleibt eine Beta. Die offene manuelle Abnahme steht in
  `docs/manual-release-checklist.md`.

## v0.9.8b – Angebote, EÜR und verlässliche Datenübernahme

- Angebote können im Demo-Modus als versendet markiert werden. Demo-Versand
  bleibt ausdrücklich simuliert und verschickt keine E-Mail.
- EÜR-Zahlungen, stornierte Buchungen und Änderungshistorien werden
  nachvollziehbarer dargestellt. Legacy-Rechnungszahlungen lassen sich mit
  Zahlungsdatum korrekt übernehmen.
- Eingaben für Firmendaten werden auf gültige Formate geprüft. Importe weisen
  Teilzahlungen ohne Zahlungsdatum zurück, damit offene Beträge korrekt
  berechnet bleiben.
- Auftragsstatus, Rechnungszahlungen, Steuerübersicht und Kennzahlen wurden
  korrigiert und durch Regressionstests ergänzt.
- Das Release bleibt eine Beta für Tests und Feedback; siehe die offenen
  manuellen Prüfungen in `docs/manual-release-checklist.md`.

## v0.9.7b – EÜR-Buchungen, Übersicht und Einstellungen

- Rechnungszahlungen in der EÜR übernehmen standardmäßig den noch offenen
  Rechnungsbetrag, einschließlich Zahlungen aus anderen EÜR-Jahren. Ein
  kleinerer Betrag erfasst weiterhin eine Teilzahlung; Beschriftung und
  Hinweise erklären den Unterschied.
- EÜR-Monatsdurchschnitt und bisherige Berechnung zeigen ihre Zeiträume an
  einer Info-Schaltfläche. Die Ausgabenaktion und PDF-Vorschau sind kompakter.
- Das Anpassungssymbol im Dashboard öffnet ein kleines Menü zum bestehenden
  Kachel-Editor.
- Einstellungen enthalten weniger redundante Beschreibungen. SMTP-Server,
  Port und Verschlüsselung lassen sich ohne feste Anbieterauswahl eintragen.

## v0.9.7 – EÜR-Jahreszuordnung, Steuerprognose und Datenübernahme

- EÜR-Buchungen lassen sich in der Steuerprognose dem erfassten Steuerjahr
  zuordnen. Überjährige Buchungen erscheinen im passenden Abschlussmonat statt
  im Zahlungsjahr; USt-Zahlungen und Erstattungen werden nach Steuerjahr
  berücksichtigt.
- Arbeitstage können gesammelt für tatsächlich geleistete Tage erfasst werden.
  Die Berechnung der EÜR-Tagespauschale berücksichtigt Zeitraum, übliche
  Wochentage, Urlaub und weitere freie Tage.
- Rechnungen und Kurszuordnungen aus der Datenübernahme werden als Importlauf
  protokolliert und können mit Schutz vor späteren Änderungen rückgängig gemacht
  werden. Eine Wiederherstellung setzt überholten Importfortschritt zurück.
- Restore und Import-Rücknahme verwenden eine einheitliche Sperrreihenfolge,
  damit parallele Vorgänge nicht durch einen Datenbank-Deadlock abbrechen.
- Steuerübersicht, EÜR-Ansichten, Kalender und Demo-Daten wurden ergänzt und
  für kleinere Ansichten angepasst.

## v0.9.6 – EÜR-Pauschalen, Einstellungen und Mailversand

- Pauschalen lassen sich in der EÜR mit frei recherchierten Jahreswerten und
  Quellen erfassen. Arbeitstage werden unabhängig von Kalenderterminen
  gespeichert; weitere Pauschalen können mit eigener Bezeichnung,
  Berechnungsgrundlage und Betrag eingetragen werden. SoloOffice gibt keine
  gesetzlichen Pauschalbeträge vor.
- Die EÜR bietet Monatsfilter und Monatsdurchschnitte sowie eine verbesserte
  Tabellenansicht für unterschiedliche Bildschirmbreiten.
- Einstellungen wurden in Bereiche mit Suche, Navigation und Schutz vor dem
  Verlust ungespeicherter Änderungen gegliedert. Das Steuerprofil führt in
  übersichtlichen Schritten durch seine Angaben.
- Mailverwaltung unterstützt eigene SMTP-Einstellungen und Kundenkopien beim
  Versand. Versanddialoge und zugehörige Prüfungen wurden ergänzt.
- Plattformübersicht und Workspace-Einblicke wurden erweitert. Demo-Updates
  prüfen den Containerzustand vor dem Wechsel.

## v0.9.3 – Rechnungen, Importe und Hintergrundaufgaben

- Rückwirkende Rechnungen können erstellt und mit einer eigenen Rechnungsnummer
  versehen werden. Bereits abgerechnete Einheiten werden vor dem Öffnen des
  Rechnungsdialogs aus einer veralteten Auswahl entfernt.
- Zahlungseingänge können als eigener Import mit Rechnungsnummer,
  Zahlungsdatum, Betrag und optionaler Import-ID übernommen werden. Die
  Zuordnung prüft Rechnungsbezug, offene Beträge und Dubletten und aktualisiert
  verknüpfte Rechnungsstatus transaktionssicher.
- Zahlungseingänge lassen sich für eine Mehrfachauswahl in einer gebündelten,
  atomaren Serveraktion erfassen. Ein gemeinsames Zahlungsdatum oder das
  Erstelldatum der jeweiligen Rechnung kann verwendet werden; Entwürfe und
  bereits bezahlte Rechnungen werden übersprungen.
- Das Dashboard berücksichtigt Zahlungsbuchungen mit ihrem Zahlungsdatum,
  bietet eine Jahresauswahl und kann offene Rechnungsbeträge zusätzlich
  einbeziehen. Entwürfe und nicht bestätigte Aufträge werden ausgeschlossen.
- Der Zahlungsdialog ist für breite und schmale Ansichten angepasst. Die
  aktive Auswahl des Zahlungsdatums bleibt sichtbar und Datumsfelder sowie
  Kalender laufen nicht mehr über.
- Große Rechnungsläufe laufen nach dem Schließen des Dialogs im Hintergrund,
  zeigen ihren Fortschritt in der Hinweisglocke und takten die einzelnen
  Entwürfe, damit unnötige API-Anfragen kein Rate-Limit auslösen.
- Massenänderungen von Rechnungsstatus werden atomar verarbeitet. Bei größeren
  Auswahlen wird die Aktion bestätigt; Fortschritt und Abschluss erscheinen in
  der Hinweisglocke. Die Glocke öffnet sich beim Start kurz automatisch und
  bestätigt den Abschluss mit einer bewegungsreduzierten Animation.
- Die Rechnungsübersicht ist auf höchstens 50 Rechnungen pro Seite begrenzt.
  Rechnungsart, Bulk-Download und Bestätigungsdialoge sind kompakter und auch
  im Dunkelmodus lesbar. Zählertexte verwenden korrekte Singular- und
  Pluralformen.
- Der Importassistent bietet eine fachbezogene Feldzuordnung mit Vorschau und
  nutzt eine zurückhaltende, workspace-farbige Darstellung.
- Die optionale USt-IdNr. sowie das Zahlungsdatum im Rechnungs-Export werden
  unterstützt. Die Ersteinrichtung startet ohne vorausgewähltes Steuerprofil.
- Firmendaten verwenden eindeutige Browser-Autofill-Zuordnungen. Einstellungen
  und relevante Import- sowie Mitteilungsansichten wurden übersichtlicher
  angeordnet.
- Der Gesamtupdate-Ablauf unterstützt `--staging` und überträgt nach dem Push
  denselben Commit zur Staging-Instanz, inklusive Backup, Docker-Build und
  technischer Prüfung. Die Betriebsunterlagen dokumentieren die Auslastung
  großer Rechnungsläufe und den nächsten sinnvollen Skalierungsschritt.

## v0.9.5 – Geführte Datenübernahme und Workspace-Verwaltung

- Die Datenübernahme führt durch erkannte Kategorien und passende Importzeilen.
  Eine Komplettvorlage deckt Kunden und Rechnungen ab; Vorlagen erläutern
  Pflichtangaben, Formate und Beispiele. Schritte lassen sich überspringen,
  wieder aufnehmen und innerhalb ihrer Voraussetzungen neu ordnen.
- Importabhängigkeiten berücksichtigen Kunden, Vorlagen, Rechnungen, Zahlungen
  und EÜR. Vorschau und Freigabe beziehen sich auf die tatsächlich importierbaren
  Zeilen; neue Kundenvorschläge können nachfolgende Rechnungsimporte vorbereiten.
- Workspace-Reset kann Firmeneinstellungen und Umzugsstatus getrennt behandeln.
  Der Standard-Reset entfernt auch Kategorien, Sitzung und Stichtag; Rechte,
  Bestätigungen und Demo-Modus folgen demselben Umfang.
- Übernommene Rechnungen können als deutlich gekennzeichnete Kopie im aktuellen
  Layout neu gedruckt werden. Gespeicherte Nummer, Datum, Summen sowie Firmen-
  und Empfängerdaten bleiben erhalten; das Original bleibt verfügbar.
- Die Ersteinrichtung führt nach Abschluss direkt zur Datenübernahme und kann
  einen begonnenen Ablauf fortsetzen. Einstellungen-Tabs bleiben in der URL
  erhalten; die Datenübernahme nutzt dieselbe Inhaltsbreite wie Einstellungen.
- Mobile Suche, Hinweisglocke und Overlay-Scrollverhalten wurden verbessert.
  Eine persönliche Einstellung berücksichtigt reduzierte Animationen.
- Abhängigkeiten und CI wurden gehärtet: Nodemailer wurde aktualisiert, eine
  Sicherheitskorrektur für braces wird direkt eingebunden und vor der
  Installation in CI bereitgestellt. Migrations-, RLS-, Import-, Reset- und
  Neudruckregressionen ergänzen die automatisierten Prüfungen.

## v0.9.4 – Datenübernahme und Plattformwechsel

- Neue Seite **Datenübernahme** (Einstellungen → E-Mail & Backup): geführte
  Reihenfolge für Kunden, Leistungen und Preise, Rechnungen (Altbestand),
  Einnahmen und Ausgaben, Zahlungseingänge sowie Aufträge/Kurse, jeweils mit
  herunterladbarer CSV-Vorlage und optionalem Stichtag des Umzugs.
- Jeder Import wird als Importlauf mit Protokoll gespeichert und kann bis zum
  Abschluss des Umzugs vollständig rückgängig gemacht werden. EÜR-Buchungen
  werden dabei storniert statt gelöscht; geänderte Stammdaten werden
  zurückgesetzt. Spätere Abhängigkeiten (z. B. neue Zahlungen) blockieren das
  Rückgängigmachen mit einer klaren Begründung.
- Einnahmen **und** Ausgaben lassen sich aus Tabellen übernehmen: Art per Spalte,
  festem Wert, Vorzeichen oder getrennten Einnahme-/Ausgabespalten; Betrag auch
  aus Menge × Einzelpreis. Einnahmen zu vorhandenen Rechnungen werden als deren
  Zahlung gebucht (Rechnungsnummer oder eindeutig über Kunde und Betrag), damit
  kein Geldeingang doppelt zählt. Eine Summenkontrolle je Monat hilft beim
  Abgleich mit der eigenen Tabelle.
- Einnahmen ohne Rechnung können einem Kunden zugeordnet werden und erscheinen
  in Übersicht, Auswertungen und Top-Kunden.
- **Übernommene Rechnungen** behalten Nummer, Datum und Zahlungsstand; offene
  Beträge bleiben offen. SoloOffice erzeugt für sie kein eigenes Dokument, das
  Original-PDF kann an der Rechnung hinterlegt werden.
- Import-Assistent: echte Excel-Dateien (.xlsx) ohne Umweg über CSV,
  automatische Erkennung von Windows-Zeichensatz, Kopfzeile, Summenzeilen,
  Zahlen- und Datumsformat je Spalte, feste Werte für ganze Spalten,
  Zuordnung eigener Werte (z. B. Kategorien), Option „Fehlende Kunden anlegen“,
  Wiedererkennung bereits importierter Dateien mit übernommener Zuordnung,
  vollständige Zeilenliste mit Filtern und Download der Hinweiszeilen.
- Kurs- und Auftragsimport legt auf Wunsch Serien an (wöchentlich, 14-tägig,
  monatlich) und erkennt bereits vorhandene Termine auch ohne Nummer.
- Korrekturen: Kunden-Aktualisierung per Import überschreibt keine nicht
  zugeordneten Felder mehr; „1.234“ wird als 1234 gelesen; Excel-Datumszahlen
  brechen den Import nicht mehr ab; größere Importdateien werden angenommen;
  Namensteile ordnen nur noch ganze Wörter zu; fremde Rechnungsnummern wie
  „R20250042“ verschieben den eigenen Nummernkreis nicht mehr; Kundennummern mit
  Buchstaben verhindern das Anlegen neuer Kunden nicht mehr.
- Ein Backup aus einem anderen Workspace (etwa von einer eigenen Installation)
  kann nach ausdrücklicher Bestätigung übernommen werden.
- Auswertungen und EÜR bieten zehn Jahre zur Auswahl.
- Der Abschluss aller offenen Importläufe berücksichtigt die Rechte für
  Stammdaten-Importe und ist für normale Datenbearbeiter gesperrt.

## v0.9.2b – E-Mail-Verwaltung zusammengeführt

- E-Mail-Benachrichtigungen sind jetzt als eigener Tab direkt in der
  E-Mail-Verwaltung erreichbar.
- Statistiken und E-Mail-Historie wurden in einem gemeinsamen Tab zusammengelegt;
  die Statistiken stehen dort über der Historie.
- Überflüssige Hinweisboxen in den Einstellungen wurden entfernt.

## v0.9.2 – Auftragsimport und Massenlöschung

- Importierte Aufträge erscheinen nach dem Import direkt in einer eigenen
  Dashboard-Übersicht. Die Anzeige ist unabhängig von der aktuellen
  Kalenderwoche und von einer hinterlegten Kursserie.
- Die Massenlöschung verarbeitet bis zu 1.000 ausgewählte Aufträge in einer
  atomaren Datenbanktransaktion. Abgerechnete oder mit Rechnungen verknüpfte
  Aufträge bleiben geschützt; verwaiste Wiederholungsserien werden bereinigt.
- Die Oberfläche nutzt für die Massenlöschung nur noch eine Batch-Anfrage und
  zeigt die konkrete Fehlermeldung des Servers an.

## v0.9.1 – Importe und Backup-Wiederherstellung

- Massenänderungen von Unterrichts-/Kursstatus werden als atomare Batch-Änderung
  verarbeitet und lösen dadurch bei großen Auswahlen keine Rate-Limit-Abmeldung
  mehr aus.
- Die Unterrichts-/Kursübersicht paginiert große Ergebnismengen mit 50 Zeilen
  pro Seite, damit auch umfangreiche Kursimporte flüssig dargestellt werden.
- Das Workspace-Feld bei der Registrierung ist gegen fehlerhaftes Browser-Autofill
  abgesichert, damit gespeicherte E-Mail-Adressen nicht als Workspace-Name
  eingesetzt werden.
- Der Importassistent zeigt für Kunden, Aufträge, Angebote, Positionsvorlagen,
  Stundensätze, Materialien und Ausgaben die gesuchten Quellspalten an. Eine
  fachbezogene automatische Zuordnung erkennt deutsche und englische
  Bezeichnungen, weist auf Mehrdeutigkeiten hin und lässt jede Zuordnung vor
  der Vorschau manuell korrigieren.
- JSON- und ZIP-Restores begrenzen auch ihre Kompatibilitätskorrekturen
  ausdrücklich auf den aktiven Workspace. Fehlende Rechnungspositionsnummern
  werden ohne doppelte Reihenfolge ergänzt.

## v0.9.0 – Support, System-E-Mails und Wiedervorlage

- Die Backup-Verwaltung erhält eine einheitliche responsive Oberfläche,
  lesbare eindeutige Backup-Bezeichnungen sowie Download- und Löschaktionen
  für JSON- und ZIP-Backups mit Bestätigungsabfrage. Die E-Mail-Verwaltung ist
  direkt in den Einstellungsbereich integriert und bietet dort weiterhin
  Historie, Statistiken, SMTP-Konfiguration und Test-E-Mail als Untertabs.
- Support-Bereich (`#support`, Kontomenü „Hilfe & Support“) im gehosteten
  Betrieb: Anfragen mit Kategorie stellen, eigene Tickets mit Verlauf sehen
  und antworten. Die Fachapp speichert keine Tickets, sondern leitet sie
  signiert an das Control Plane weiter (`backend/routes/support.js`,
  `backend/services/controlPlaneClient.js`, Env `CONTROL_PLANE_URL` mit
  Rückfall auf den Ursprung von `TELEMETRY_URL`). Ohne Control Plane bleibt
  der Bereich ausgeblendet; gesperrte Workspaces dürfen den Support erreichen.
- Systemmails (Bestätigung, Passwort-Reset, Workspace-Einladung, „Arbeitsbereich
  steht bereit“, Test-E-Mail) nutzen eine gemeinsame gestaltete Vorlage mit
  Text-Alternative (`backend/services/emailTemplates.js`).
- E-Mail-Benachrichtigungen je Benutzer und Workspace (Benutzerdaten →
  E-Mail-Benachrichtigungen, Migration 041): tägliche Zusammenfassung zu
  abgeschlossenen Aufträgen ohne Rechnung, nicht versendeten
  Rechnungsentwürfen (Wartezeit einstellbar) und überfälligen Rechnungen, mit
  Uhrzeit in der Zeitzone des Unternehmens, Vorschau und Sofortversand.
  Hintergrundlauf alle 15 Minuten mit Advisory-Lock
  (`backend/services/notificationDigest.js`). Im Demo-Modus vollständig
  simuliert, ohne Mailversand.

## v0.8.2 – Beta-Freigabe, PDF-Vorschau und Kundenseiten

- Die Kundenseite erhält eine aufgeräumte Übersicht ohne separaten Steckbrief:
  Firmenname, Organisation, Anschrift und Kontakt stehen zusammen in einem
  klareren Bereich.
- Rechnungen, Gutschriften, Angebote und Aufträge bleiben auf der Kundenseite
  vollständig kundenbezogen sichtbar. Die Übersicht zeigt stattdessen einen
  allgemeinen Verlauf, der mit dem neuesten Ereignis beginnt.
- Notizen können direkt in der Kundenseite bearbeitet werden. Beim Erstellen
  oder Abbrechen eines Dokuments aus dem Kundenkontext bleibt der Rückweg zur
  Kundenseite erhalten.
- Die PDF-Vorschau in Vorlagen wurde verbreitert. Doppelte Aktionsleisten
  entfallen; die PDF-Aktionen bleiben in der nativen PDF-Leiste.
- Die Demo-Kundenseiten verarbeiten Datumswerte aus dem Backend robust und
  bleiben dadurch auch bei ISO-Datumszeichenfolgen sichtbar.
- Die Projekt- und Backend-Version, Lockfiles und Release-Dokumentation werden
  auf `0.8.2` synchronisiert. Der Beta-Status und die noch offenen manuellen
  Abnahmeschritte sind im Projektordner dokumentiert.
- Rechnungen tragen ein optionales Leistungsdatum (§ 14 Abs. 4 Nr. 6 UStG);
  ohne Angabe gilt das Rechnungsdatum. Es erscheint in PDF, XRechnung und
  ZUGFeRD. Die Steuernummer wird in PDFs als solche beschriftet.
- Registrierung nur mit Bestätigung der Unternehmereigenschaft sowie von AGB
  und AVV; Anmeldeseite verlinkt Impressum und Datenschutz (konfigurierbar
  über `VITE_AGB_URL`, `VITE_AVV_URL`, `VITE_DATENSCHUTZ_URL`,
  `VITE_IMPRESSUM_URL`).
- Interne Control-Plane-Schnittstelle `/internal/control-plane` (AP-4.4):
  Workspaces anlegen, sperren und entsperren mit HMAC-Signatur, Zeitfenster,
  Idempotency-Key und Auditspur. Ein gesperrter Workspace bleibt lesbar und
  exportierbar, Schreibzugriffe antworten mit `403 WORKSPACE_SUSPENDED`.
  Beschreibung in `docs/control-plane-internal-api.md`.
- Optionaler Telemetrie-Hook zum Control Plane (standardmäßig aus): Browser →
  `/api/telemetry` → Backend-Relay mit Allowlist; im gehosteten Betrieb wird
  die Workspace-UUID mitgegeben. Beschreibung in `docs/telemetry.md`.
- Betrieb: `manage-instances.sh` lädt Compose-Overlays aus
  `COMPOSE_OVERLAY_FILES` (z. B. `docker-compose.saas.yml`, dessen
  Port-Direktive die Basisdatei jetzt per `!override` ersetzt); Produktbuilds
  zeigen in `index.html` keinen Demo-Titel mehr; Host-nginx-Vorlage der Demo
  mit HSTS.

## v0.8.1 – UI-Überarbeitung und Kundenverwaltung

- Die Oberfläche bekommt eine durchgehende Gestaltungsebene: Inter als selbst
  gehostete Schrift ohne externes CDN, neutrale statt blaustichiger Grautöne,
  Kanten über Rahmen statt Schlagschatten und ein neutral schwarzer
  Dunkelmodus. Die einstellbare Akzentfarbe bleibt erhalten, trägt aber nur
  noch Auswahlzustände, Links, Fokus und Diagramme; Primäraktionen tragen
  Tinte.
- Neue Kopfleiste über dem Inhalt mit Umschalter der Seitenleiste, globaler
  Suche, Hinweisen und Benutzermenü. Umschalter, Suche und Benutzerkonto sind
  aus der Seitenleiste dorthin umgezogen und nicht doppelt vorhanden. Die
  Hinweise werden aus dem Bestand abgeleitet: unvollständige Firmendaten,
  überfällige Rechnungen und nicht versendete Entwürfe.
- Die Seitenleiste ist in beschriftete Gruppen gegliedert und deutlich
  kompakter; aktive Haupt- und Unterpunkte sind eindeutig markiert. Tabellen
  und Navigationszeilen sind flacher, weil die globale Touch-Mindesthöhe von
  44 Pixeln jetzt nur noch auf Touch-Geräten greift.
- Beim Ziehen der Seitenleistenbreite folgt die Kante dem Zeiger statt mit
  Verzögerung zu animieren, und unterhalb der Schwelle rastet die Leiste beim
  Loslassen sauber in die Symbolbreite ein.
- Seitenüberschriften sind kleiner und stehen ohne Symbol und Untertitel in
  derselben Zeile wie die Seitenaktionen.
- Die Übersicht erhält ein einheitliches Kartenraster: Beträge stehen als
  große Kennzahl in Festbreitenziffern, der Status als eingefärbter Hinweis
  daneben. Neu sind eine Kennzahl für versendete, noch offene Rechnungen, ein
  Umsatzverlauf der letzten zwölf Monate als Flächendiagramm mit Kurzinfo und
  Vorjahresvergleich sowie eine Karte mit den umsatzstärksten Kunden. Termine,
  aktuelle Rechnungen und laufende Serien folgen demselben Aufbau; die Aktion
  „Alle anzeigen“ steht jeweils nur noch einmal im Kartenfuß. Das Diagramm
  kommt ohne zusätzliche Abhängigkeit aus und misst seine Breite am
  tatsächlich verfügbaren Platz.
- Self-Hosting-Updates erhalten einen automatischen Backup-, Build-, Health-,
  RLS-, Migrations- und Commit-Nachweis. `git archive` bettet den exakten
  Quellcommit ein; Frontend und Backend tragen ihn als OCI-Label. Das reguläre
  nginx-Frontend läuft ohne root und mit schreibgeschütztem Dateisystem,
  eigenem Healthcheck, sicheren Cache-Regeln und begrenzten Logs.
- Der einmalige Verbindungsneustart nach Entzug der PostgreSQL-Sonderrechte
  läuft bei einer frischen Installation kontrolliert innerhalb des Backend-
  Containers und erzeugt keinen sporadischen `unhealthy`-Start mehr.
- Die Erstinstallation speichert Instanzgeheimnisse mit Dateimodus 600, gibt
  keine Datenbankpasswörter mehr aus und erzeugt auch im Legacy-Pfad einen
  eigenen Verschlüsselungsschlüssel. Shell- und Betriebsverträge werden in CI
  blockierend geprüft.
- Frontend-Build und Backend-Laufzeit wechseln auf Node.js 22. Vite, das
  React-Plugin und ESLint werden auf aktuelle sichere Hauptversionen
  angehoben, die Lockdatei vollständig aktualisiert und ein blockierender
  npm-Audit für Build- sowie Produktionsabhängigkeiten in GitHub Actions
  ergänzt. PDFKit 0.20 ersetzt die alte Version samt ungewartetem `crypto-js`
  und erhält einen echten PDF-Regressionstest. Versteckte
  macOS-Metadatendateien sowie lokale Agenten-Arbeitsordner werden aus Docker-
  und ESLint-Prüfkontexten ausgeschlossen.
- Frontend-Fachlogik und PostgreSQL-RLS erhalten eigene automatisierte
  Regressionstests. GitHub Actions führt alle Migrationen gegen eine frische
  PostgreSQL-15-Datenbank aus und prüft die Trennung zweier Workspaces.
- JSON- und ZIP-Restores validieren Tabellen, Datensatzstruktur und
  Datensatzgrenzen vor der ersten Datenbankänderung. ZIP-Uploads sind auf
  50 MB begrenzt, prüfen auch die entpackte Größe und werden in jedem
  Fehlerpfad aus dem temporären Verzeichnis entfernt.
- Das Backend trennt Liveness und Datenbank-Readiness, veröffentlicht keine
  internen Datenbankfehler mehr und fährt HTTP-Server sowie Datenbank-Pool mit
  einem begrenzten Graceful-Shutdown herunter. Compose ergänzt Init-Prozess,
  Stoppfrist, `no-new-privileges` und den Entzug aller Linux-Capabilities.
- Laufzeitmetriken unterscheiden 4xx- und 5xx-Fehler und begrenzen die Zahl
  dynamischer Routenschlüssel. CORS-Ablehnungen und ungültige JSON-Payloads
  liefern definierte deutsche Fehlercodes statt eines unspezifischen 500ers.
- Jeder Backend-Build führt eine neue, abhängigkeitenfreie Regressionssuite
  für Authentifizierung, Nummernmuster, Validierung, Beleg-Base64,
  Request-Kontexte und Metrikschutz aus.
- HTTP-Anfragen erhalten durchgängige Request-IDs in Antwortheadern und
  strukturierten Logs; interne Fehler zeigen die Referenz auch im Frontend.
  `/metrics` ist ohne `METRICS_TOKEN` nicht mehr abrufbar.
- Die workspacebezogene Bezeichnung des Belegbereichs kann in den
  App-Einstellungen gepflegt werden und wird in Navigation, Vorschau und
  Dokumentenansicht verwendet.
- ZIP-Restore erkennt Backups aus fremden Workspaces vor jeder Datenänderung,
  zeigt eine konkrete Fehlermeldung und verwendet für neue Backup-Dateinamen
  die lokale Browserzeitzone. Die manuelle Multiuser- und Restore-Abnahme ist
  bestanden.
- Workspace-Verwaltung als eigener, responsiver Navigationsbereich sichtbar
  gemacht: Workspace-Wechsel, neue Workspaces, Umbenennung, Mitgliederrollen
  und Einladungen sind nicht mehr im persönlichen Profil versteckt.
- Workspace-Namen können für Eigentümer und Administratoren über die API
  gespeichert werden; reine Lesekonten sehen die Verwaltung schreibgeschützt.
- PostgreSQL-RLS wird gegen Superuser-Bypass abgesichert: Der technische
  Laufzeitbenutzer wird nach der Migration auf `NOSUPERUSER NOBYPASSRLS`
  gesetzt und das Backend startet dafür einmal kontrolliert neu. Die Prüfung
  läuft zusätzlich bei jedem Start, damit wiederhergestellte Datenbanken mit
  bereits protokollierter Migration ebenfalls sicher bleiben. Dabei werden
  auch RLS-Tabellen ohne erzwungene Richtlinie automatisch gehärtet.
- Der Backend-Build verwendet jetzt ein eingechecktes Lockfile und
  `npm ci --omit=dev`. Direkte Sicherheitsupdates heben `adm-zip`, Nodemailer
  und Multer an; die ungenutzte UUID-Abhängigkeit wurde entfernt.
- Docker Compose prüft den Backend-/Datenbankzustand mit einem echten
  Healthcheck. Die Selbsthosting-Anleitung enthält vollständige nginx- und
  Caddy-Beispiele, Secret-Verwahrung, Offsite-Backup und Wiederanlauf.
- Instanz-Backups erzeugen trotz erzwungener RLS-Richtlinien wieder vollständige
  SQL-Dumps: Das Backend pausiert kurz, die Tabellenrichtlinien werden
  fehlersicher wieder aktiviert und in den Dump aufgenommen.

## [v0.6.3] – GitHub-Korrektur

Stand, der unter [demo.solooffice.de](https://demo.solooffice.de) ausgeliefert wird (Commit `af0a1c3`).

- Korrekturen an der Repository-Darstellung.
- Die Demo-Leiste verlinkt jetzt direkt auf Self-Hosting und die Warteliste
  für das gehostete Angebot.
- Demo-Metadaten kennzeichnen die Anwendung eindeutig als Vorführung; das
  Demo-Deployment wartet vor der Veröffentlichung auf den gemeinsamen
  Qualitätsworkflow.

## [v0.6.2] – UI-Optimierungen und Fehlerbehebungen

- Verbesserungen an der Oberfläche und behobene Fehler aus dem v0.6-Release.

## [v0.6.1] – Nachbesserungen zu v0.6

- Nachbesserungen an den mit v0.6 eingeführten Abläufen.

## [v0.6] – Zahlungen, Dokumentfluss und Revisionssicherheit

Der Release schließt zentrale Abläufe zwischen Rechnungen, Zahlungseingängen,
Belegen, Mahnungen, Angeboten und Aufträgen. Gleichzeitig werden die
Dokumentvorschau, mobile Bedienung, Auswertungen und technische
Änderungsnachweise deutlich erweitert.

### Neue Funktionen

- Zahlungseingänge können direkt an einer Rechnung erfasst werden. Teil- und
  Vollzahlungen werden als verknüpfte EÜR-Einnahmen gespeichert; Restbetrag
  und Rechnungsstatus aktualisieren sich automatisch.
- Mahnungen berücksichtigen bereits geleistete Zahlungen und weisen im Dialog
  sowie im Mahnungs-PDF nur den offenen Betrag zuzüglich Mahngebühren aus.
- Belege lassen sich als Rechnungsentwurf weiterberechnen. Der Originalbeleg
  wird als Anlage übernommen und eine doppelte Weiterberechnung verhindert.
- Konfigurierbare Nummernmuster für Rechnungen und Gutschriften mit Platzhaltern
  für Jahr, Monat und Zähler sowie einer Vorschau in den Einstellungen.
- Unveränderbare Änderungshistorie für Rechnungen und Rechnungspositionen mit
  Zeitstempel, Benutzerreferenz und eigenem Verlaufsdialog.
- Sichtbare Dokumentherkunft zwischen Angeboten, Rechnungen, Gutschriften und
  Aufträgen sowie Navigation zum jeweiligen Ursprungs- oder Folgedokument.
- Zeilenklick-Vorschau für Rechnungen und Angebote; abgerechnete Aufträge zeigen
  die zugehörige Rechnung und können sie direkt öffnen.
- Kalenderexport als RFC-5545-konforme ICS-Datei für Aufträge und Abwesenheiten.
- CSV-Exporte für Rechnungsjournal, Monatsumsätze und Kundenumsätze mit
  deutschsprachigem Tabellenformat und Schutz vor Formeleinschleusung.
- Unterschriften können direkt am Auftrag mit Maus, Stift oder Finger erfasst
  und anschließend in die Auftragsbestätigung übernommen werden.

### Verbesserungen

- Dokument- und PDF-Vorschau vollständig überarbeitet: responsive Darstellung,
  Fokusführung, Tastatursteuerung, Bildzoom und -drehung, zuverlässige
  Blob-Verwaltung sowie geeignete PDF-Behandlung auf Mobilgeräten.
- Dashboard, Steuerübersicht, Rechnungsjournal sowie Monats- und Jahresberichte
  werten Teilzahlungen und offene Beträge konsistent aus.
- Rechnungsnummern werden innerhalb einer Transaktion und eines
  Workspace-/Jahresbereichs gesperrt vergeben. Bereits protokollierte Nummern
  gelöschter Entwürfe werden nicht erneut verwendet.
- Backup, Wiederherstellung und Workspace-Löschung berücksichtigen die neuen
  Rechnungsverläufe und Belegverknüpfungen, ohne künstliche Historieneinträge zu
  erzeugen oder bestehende Nachweise zu überschreiben.
- Rechnungs-, Angebots-, Kunden-, Auftrags-, Beleg-, EÜR-, Anlagen-, Kalender-,
  Vorlagen- und Einstellungsansichten für schmale und breite Fenster weiter
  vereinheitlicht und in ihrer Bedienung verdichtet.
- Dialoge, Aktionsmenüs, Rückmeldungen, Auswahlleisten, dynamische Farben und
  Seitentitel konsistenter und zugänglicher gestaltet.
- Demo-Modus bildet Zahlungseingänge, Mahnungen, Rechnungshistorien,
  Belegweiterberechnung, Nummernmuster und Unterschriften ohne Backend nach.

### Fehlerbehebungen

- Teilzahlungen erscheinen nicht mehr als vollständig offene Rechnungen in
  Auswertungen, Dashboard und Mahnwesen.
- Manuelle Statusänderungen können eine Rechnung nicht mehr ohne vollständig
  erfassten Zahlungseingang auf „bezahlt“ setzen.
- Korrekturen und Stornierungen verknüpfter EÜR-Zahlungen öffnen oder schließen
  die zugehörige Rechnung wieder passend zum tatsächlichen Zahlungsstand.
- Rechnungshistorien sind über PostgreSQL Row-Level Security auf den aktiven
  Workspace begrenzt; Restore- und Löschabläufe umgehen den Schutz nur
  transaktionslokal für den jeweils ausdrücklich vorgesehenen Vorgang.
- Eine offene Datenbanktransaktion bei ungültigen Unterschriftsdaten sowie eine
  nicht gelöste Belegverknüpfung nach einer EÜR-Korrektur wurden behoben.
- Sammelmahnungen verwenden beim PDF-Download für jede Rechnung den richtigen
  Kunden statt den Kunden der ersten Auswahl.
- Negative CSV-Beträge bleiben berechenbare Zahlen; Datumswerte verschieben sich
  beim Export nicht mehr abhängig von der lokalen Zeitzone.
- Kalenderdateien halten die maximale Zeilenlänge auch bei Umlauten ein und
  korrigieren ungültige Enddaten auf einen gültigen ganztägigen Zeitraum.
- Die Unterschriftsfläche verliert bei einer Größenänderung nicht mehr
  ungefragt ihren Inhalt und liefert auf hochauflösenden Displays schärfere
  Ergebnisse.

### Bekannte Einschränkungen

- Die Rechnungshistorie ist ein technischer, unveränderbarer Änderungsnachweis,
  aber keine eigenständige GoBD-Zertifizierung des Gesamtsystems.
- Kalender werden als Datei exportiert. Ein abonnierbarer Kalenderfeed mit
  öffentlichem, abgesichertem Endpunkt ist noch nicht enthalten.
- DATEV-Buchungsstapel, Bankabgleich und ELSTER-Übertragung sind weiterhin nicht
  enthalten; EÜR und Steuerübersichten bleiben vorbereitende Arbeitsunterlagen.
- Die neuen Datenbankmigrationen müssen vor dem Produktivbetrieb einmal gegen
  eine PostgreSQL-Testdatenbank einschließlich Backup und Restore geprüft
  werden.

## [v0.5] – Öffentliche Demo und Betriebsmodi

Der Release ergänzt einen eigenständigen Demo-Betrieb sowie vorbereitete
Container- und Deployment-Abläufe für eine öffentliche Vorführung und ein
gehostetes Betriebsmodell.

### Neue Funktionen

- Eigenständiger Demo-Modus ohne Backend, Datenbank oder Secrets; die Demo hält
  ihren Zustand ausschließlich im `localStorage` des Browsers.
- Dauerhafter Demo-Hinweis mit Zurücksetzen der Testdaten und Verweis auf den
  Quelltext der exakt laufenden Commit-Fassung.
- Automatische Aktualisierung veralteter Demodaten nach 14 Tagen sowie ein
  Hinweis mit manueller Auffrischung, wenn eigene Änderungen vorhanden sind.
- Separate Docker-Compose-Konfiguration für die öffentliche Demo mit eigener
  nginx-Konfiguration und Healthcheck.
- SaaS-Compose-Override und `.env`-Vorlage für sichere Cookies, HSTS,
  Einladungsbetrieb, E-Mail-Bestätigung, CORS und Ressourcenlimits.

### Verbesserungen

- GitHub-Actions-Workflow zum Prüfen, Bauen und Veröffentlichen des Demo-Images
  in der GitHub Container Registry mit beweglichem `main`-Tag und
  unveränderlichem Commit-Tag.
- Pull-basiertes Server-Deployment mit systemd-Timer, Healthcheck,
  versionsbezogenem Rollback und begrenzter Image-Bereinigung dokumentiert.
- Demo-Container mit Read-only-Dateisystem, reduzierten Linux-Capabilities,
  `no-new-privileges`, Speicherlimit und begrenzter Protokollierung gehärtet.
- Demo-Datensätze verwenden nun Datums- und Jahresbezüge relativ zum aktuellen
  Datum und bleiben dadurch auch über den Jahreswechsel konsistent.
- Kontrastberechnung für dynamische Primärfarben an helle und dunkle Flächen
  angepasst; Demo-Firmendaten werden vollständig vorbelegt.

### Fehlerbehebungen

- Veraltete Demo-Daten werden nach längerer Pause nicht mehr dauerhaft mit
  überfälligen Terminen, Rechnungen und EÜR-Einträgen angezeigt.
- Automatische Statusaktualisierungen werden nicht fälschlich als eigene
  Änderungen des Besuchers gewertet.
- Demo-Updates laden durch passende Cache-Regeln zuverlässig das aktuelle
  Bundle; der Dienst kann über `/healthz` geprüft werden.

### Bekannte Einschränkungen

- Die SaaS-Konfiguration ist eine technische Vorbereitung und noch kein
  vollständig buchbares Hosting-Produkt. Control Plane, Objektspeicher,
  Offsite-Backups und ein vollständiger Multiuser-Laufzeitcheck fehlen noch.
- Die öffentliche Demo ist eine Vorführung; ihre Daten bleiben lokal im Browser
  und werden nicht an einen Server übertragen.

## [v0.4] – Beta-Release

Aktueller SoloOffice-Beta-Release mit erweitertem Identitäts-, Workspace-, eRechnungs-, Dokumenten- und Auftragsumfang.

### Neue Funktionen

- Lokale Benutzerkonten, serverseitige Sessions und Authentifizierung.
- Workspace-Verwaltung mit Wechsel zwischen Workspaces und Einladungen von Mitgliedern.
- Rollen und Berechtigungen für Administratoren, Mitarbeiter und Nur-Lesen-Nutzer.
- Workspacebezogene Datenisolation über PostgreSQL Row-Level Security.
- Import-Assistent mit Vorschau, Feldzuordnung und Validierung.
- Erweiterte Demo-/Local-Testing-Abläufe für Workspaces und fachbezogene Daten.
- Belegverwaltung mit lokaler OCR, Prüfung der Vorschläge und Verknüpfung mit der EÜR.
- Anlagenverzeichnis mit vorbereitender Abschreibungsübersicht.
- Erweiterte EÜR mit Teilzahlungen, Korrekturen, Stornierungen und Änderungshistorie.
- Eingehende eRechnungen mit Validierung und Verarbeitung eingehender Dokumente.
- Wiederkehrende Aufträge, Entwürfe und zusätzliche Auftragsinformationen.
- Dokumentenverknüpfungen und Archivierungsfunktionen.
- Zeitzonenunterstützung für zeitabhängige Geschäfts- und Kalenderdaten.
- Erweiterte Auftrags- und Zeiterfassung mit wiederkehrenden Abläufen, Entwürfen und verbesserten Folgeaktionen.
- Überarbeitete Dashboard- und Dokumentvorschauen für einen schnelleren Überblick über aktuelle Vorgänge.

### Verbesserungen

- Überarbeitete Rechnungs-, Angebots-, Mahnungs- und Vorlagenabläufe.
- Verbesserte responsive Darstellung von Tabellen, Navigation, Kalender, Formularen und Dialogen.
- Konsistentere Aktionsmenüs, Statusdarstellungen, Farben und Terminologieprofile.
- Erweiterte Backup-/Restore-Berücksichtigung der neuen Datenbereiche.
- Lokale OCR- und Belegverarbeitung ohne Übertragung an externe Dienste.
- Projekt- und Agentendokumentation mit zentralem Kontext und einheitlichen Arbeitsanforderungen.
- Erweiterte Docker-, SaaS- und lokale Testdokumentation.
- Sicherheits- und Compliance-Härtungen, darunter Rate-Limiting, Session-Wartung, Secret-Schutz und Metriken.
- Gemeinsame Layout-, Seitenkopf-, Navigations- und Stylingpfade über weitere Kernseiten vereinheitlicht.

### Fehlerbehebungen

- Verschiedene Darstellungs- und Interaktionsprobleme in Rechnungen, Angeboten, Belegen, EÜR, Anlagen und Auswertungen behoben.
- EÜR-Buchungen werden bei Stornierung revisionssicher erhalten statt physisch gelöscht.
- Validierungen und Fehlerzustände für Belege, EÜR, Anlagen, Workspaces und Importe erweitert.
- Demo-Daten und produktive API-Abläufe stärker aneinander angeglichen.
- Zusätzliche Validierungen und Schutzmaßnahmen für eRechnungen, Dokumente, Sessions und Unternehmensdaten.
- Fehler und Inkonsistenzen in Auftrags-, Rechnungs-, Dashboard- und Dokumentdarstellungen behoben.

### Bekannte Einschränkungen

- Der Release ist für Tests und Feedback vorgesehen.
- OCR-Ergebnisse müssen vor der Übernahme in die EÜR geprüft werden.
- EÜR, Steuerprofile, Reports und Abschreibungen sind vorbereitende Arbeitsunterlagen und ersetzen keine steuerliche Prüfung.
- Eine ELSTER-Übertragung ist noch nicht enthalten.
- Der vollständige Multiuser-Ablauf mit mehreren Konten und Workspaces muss noch in einer Docker-Umgebung geprüft werden.
- Es gibt derzeit kein automatisiertes Testframework; technische und manuelle Prüfungen müssen getrennt dokumentiert werden.

## [0.1.0] – Erste Beta-Version

Erster SoloOffice-Teststand mit Rechnungsverwaltung, E-Rechnung, Kunden- und Auftragsverwaltung, EÜR-Grundfunktionen, Belegverwaltung, Anlagenverzeichnis und lokalen Demo-Abläufen.

[v0.4]: https://github.com/TingelTangelBob/SoloOffice/releases/tag/v0.4
[v0.5]: https://github.com/TingelTangelBob/SoloOffice/releases/tag/v0.5
[v0.6]: https://github.com/TingelTangelBob/SoloOffice/releases/tag/v0.6
[0.1.0]: https://github.com/TingelTangelBob/SoloOffice/releases/tag/v0.1
