# SoloOffice

Deutschsprachige Open-Source-Rechnungssoftware zum Selbsthosten. Angebote, Rechnungen, ZUGFeRD/XRechnung, EÜR und lokale Belegerkennung – in einer Anwendung, auf deinem eigenen Server.

SoloOffice is open-source, self-hosted invoicing software for freelancers and small businesses in Germany. It covers quotes, invoices, credit notes, recurring billing, time tracking, cash-basis accounting (EÜR) and local receipt OCR, and it can generate ZUGFeRD 2.1 and XRechnung 3.0 files. The interface and documentation are in German. This is a beta; the current release is listed under [Releases](https://github.com/TingelTangelBob/SoloOffice/releases). The official KoSIT validator now runs in CI on selected XRechnung examples. That does not amount to a complete conformance claim, and FeRD/Factur-X validation of ZUGFeRD PDFs is still pending.

[![CI](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/ci.yml/badge.svg)](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/ci.yml)
[![Qualität](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/quality.yml/badge.svg)](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/quality.yml)
[![Release](https://img.shields.io/github/v/release/TingelTangelBob/SoloOffice?include_prereleases)](https://github.com/TingelTangelBob/SoloOffice/releases)
[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue.svg)](LICENSE)

**Links:** [Website](https://solooffice.de) · [Demo](https://demo.solooffice.de) · [Selbst hosten](https://solooffice.de/selbst-hosten/) · [Betriebsanleitung](docs/self-hosting.md) · [Änderungsprotokoll](CHANGELOG.md) · [Releases](https://github.com/TingelTangelBob/SoloOffice/releases) · [Discussions](https://github.com/TingelTangelBob/SoloOffice/discussions)

<img src="docs/screenshots/uebersicht.png" alt="SoloOffice-Übersicht mit Schnellaktionen, Umsatz, Top-Kunden und Terminen" width="680">

## Schnellstart mit Docker

Voraussetzung ist Docker mit Compose v2 auf Linux, macOS oder Windows (WSL2). Zwei Gigabyte Arbeitsspeicher reichen für den Anfang.

```bash
git clone https://github.com/TingelTangelBob/SoloOffice.git
cd SoloOffice
./deploy-instance.sh
```

Danach ist die Instanz unter `http://localhost:8080` erreichbar. Das Skript fragt Instanzname und Ports ab, erzeugt sichere Passwörter und startet die Container.

Für bestehende Instanzen:

```bash
./manage-instances.sh list
./manage-instances.sh start <name>
./manage-instances.sh verify <name>
./manage-instances.sh update <name>
```

`update` legt vorher ein Backup an, baut die Container neu und prüft anschließend unter anderem Migrationsstand und Mandantentrennung. Für eine öffentlich erreichbare Instanz sind ein Reverse Proxy mit TLS, sichere Geheimnisverwaltung, externe Backups und die übrigen Betreiberpflichten aus der [Self-Hosting-Anleitung](docs/self-hosting.md) nötig. Keine Zugangsdaten oder Schlüssel in Git einchecken.

Die öffentliche [Demo](https://demo.solooffice.de) läuft ohne Anmeldung; Änderungen bleiben im Browser. Sie ersetzt keinen eigenen Backend-Betrieb.

Selbst hosten ist ohne Registrierung und ohne Einladungscode möglich. Ein gehostetes Angebot ist geplant und noch nicht frei buchbar; der Zugang zur gehosteten Beta läuft über Einladung auf [solooffice.de/einladung](https://solooffice.de/einladung/).

## Funktionen

Nur der im öffentlichen Repository und auf der Website belegte Stand. SoloOffice ist eine Beta. Den aktuellen Versionsstand zeigen die [Releases](https://github.com/TingelTangelBob/SoloOffice/releases). Die Anwendung ersetzt keine Steuer-, Rechts- oder Datenschutzberatung.

### Rechnungen und Geschäftsabläufe

- Kundenverwaltung mit Kontaktangaben, kundenspezifischen Stundensätzen und Vorlagen für Leistungen und Material
- Angebote mit Status und Umwandlung in Rechnungen; versendete und akzeptierte Angebote lassen sich außerdem in einen Auftrag übernehmen
- Rechnungen mit Positionen, Rabatten, Steuerprofilen, Zahlungsinformationen, PDF-Ausgabe und E-Mail-Versand
- Gutschriften mit Bezug zur Ursprungsrechnung
- Wiederkehrende Rechnungen und Mahnungen (drei Stufen, optionale Gebühren und Verzugszinsen)
- Aufträge und Termine mit Zeiterfassung, Auftragsstatus und Kalender
- Übernommene Altrechnungen behalten Nummer, Datum und Zahlungsstand. Ein Neudruck im aktuellen Layout wird als „Kopie / Neudruck“ markiert.

### E-Rechnungen und Belege

- XRechnung 3.0 als strukturierte XML-Datei und ZUGFeRD 2.1 als PDF mit eingebettetem `factur-x.xml`
- Erfassung eingehender E-Rechnungen mit lokaler Ablage, struktureller Prüfung und Zuordnung
- Belegverwaltung mit lokaler OCR (Tesseract im Backend-Container) für PDF, JPG, PNG und WEBP. Es gibt keine Schnittstelle zu einem externen Erkennungsdienst. Erkannte Werte sind Vorschläge und werden erst nach Prüfung übernommen.
- Verknüpfung geprüfter Belege mit EÜR-Buchungen

Die lokale Prüfung ersetzt keine vollständige Konformität. In der CI läuft der offizielle KoSIT-Validator gegen ausgewählte XRechnungsbeispiele. Der FeRD-/Factur-X-Validator für ZUGFeRD wird noch nicht automatisch ausgeführt; SoloOffice behauptet deshalb keine vollständige Konformität. Einzelheiten stehen in [E-Rechnungsvalidierung](docs/e-rechnung-validation.md). Die XRechnung-Prüfung mit KoSIT läuft auch lokal mit `npm run test:xrechnung` (Java 11+).

### EÜR, Steuern und Auswertungen

- Einnahmenüberschussrechnung mit Einnahmen, Ausgaben, Teilzahlungen, Korrekturen, Stornierungen und Änderungshistorie
- Flexible EÜR-Pauschalen, ohne vorgegebene Steuerbeträge
- Anlagenverzeichnis mit vorbereitender linearer Abschreibungsübersicht
- Steuerprofil, Rechnungsjournal sowie Umsatz-, Jahres- und Kundenübersichten mit Export
- Keine ELSTER-Übertragung und kein DATEV-Export (DATEV steht auf der Roadmap)

Diese Bereiche erstellen vorbereitende Arbeitsunterlagen. Die steuerliche Einordnung bleibt den Nutzern und ihren Beratern vorbehalten.

### Einrichtung, Datenübernahme und Workspace-Verwaltung

- Geführte Ersteinrichtung für Firmendaten, Rechnungseinstellungen und Module
- Datenübernahme aus Excel, CSV, TSV, Text- und JSON-Dateien mit Vorlagen, Spaltenzuordnung, Vorschau, Summenkontrolle und der Möglichkeit, Importläufe bis zum Abschluss des Umzugs rückgängig zu machen
- Mehrere Workspaces mit Einladungen und Rollen (Besitzer, Administrator, Mitarbeiter, Leserechte)
- Serverseitige Workspace-Trennung durch PostgreSQL Row-Level Security
- Workspacebezogene JSON- und ZIP-Backups sowie Wiederherstellung

### Oberfläche

- Demo-Modus mit Beispieldaten (Speicherung im Browser; Authentifizierung, Rollen und Isolation sind dort simuliert)
- Helles und dunkles Farbschema
- Responsive Oberfläche für Desktop und Mobilgeräte

## Weitere Einblicke

Die Aufnahmen zeigen den Demo-Modus mit Beispieldaten. Die Dateien liegen im Repository unter [`docs/screenshots/`](docs/screenshots/).

| Rechnungen | Neue Rechnung |
| --- | --- |
| <img src="docs/screenshots/rechnungen.png" alt="Rechnungsliste mit Status- und Zeitraumfiltern" width="680"> | <img src="docs/screenshots/rechnung-erstellen.png" alt="Dialog zum Erstellen einer neuen Rechnung" width="680"> |

| Aufträge | Kalender |
| --- | --- |
| <img src="docs/screenshots/auftraege.png" alt="Auftragsmanagement mit Statuskarten und erfassten Stunden" width="680"> | <img src="docs/screenshots/kalender.png" alt="Monatsansicht des SoloOffice-Kalenders mit Terminen" width="680"> |

| Belege | EÜR |
| --- | --- |
| <img src="docs/screenshots/belege.png" alt="Belegübersicht mit lokaler Belegerkennung und E-Rechnungen" width="680"> | <img src="docs/screenshots/euer.png" alt="Einnahmenüberschussrechnung mit Monatsübersicht" width="680"> |

| Datenübernahme | Übersicht im Dunkelmodus |
| --- | --- |
| <img src="docs/screenshots/datenuebernahme.png" alt="Geführte Datenübernahme nach Upload der Komplettvorlage" width="680"> | <img src="docs/screenshots/uebersicht-dunkel.png" alt="SoloOffice-Übersicht im Dunkelmodus" width="680"> |

**Mobilansicht**

<img src="docs/screenshots/mobil-uebersicht.png" alt="SoloOffice-Übersicht in der Mobilansicht" width="320"> <img src="docs/screenshots/mobil-rechnungen.png" alt="Rechnungsliste in der Mobilansicht" width="320">

Weitere Aufnahmen (Ersteinrichtung, Workspace-Reset) liegen im selben Ordner.

## Architektur

| Bereich | Technologie |
| --- | --- |
| Frontend | React 18, TypeScript, Vite 8, Tailwind CSS 3 |
| Backend | Node.js 22, Express, ES-Module |
| Datenbank | PostgreSQL 15 mit Migrationen und Row-Level Security |
| Dokumente | jsPDF, pdf-lib, PDFKit sowie Generatoren für XRechnung und ZUGFeRD |
| Belegerkennung | Tesseract im Backend-Container, ohne externen OCR-Dienst |
| Betrieb | Docker Compose mit Datenbank, Backend und Frontend |

Die Abgrenzung der optionalen SaaS-Control-Plane beschreibt [SaaS-Control-Plane](docs/saas-control-plane.md). Das ist keine Freigabe eines öffentlichen Hosting-Angebots.

## Stand der Beta

Den aktuellen Versionsstand zeigen die [Releases](https://github.com/TingelTangelBob/SoloOffice/releases).

Noch offen oder bewusst nicht enthalten (Stand Website und Repository):

- Vollständige E-Rechnungsprüfung: Der FeRD-/Factur-X-Validator für ZUGFeRD und die manuelle Fachabnahme stehen noch aus. In der CI läuft der offizielle KoSIT-Validator für ausgewählte XRechnungsbeispiele; eine vollständige Konformität wird daraus nicht abgeleitet.
- Manuelle Fachabnahme aller Rechnungs- und Zahlungsabläufe
- Gehostetes Angebot (geplant, noch nicht frei buchbar)
- Automatische Offsite-Backups beim Self-Hosting (Aufgabe des Betreibers)
- ELSTER-Übertragung
- DATEV-Export
- Auslesen eingehender ZUGFeRD-Rechnungen aus dem PDF
- Kassenbuch und doppelte Buchführung

v1.0.0 ist an einen praktisch nachgewiesenen Self-Hosting-Betrieb einschließlich Migrationen, Mandantentrennung und Wiederherstellung gebunden. Wer heute einsteigt, sollte Backups machen und mit Fehlern rechnen.

## Tests und Qualität

Der Image-Build führt Frontend- und Backend-Regressionsprüfungen aus. Der Qualitätsworkflow in GitHub Actions ergänzt statische Sicherheits- und Betriebsprüfungen, Abhängigkeitsprüfungen, eine Compose-Laufzeitprüfung sowie Migrationen und Workspace-RLS gegen PostgreSQL 15. Details und Grenzen stehen in [Automatisierte Tests](docs/automated-tests.md). Automatisierte Prüfungen ersetzen keine manuelle Fachabnahme, SMTP-Zustellung, OCR-Qualitätsprüfung oder Validierung mit offiziellen E-Rechnungswerkzeugen.

## Herkunft

SoloOffice ist eine Fork-Weiterentwicklung der AGPL-v3-lizenzierten Codebasis von Belego, das inzwischen unter dem Namen [OpenBills](https://github.com/jnamyslo/OpenBills) weitergeführt wird. Der ursprüngliche Copyright-Vermerk und die Lizenzbedingungen bleiben erhalten; Einzelheiten stehen in [NOTICE.md](NOTICE.md).

## Lizenz, Mitwirken und Support

SoloOffice steht unter der [GNU Affero General Public License v3.0](LICENSE). Hinweise zur Herkunft stehen in [NOTICE.md](NOTICE.md). Beiträge werden ebenfalls unter AGPL v3 veröffentlicht.

Fehler, Fragen und Ideen gehören in die [Issues](https://github.com/TingelTangelBob/SoloOffice/issues) oder [Discussions](https://github.com/TingelTangelBob/SoloOffice/discussions). Eine externe Support- oder Verkaufsadresse wird nicht zugesichert.
