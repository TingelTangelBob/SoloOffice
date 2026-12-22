# E-Rechnungs-Validierung

SoloOffice prüft lokal, ob erzeugtes XRechnung- und ZUGFeRD-XML wohlgeformt ist
und zentrale Pflichtfelder enthält. Das ersetzt keine fachliche Prüfung gegen
die Referenzregeln.

Vor einer produktiven Freigabe sind mindestens diese Fälle mit den offiziellen
Validatoren zu prüfen:

1. Regelbesteuerung mit mehreren Steuersätzen
2. Kleinunternehmerregelung nach § 19 UStG
3. Auslandskunde mit abweichendem ISO-Ländercode
4. Sonderzeichen wie `&`, `<` und `>` in Firmen-, Kunden- und Positionstexten
5. B2G-Rechnung mit Leitweg-ID
6. ZUGFeRD-PDF mit `factur-x.xml`, XMP, ICC-OutputIntent und eingebetteten Schriften

Die Anwendung lädt keine Validatoren oder Prüfkonfigurationen zur Laufzeit aus
dem Internet. Die externe XRechnungsprüfung steckt vollständig in einem
gemeinsamen Skript, `scripts/validate-xrechnung.sh`. CI und lokale Ausführung
rufen dasselbe Skript auf; im Workflow steht keine eigene Validierungslogik.

## Prüfung ausführen

```bash
npm ci                      # einmalig, der Generator braucht die Abhängigkeiten
npm run test:xrechnung      # erzeugt die Beispielrechnungen und prüft sie mit KoSIT
npm run test:xrechnung:report  # nur die Meldungslogik (ohne Java und Netzwerk)
```

Voraussetzungen lokal: Java 11 oder neuer (die CI nutzt Temurin 17), Node.js,
`curl` und `unzip`. Eigene Dateien lassen sich so prüfen:
`bash scripts/validate-xrechnung.sh pfad/zur/rechnung.xml`.

Das Skript lädt Validator und Konfiguration beim ersten Lauf in ein Cache-
Verzeichnis außerhalb des Repositorys (`~/.cache/solooffice/kosit-1.6.3-xrechnung-2026-08-31`,
überschreibbar mit `XRECHNUNG_CACHE_DIR`) und prüft die SHA-256-Summen bei
**jedem** Lauf, auch für gecachte Dateien. Eine abweichende Datei wird
verworfen. Fixtures und Prüfberichte (XML und HTML je Rechnung) liegen unter
`.test-dist/xrechnung` (überschreibbar mit `XRECHNUNG_WORK_DIR`); beides ist
nicht im Git. In der CI liegt der Cache unter `$RUNNER_TEMP/kosit` und wird mit
`actions/cache` (Schlüssel `kosit-validator-1.6.3-xrechnung-2026-08-31`)
wiederverwendet; bei Fehlern lädt die CI die Berichte als Artefakt hoch.

| Exit-Code | Bedeutung |
|---|---|
| 0 | alle Rechnungen angenommen (oder mit `--skip-if-missing` übersprungen) |
| 1 | mindestens eine Rechnung abgelehnt |
| 2 | falscher Aufruf |
| 3 | Werkzeug fehlt oder lässt sich nicht laden (Java < 11, Download, Prüfsumme, `node_modules`) |

Bei abgelehnten Rechnungen steht je Fehler die Datei, die Regel-ID, die
Fundstelle (Zeile, soweit der Validator sie liefert, sonst XPath) und der
Hinweis in der Ausgabe, in GitHub Actions zusätzlich als Annotation:

```text
✘ regelbesteuerung-mehrere-steuersaetze.xml: abgelehnt (1 Fehler, 0 Warnung(en))
  1. Regel:    BR-DE-15
     Stelle:   /Invoice[1]/cbc:BuyerReference[1]
     Schritt:  val-sch.1
     Hinweis:  [BR-DE-15] Die Käufer-Referenz fehlt.
```

### Optionaler Pre-Push-Hook

```bash
git config core.hooksPath scripts/githooks   # aktivieren (nur dieses Repository)
git config --unset core.hooksPath            # wieder deaktivieren
SKIP_XRECHNUNG_CHECK=1 git push              # einmalig überspringen
```

Der Hook ruft das Skript mit `--skip-if-missing` auf. Fehlt Java 11+, der
Validator, das Netzwerk oder `node_modules`, warnt er auf Deutsch und lässt den
Push durch. Nur eine tatsächlich abgelehnte Rechnung blockiert den Push.

Der Cache darf die Downloads wiederverwenden. Validator, Konfiguration und
erzeugte Rechnungen werden nicht ins Repository übernommen.

Die Prüfung baut 15 Beispielbelege mit dem Anwendungsgenerator, darunter
mehrere Steuersätze, Kleinunternehmer nach § 19 UStG, Sonderzeichen, Rabatte,
Gutschrift, Reverse Charge, EU- und Drittlandskunden, Ausfuhr, Steuerbefreiung
und Nullsteuersatz (`scripts/generate-xrechnung-fixtures.ts`). Sie nutzt den offiziellen
[KoSIT-Validator v1.6.3](https://github.com/itplr-kosit/validator/releases/tag/v1.6.3)
und die [XRechnung-Konfiguration v2026-08-31](https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/tag/v2026-08-31)
für XRechnung 3.0.2.

## ZUGFeRD prüfen

```bash
npm run test:zugferd
```

Der Generator legt dieselben Fälle auch als ZUGFeRD-PDF ab, und
`scripts/validate-zugferd.sh` prüft sie mit Mustang 2.27.0 (feste Version, SHA-256-Summe). Mustang prüft das
eingebettete XML gegen die Regeln der EN 16931 und das PDF mit veraPDF auf
PDF/A-3. Die CI führt den Schritt bei jeder Änderung aus. Mustang meldet auch
bei ungültigen Dateien den Exit-Code 0, das Skript wertet deshalb den Bericht aus.

Mustang ist eine verbreitete Open-Source-Referenz, aber keine amtliche Prüfstelle.

## Eingehende Rechnungen

Unter „Belege → E-Rechnungen“ liest SoloOffice XML direkt ein. Bei PDFs
extrahiert das Backend den XML-Anhang lokal mit Poppler (`pdfdetach`).
Vorrang haben `factur-x.xml`, `zugferd-invoice.xml`, `zugferd.xml` und
`xrechnung.xml`. Andernfalls kommt ein einzelner XML-Anhang infrage.
Bei Mehrdeutigkeit ist die Rechnungs-XML separat einzureichen.
Für die Originaldatei und für die entpackte XML gelten jeweils 10 MB.

Der Eingang liest die Kopfdaten aus CII und UBL Invoice. Er prüft
Rechnungsnummer, Datum und Währung. Fehlende Pflichtfelder werden am
archivierten Original vermerkt. PDF und XML werden inhaltlich nicht
miteinander abgeglichen. Der Import löst keine Buchung aus.
Die browserbasierte Demo simuliert den XML-Eingang mit Beispieldaten.
