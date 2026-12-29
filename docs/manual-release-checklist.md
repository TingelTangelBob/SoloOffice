# Wiedervorlage: manuelle Release-Prüfung

**Stand:** 2026-12-29 · ergänzt für `v1.0.3`,
davor `v1.0.2`, `v1.0.1`, `v1.0.0` / `222aa7f`, `v1.0.0-beta.1.12` / `4a655c1` und `v1.0.0-beta.1.13` / `3e0b178`
**Status:** vor dem nächsten öffentlichen Release erneut vorlegen (v1.0.0 am
22.12.2026 und v1.0.1 am 28.12.2026 von Steffen beauftragt, v1.0.2 und v1.0.3 am 29.12.2026 von Steffen beauftragt, offene Punkte stehen unten)
**Verantwortung:** gemeinsame Prüfung mit dem Nutzer

> Erinnerung für jeden Agenten: Beim nächsten Projektstand ausdrücklich sagen,
> dass diese manuelle Abnahme noch ansteht. Kein Haken ohne Datum und kurzen
> Nachweis setzen.

## Bereits manuell bestanden

- [x] Zwei Konten in getrennten Browserkontexten verwenden.
- [x] Getrennte Workspaces, Firmendaten und Kunden nachweisen.
- [x] Kunde aus Workspace A bleibt in Workspace B unsichtbar.
- [x] Einladung und Rollen im gemeinsamen Workspace prüfen.
- [x] Workspacebezogenen ZIP-Restore durchführen; zweiter Workspace bleibt
  unverändert.
- [x] Lokale Zeitzone in neuen Backup-Dateinamen prüfen.

Nachweise: [RLS-Isolation](rls-isolation-nachweis.md) und
[Backup/Restore](backup-restore-nachweis.md).

## Prüflauf vom 10. Dezember 2026

Durch einen Agenten auf einer Wegwerf-Instanz mit Testdaten, headless Chromium
und Test-Postfach, teils über die Oberfläche, teils über die API. Die
Nachweise gelten für `v1.0.0-beta.1.12` / `4a655c1`, soweit nichts anderes
dabeisteht. Vier Befunde sind in `v1.0.0-beta.1.13` behoben (siehe CHANGELOG)
und auf einer neuen Wegwerf-Instanz mit `3e0b178` nachgeprüft.

## Prüflauf vom 22. Dezember 2026

Durch einen Agenten auf einer lokalen Wegwerf-Instanz (echtes Backend und
PostgreSQL, Produktions-Build mit CSP) in headless Chromium. Die Prüfung
ersetzt keine Abnahme durch einen Menschen und keine Steuerberatung.

## Prüfstand vom 28. Dezember 2026 (`v1.0.1`)

Durch einen Agenten: automatisierte Prüfungen, Ansichten in headless Chromium mit
Beispieldaten und die Migrationen 080 bis 082 an einer Kopie echter Daten von
`v1.0.0-beta.1.15`. Die manuellen Punkte unten wurden für `v1.0.1` nicht
wiederholt. Nicht nachgewiesen: Shop-Anbindung mit echten Shops, SEPA-Datei bei
einer echten Bank, Buchung von Zusatzfunktionen mit echter Stripe-Zahlung,
Löschen eines echten Kontos im gehosteten Angebot.

## Prüfstand vom 29. Dezember 2026 (`v1.0.2`)

Durch einen Agenten: automatisierte Prüfungen und der Ablauf Dashboard, App und
Buchung mit kostenlosen Tarifen und Rabatten in headless Chromium gegen einen
nachgebauten Stripe-Dienst. Die manuellen Punkte unten wurden für `v1.0.2` nicht
wiederholt. Nicht nachgewiesen: Rabattgutscheine im echten Stripe-Konto sowie die
offenen Punkte aus `v1.0.1`.

## Prüfstand vom 29. Dezember 2026 (`v1.0.3`)

Durch einen Agenten: automatisierte Prüfungen und die Rabatte gegen das echte
Stripe-Testkonto mit Testuhr und Folgerechnungen. Rabattgutscheine sind damit im
Testkonto nachgewiesen, im Live-Konto noch nicht. Die manuellen Punkte unten
wurden für `v1.0.3` nicht wiederholt.

## Manuell zu prüfen

- [ ] SMTP mit echter Testdomain: Einladung, E-Mail-Verifikation,
  Passwort-Zurücksetzung und Dokumentversand einschließlich Zustellung.
  **10.12.2026:** teilweise. Einladung, Bestätigung, Passwort-Reset, Rechnung
  und Mahnung kommen per TLS im Test-Postfach an. Offen: Zustellung über eine
  echte Domain, Angebotsversand.
  **22.12.2026:** weiterhin offen, für `v1.0.0` nicht nachgewiesen. Betreiber
  sollten nach der Einrichtung eine Testmail senden.
- [x] Registrierung, Login und Logout einschließlich abgelaufener Sitzung und
  falschem Passwort einmal vollständig durchspielen.
  **10.12.2026:** bestanden, einschließlich abgelaufener Sitzung, falschem
  Passwort und Anmeldebremse.
- [x] Kundenimport mit Feldzuordnung, Vorschau, Dublette, Warnung, Teilfehler
  und Ergebnisprotokoll.
  **10.12.2026:** bestanden. Kleine Befunde: ungültige E-Mail-Adressen werden
  ohne Hinweis angenommen; Protokolltext „kann angelegt wurden“.
- [x] Datenübernahme gegen PostgreSQL (Staging): Migration 044, je ein Import
  pro Importziel mit echter .xlsx-Datei, Summenkontrolle gegen die Tabelle,
  erneuter Import derselben Datei (nur Duplikate), Rückgängig in umgekehrter
  Reihenfolge, blockiertes Rückgängig bei späteren Zahlungen, „Umzug
  abschließen“.
  **10.12.2026:** bestanden. 9 Ziele mit .xlsx, Summen, Duplikate (Rechnungen
  und Kunden), Rückgängig, Sperre und Abschluss. Der Rechnungslauf selbst war
  durch Mahnungen zu Recht gesperrt und wurde nicht zurückgenommen.
- [x] Übernommene Rechnung: Original-PDF hinterlegen, Vorschau/Download zeigen
  das Original, Mahnung mit Original als Anhang; Rechnung ohne Original zeigt
  nur einen Hinweis.
  **10.12.2026:** bestanden. Download und Mahnungsanhang sind bytegleich mit
  dem Original, ohne Original erscheint der Hinweis. Die PDF-Anzeige in der
  Vorschau war headless nicht prüfbar.
- [x] Backup eines anderen Workspace nach Bestätigung übernehmen (zweite
  Installation oder zweiter Workspace).
  **10.12.2026:** bestanden mit `3e0b178`. Wiederherstellung im selben und,
  nach Löschen des Ursprungs, in einem anderen Workspace: 45 von 45
  Datensätzen, Serienrechnung samt Positionen gleich. In `4a655c1` brachen
  Sicherungen mit Serienrechnungen mit Fehler 500 ab.
- [x] Angebot → Auftrag → Zeiterfassung → Rechnung → Teilzahlung → Mahnung als
  zusammenhängenden Fachablauf prüfen.
  **10.12.2026:** bestanden mit `3e0b178` und Standardlogo: Rechnung 708 €,
  Teilzahlung 208 €, Mahnung über 500 € versendet. In `4a655c1` scheiterte
  „Rechnung aus Auftrag“ mit großem Logo (413).
- [x] Wiederkehrende Rechnung und wiederkehrenden Auftrag mindestens einmal
  ausführen und Verlauf prüfen.
  **10.12.2026:** bestanden. Monatsende 31.10. auf 30.11., Verlauf vorhanden,
  Serienauftrag mit 4 Terminen.
- [x] Repräsentativen PDF-/Bildbeleg hochladen, OCR-Vorschläge korrigieren, in
  die EÜR übernehmen und anschließend stornieren.
  **10.12.2026:** bestanden (API). PDF und Bild erkannt, korrigiert, in die
  EÜR übernommen und storniert.
- [x] Anlagenverzeichnis, Steuerübersicht, Rechnungsjournal und PDF-/CSV-Export
  mit plausiblen Testwerten prüfen.
  **10.12.2026:** teilweise. AfA und Journal plausibel, Journal-PDF nur
  erzeugt. Gemahnte Rechnungen fehlten bei „Überfällig“ (behoben, mit
  `3e0b178` nachgeprüft). Offen: CSV-Export, Umsatzsteuer-Erweiterung.
  **22.12.2026** (`222aa7f`): bestanden mit Testwerten. CSV aus Auswertungen,
  Rechnungsjournal, EÜR und Zusammenfassender Meldung sowie EÜR-PDF gegen die
  erfassten Werte geprüft, Kennzahlen 81, 87, 21, 43, 66 und 83 plausibel.
  Behoben: Datum um einen Tag zu früh, wenn der Server nicht in UTC läuft. Der
  Abgleich mit den amtlichen Vordrucken 2026 steht aus.
- [x] Kernansichten auf Desktop, Tablet und Mobilgerät in hellem und dunklem
  Modus prüfen; besonders Navigation, Tabellen, Kalender und lange Dialoge.
  **10.12.2026:** teilweise. 18 Ansichten in 3 Größen, hell und dunkel, ohne
  Überlauf oder Fehler; Bilder nur stichprobenartig angesehen. Offen: lange
  Dialoge; in den Mahnungen überlappt „Forderung“ die Spalte „Nächste
  Mahnung“.
  **22.12.2026** (`222aa7f`): bestanden. 36 Ansichten in 3 Größen, hell und
  dunkel, automatisch auf Überlauf und Fehler geprüft, die Kernansichten als
  Bilder angesehen. Lange Dialoge für Rechnung, Kunde, Auftrag, Gutschrift,
  Serie, Fixkosten, USt-Zahlung, Anlage und Mahnung stichprobenartig in
  verschiedenen Größen angesehen. Behoben: überlappende „Forderung“,
  abgeschnittene Preise und Rabatte in der Rechnung.
- [x] Konto-/Workspace-Löschung mit falschem und richtigem Passwort prüfen.
  **10.12.2026:** bestanden. Kleiner Befund: Wer aus dem letzten Workspace
  entfernt wurde, kann sich nicht anmelden und sein Konto nicht selbst
  löschen.
- [x] Erzeugte E-Rechnungsfälle extern mit KOSIT und FeRD/Factur-X validieren;
  dies ist ein fachlicher Release-Nachweis, kein normaler UI-Test.
  **10.12.2026:** nicht geprüft. KOSIT läuft in der CI, FeRD/Factur-X ist
  offen.
  **22.12.2026** (`0e02add`): bestanden. KoSIT 15 von 15 angenommen, Mustang
  2.27.0 15 von 15 gültig (EN 16931 und PDF/A-3), beides jetzt in der CI.
  Zusätzlich über die Oberfläche geladene Dateien mit Logo geprüft: Rechnung
  und Gutschrift als ZUGFeRD, Rechnung als XRechnung. Mustang ist eine Open-
  Source-Referenz, keine amtliche Stelle.

## Abschlussregel

Die Liste gilt erst als erledigt, wenn jeder offene Punkt ein Datum, die
getestete Version bzw. den Commit und ein kurzes Ergebnis erhalten hat.
Automatisierte Builds oder Unit-Tests ersetzen diese Abnahme ausdrücklich
nicht.
