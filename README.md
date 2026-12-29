<div align="center">

<img src="docs/assets/logo.svg" width="72" height="72" alt="">

# SoloOffice

**Rechnungen, E-Rechnung und EÜR für Selbstständige – Open Source und auf deinem eigenen Server.**

[![CI](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/ci.yml/badge.svg)](https://github.com/TingelTangelBob/SoloOffice/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/TingelTangelBob/SoloOffice?include_prereleases&label=Release)](https://github.com/TingelTangelBob/SoloOffice/releases)
[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue.svg)](LICENSE)
[![XRechnung: KoSIT-Validator in der CI](https://img.shields.io/badge/XRechnung-KoSIT--Validator%20in%20der%20CI-2ea44f)](docs/e-rechnung-validation.md)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](docs/self-hosting.md)

[Website](https://solooffice.de) · [**Demo ausprobieren**](https://demo.solooffice.de) · [Selbst hosten](docs/self-hosting.md) · [Änderungsprotokoll](CHANGELOG.md) · [Roadmap](https://solooffice.de/roadmap/) · [Discussions](https://github.com/TingelTangelBob/SoloOffice/discussions)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/uebersicht-dunkel.png">
  <img src="docs/screenshots/uebersicht.png" alt="SoloOffice-Übersicht mit Schnellaktionen, Umsatzverlauf und Terminen der Woche">
</picture>

> [!NOTE]
> **Version 1.0** ist die erste stabile Version für den eigenen Server (aktueller Stand unter [Releases](https://github.com/TingelTangelBob/SoloOffice/releases)). Selbst hosten geht sofort und ohne Registrierung; das gehostete Angebot läuft noch als geschlossene Beta per [Einladung](https://solooffice.de/einladung/). Mach regelmäßig Backups, vor allem vor Updates. SoloOffice ersetzt keine Steuer-, Rechts- oder Datenschutzberatung.

## Warum SoloOffice

- **Deine Daten bleiben bei dir.** Ein `docker compose` auf deinem Server, PostgreSQL mit Row-Level Security, Telemetrie standardmäßig aus, kein Bankzugang.
- **E-Rechnung ohne Aufpreis.** XRechnung 3.0 und ZUGFeRD 2.1 in jeder Fassung. Bei jeder Änderung prüft der offizielle KoSIT-Validator die erzeugte XRechnung und Mustang das ZUGFeRD-PDF samt PDF/A-3.
- **EÜR aus dem Kontoauszug.** Umsätze als Datei einlesen, Rechnungen und Belegen zuordnen, sichere Treffer gesammelt buchen. Kein Schuhkarton, kein Bank-Login.
- **Belege lokal erkannt.** Tesseract läuft im eigenen Container. Es gibt keine Schnittstelle zu einem externen OCR-Dienst.
- **Nachprüfbar statt versprochen.** Der vollständige Quelltext steht unter AGPL-3.0. Was nicht fertig ist, steht [unten](#stand-und-grenzen) und auf der [Roadmap](https://solooffice.de/roadmap/).

<details>
<summary><strong>English summary</strong></summary>

SoloOffice is open-source, self-hosted invoicing software for freelancers and small businesses in Germany. It covers quotes, invoices, credit notes, recurring billing, time tracking, cash-basis accounting (EÜR) with bank-statement import, a fixed-asset register and local receipt OCR. It generates ZUGFeRD 2.1 and XRechnung 3.0 files; on every change, CI checks the generated XRechnung with the official KoSIT validator and the ZUGFeRD PDFs (EN 16931 and PDF/A-3) with the Mustang validator. The interface and documentation are in German. Licensed under AGPL-3.0.

</details>

## Inhalt

- [Schnellstart mit Docker](#schnellstart-mit-docker)
- [Funktionen](#funktionen)
- [Screenshots](#screenshots)
- [Architektur](#architektur)
- [Stand und Grenzen](#stand-und-grenzen)
- [Tests und Qualität](#tests-und-qualität)
- [Mitwirken, Sicherheit und Support](#mitwirken-sicherheit-und-support)
- [Herkunft und Lizenz](#herkunft-und-lizenz)

## Schnellstart mit Docker

Du brauchst Docker mit Compose v2 auf Linux, macOS oder Windows (WSL2). Zwei Gigabyte Arbeitsspeicher reichen für den Anfang.

```bash
git clone https://github.com/TingelTangelBob/SoloOffice.git
cd SoloOffice
./deploy-instance.sh
```

Danach läuft die Instanz unter `http://localhost:8080`. Das Skript fragt Instanzname und Ports ab, erzeugt sichere Passwörter und startet die Container.

Bestehende Instanzen verwaltest du so:

```bash
./manage-instances.sh list
./manage-instances.sh start <name>
./manage-instances.sh verify <name>
./manage-instances.sh update <name>
```

`update` legt vorher ein Backup an, baut die Container neu und prüft anschließend unter anderem Migrationsstand und Mandantentrennung. Für eine öffentlich erreichbare Instanz brauchst du zusätzlich einen Reverse Proxy mit TLS, eine sichere Geheimnisverwaltung und externe Backups. Alles Weitere steht in der [Self-Hosting-Anleitung](docs/self-hosting.md). Keine Zugangsdaten oder Schlüssel in Git einchecken.

**Lieber erst schauen?** Die [Demo](https://demo.solooffice.de) läuft ohne Anmeldung im Browser. Änderungen bleiben dort lokal gespeichert und werden nicht übertragen.

## Funktionen

### Rechnungen und Geschäftsabläufe

- Kunden mit Profilseite, kundenspezifischen Stundensätzen und Vorlagen für Leistungen und Material
- Angebote mit Status, Umwandlung in Rechnungen und Übernahme in Aufträge
- Rechnungen mit Positionen, Rabatten, Steuerprofilen, Teilzahlungen, PDF-Ausgabe und E-Mail-Versand
- Gutschriften mit Bezug zur Ursprungsrechnung, wiederkehrende Rechnungen und Mahnwesen in drei Stufen mit optionalen Gebühren und Verzugszinsen
- Aufträge mit Zeiterfassung, Kalender mit Monats-, Wochen- und Tagesansicht
- Begriffe nach Branche: Kunden, Mandanten, Patienten, Klienten oder Schüler
- **Erweiterung Kurse & Unterricht:** Gruppen mit Teilnehmern, Terminen und Anwesenheit, Monatsbeiträge als Rechnungen und SEPA-Lastschriftdateien, siehe [Kurse und Unterricht](docs/kurse-unterricht.md)
- **Erweiterung Shop-Anbindung:** Bestellungen aus WooCommerce und Shopify oder über eine [offene Schnittstelle](docs/shop-schnittstelle.md) werden zu Rechnungen, bisher nicht mit echten Shops erprobt

### E-Rechnungen und Belege

- **Ausgang:** XRechnung 3.0 als XML und ZUGFeRD 2.1 (Profil EN 16931) als PDF/A-3 mit eingebettetem `factur-x.xml`, inklusive Kleinunternehmerregelung nach § 19 UStG, Reverse-Charge und Leitweg-ID
- **Eingang:** XRechnung- und CII-Dateien sowie eingebettete XML aus ZUGFeRD- und Factur-X-PDFs einlesen, auf zentrale Pflichtfelder prüfen, mit SHA-256-Prüfsumme archivieren und Kunden zuordnen
- **Belege:** lokale Texterkennung für PDF, JPG, PNG und WEBP. Erkannte Werte sind Vorschläge, die du vor der Übernahme prüfst.

Einzelheiten zur Prüfung stehen in [E-Rechnungsvalidierung](docs/e-rechnung-validation.md).

### EÜR, Steuern und Auswertungen

<img align="right" src="docs/assets/euer-in-drei-schritten.gif" width="220" alt="Animation: Kontoauszug einlesen, Umsätze Rechnungen und Belegen zuordnen, EÜR für März mit Überschuss">

- **EÜR-Assistent:** Kontoauszug als CSV oder Excel einlesen (Sparkasse und Volksbank werden automatisch erkannt, andere Banken einmal zuordnen), Umsätze Rechnungen und Belegen zuordnen, Umbuchungen aussortieren
- **Stripe-Import:** Zahlung als Einnahme, Gebühr als eigene Ausgabe, doppelte Importe werden erkannt
- Einnahmen und Ausgaben nach Zahlungsdatum, Teilzahlungen, Storno statt Löschen und Änderungshistorie
- **Anlagenverzeichnis:** lineare AfA, GWG-Sofortabschreibung, Sammelposten und digitale Wirtschaftsgüter
- Prüfhinweise, Steuerprognose, Umsatzsteuerübersicht, Auswertungen je Monat und Kategorie, Export als CSV, JSON oder PDF
- Kein ELSTER und kein DATEV-Export (DATEV steht auf der Roadmap)

Diese Bereiche erstellen vorbereitende Unterlagen. Die steuerliche Würdigung bleibt bei dir und deiner Kanzlei.

<br clear="right">

### Einrichtung, Datenübernahme und Betrieb

- Geführte Ersteinrichtung für Firmendaten, Rechnungseinstellungen und Module
- Datenübernahme aus Excel, CSV, TSV, Text und JSON mit Spaltenzuordnung, Vorschau, Summenkontrolle und Rückgängig bis zum Abschluss des Umzugs
- Mehrere Workspaces mit Einladungen und Rollen (Besitzer, Administrator, Mitarbeiter, Leserechte)
- Workspace-Trennung durch PostgreSQL Row-Level Security, Backups je Workspace als JSON oder ZIP
- Helles und dunkles Farbschema, responsive Oberfläche für Desktop und Handy

## Screenshots

Alle Aufnahmen zeigen die Demo mit Beispieldaten (v1.0.0-beta.1.10). Sie liegen unter [`docs/screenshots/`](docs/screenshots/) und entstehen reproduzierbar mit [`scripts/readme-screenshots.mjs`](scripts/readme-screenshots.mjs).

| Rechnungen | Neue Rechnung |
| --- | --- |
| <img src="docs/screenshots/rechnungen.png" alt="Rechnungsliste mit Status- und Zeitraumfiltern"> | <img src="docs/screenshots/rechnung-erstellen.png" alt="Dialog zum Erstellen einer neuen Rechnung"> |

| EÜR | EÜR starten mit dem Kontoauszug |
| --- | --- |
| <img src="docs/screenshots/euer.png" alt="Einnahmenüberschussrechnung mit Monatsübersicht"> | <img src="docs/screenshots/euer-start.png" alt="EÜR-Assistent in drei Schritten: Kontoauszug, Zuordnen, Abschluss"> |

| Belege | E-Rechnungseingang |
| --- | --- |
| <img src="docs/screenshots/belege.png" alt="Belegübersicht mit lokaler Erkennung und Plausibilitätsstatus"> | <img src="docs/screenshots/e-rechnungseingang.png" alt="Eingegangene XRechnung- und CII-Dateien mit Prüfstatus"> |

<details>
<summary><strong>Weitere Ansichten</strong>: Aufträge, Kalender, Anlagen, Auswertungen, Datenübernahme, Handy</summary>

| Aufträge | Kalender |
| --- | --- |
| <img src="docs/screenshots/auftraege.png" alt="Auftragsmanagement mit Statuskarten und erfassten Stunden"> | <img src="docs/screenshots/kalender.png" alt="Monatsansicht des Kalenders mit Terminen"> |

| Anlagenverzeichnis | Auswertungen |
| --- | --- |
| <img src="docs/screenshots/anlagen.png" alt="Anlagenverzeichnis mit Anschaffungskosten und AfA des Jahres"> | <img src="docs/screenshots/auswertungen.png" alt="Auswertungen mit Kennzahlen und Einnahmen und Ausgaben pro Monat"> |

| Datenübernahme | Übersicht im Dunkelmodus |
| --- | --- |
| <img src="docs/screenshots/datenuebernahme.png" alt="Datenübernahme mit Datei-Upload und Umzugsstichtag"> | <img src="docs/screenshots/uebersicht-dunkel.png" alt="Übersicht im Dunkelmodus"> |

<p>
<img src="docs/screenshots/mobil-uebersicht.png" alt="Übersicht auf dem Handy" width="260">
<img src="docs/screenshots/mobil-rechnungen.png" alt="Rechnungsliste auf dem Handy" width="260">
<img src="docs/screenshots/mobil-euer.png" alt="EÜR auf dem Handy" width="260">
</p>

</details>

## Architektur

| Bereich | Technologie |
| --- | --- |
| Frontend | React 18, TypeScript, Vite 8, Tailwind CSS 3 |
| Backend | Node.js 22, Express, ES-Module |
| Datenbank | PostgreSQL 15 mit Migrationen und Row-Level Security |
| Dokumente | jsPDF, pdf-lib, PDFKit sowie Generatoren für XRechnung und ZUGFeRD |
| Belegerkennung | Tesseract im Backend-Container, ohne externen OCR-Dienst |
| Betrieb | Docker Compose mit Datenbank, Backend und Frontend |

Die Abgrenzung der optionalen SaaS-Control-Plane beschreibt [SaaS-Control-Plane](docs/saas-control-plane.md).

## Stand und Grenzen

Noch offen oder bewusst nicht enthalten:

- [ ] Zustellung der E-Mails über eine echte Domain: bisher nur mit Test-Postfach nachgewiesen, bitte nach der Einrichtung eine Testmail senden
- [ ] Unabhängige steuerfachliche Prüfung der Umsatzsteuer-Kennzahlen gegen die amtlichen Vordrucke 2026
- [ ] Regulärer Start des gehosteten Angebots (bis dahin geschlossene Beta)
- [ ] DATEV-Export
- Nicht enthalten: ELSTER-Übertragung, Live-Bankverbindung (Kontoauszüge kommen als Datei), Kassenbuch und doppelte Buchführung

Was für v1.0.3 geprüft wurde und was offen ist, steht in der [Release-Prüfung](docs/manual-release-checklist.md). Den aktuellen Versionsstand zeigen die [Releases](https://github.com/TingelTangelBob/SoloOffice/releases), die Pläne die [Roadmap](https://solooffice.de/roadmap/).

## Tests und Qualität

- **CI bei jedem Push und Pull Request:** Frontend- und Backend-Regressionstests, statische Sicherheits- und Betriebsprüfungen, Abhängigkeitsprüfung, Compose-Laufzeitprüfung sowie Migrationen und Workspace-RLS gegen PostgreSQL 15.
- **XRechnung mit KoSIT:** Der offizielle Validator (1.6.3, Regelwerk XRechnung 3.0.2) prüft drei vom Anwendungsgenerator erzeugte Beispielrechnungen: Regelbesteuerung mit mehreren Steuersätzen, Kleinunternehmer und Auslandskunde. Alle drei werden angenommen. Lokal: `npm run test:xrechnung` (Java 11+).

Details und Grenzen stehen in [Automatisierte Tests](docs/automated-tests.md). Automatisierte Prüfungen ersetzen keine manuelle Fachabnahme, SMTP-Zustellung oder OCR-Qualitätsprüfung.

## Mitwirken, Sicherheit und Support

- **Fehler melden oder Ideen teilen:** [Issues](https://github.com/TingelTangelBob/SoloOffice/issues/new/choose) für reproduzierbare Fehler, [Discussions](https://github.com/TingelTangelBob/SoloOffice/discussions) für Fragen und Ideen.
- **Mitwirken:** Bitte zuerst [CONTRIBUTING.md](CONTRIBUTING.md) lesen. Beiträge erscheinen unter AGPL-3.0.
- **Sicherheitslücken** bitte nicht öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben.
- **Umgang miteinander:** [Verhaltenskodex](CODE_OF_CONDUCT.md).

Eine Support-Zusage für selbst gehostete Instanzen gibt es nicht. Wenn dir SoloOffice gefällt, hilft ein ⭐ anderen, das Projekt zu finden.

<a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives" height="20"></a>

## Herkunft und Lizenz

SoloOffice ist eine Fork-Weiterentwicklung der AGPL-v3-lizenzierten Codebasis von Belego, das inzwischen unter dem Namen [OpenBills](https://github.com/jnamyslo/OpenBills) weitergeführt wird. Der ursprüngliche Copyright-Vermerk und die Lizenzbedingungen bleiben erhalten; Einzelheiten stehen in [NOTICE.md](NOTICE.md).

SoloOffice steht unter der [GNU Affero General Public License v3.0](LICENSE). Wer eine geänderte Fassung als Dienst im Netz anbietet, muss den Quelltext dieser Fassung den Nutzern zugänglich machen.
