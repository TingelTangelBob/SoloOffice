# Sicherheit

## Eine Sicherheitslücke melden

Bitte melde Sicherheitslücken **nicht** in öffentlichen Issues, Discussions oder Pull Requests.

Nutze stattdessen [„Report a vulnerability“](https://github.com/TingelTangelBob/SoloOffice/security/advisories/new) auf GitHub oder schreib an **info@solooffice.de** mit dem Betreff „Sicherheit“. Hilfreich sind:

- betroffene Version (Release-Tag oder Commit) und Betriebsart (selbst gehostet, gehostete Beta oder Demo)
- Schritte zum Nachstellen und die erwartete und die tatsächliche Wirkung
- wenn vorhanden ein Vorschlag zur Behebung

Wir bestätigen den Eingang so bald wie möglich und halten dich über die Behebung auf dem Laufenden. Bitte gib uns Zeit für einen Fix, bevor du Details veröffentlichst. Wer möchte, wird in den Release-Notizen genannt.

## Unterstützte Versionen

SoloOffice ist eine Beta. Sicherheitskorrekturen erscheinen nur für den jeweils neuesten Stand auf `main` und im neuesten [Release](https://github.com/TingelTangelBob/SoloOffice/releases). Selbst gehostete Instanzen bitte mit `./manage-instances.sh update <name>` aktuell halten.

## Bitte nicht

- keine Tests gegen fremde Instanzen oder gegen app.solooffice.de, die Daten anderer Nutzer berühren oder den Betrieb stören
- keine echten Kunden-, Rechnungs- oder Zugangsdaten in Meldungen
