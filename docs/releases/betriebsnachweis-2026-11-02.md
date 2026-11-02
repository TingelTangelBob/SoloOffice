# Betriebs- und Release-Nachweis SoloOffice

**Stichtag:** 02.11.2026, ca. 20:18 UTC  
**Umgebung:** SoloOffice Staging (`app.staging.solooffice.de`)  
**Prüfung:** nur lesend; keine Anmeldung und keine Serveränderung

## Quellstand und CI

| Nachweis | Stand |
| --- | --- |
| GitHub `main` | `a9341403f30cfc02228d9e7951687425b907e0e4` (`git ls-remote`) |
| lokaler App-Worktree-Start | derselbe Commit `a934140` |
| Staging-Fachapp | Version `0.9.11`; Image-Labels melden Revision `unknown` |
| CI für `a934140` | drei abgeschlossene Läufe erfolgreich: [SoloOffice CI #41074303464](https://github.com/TingelTangelBob/SoloOffice/actions/runs/41074303464), [Demo-Image #41074303213](https://github.com/TingelTangelBob/SoloOffice/actions/runs/41074303213), [SoloOffice CI #41073855503](https://github.com/TingelTangelBob/SoloOffice/actions/runs/41073855503) |
| GitHub Commit-Status | API meldete `pending` ohne Status-Einträge; maßgeblich sind die oben gelisteten erfolgreichen Check-Runs |
| Control-Plane-Source | der separate Arbeitsstand enthält `205a72a` und steht lokal auf `abf5b64`; der auf Staging laufende CP-Commit konnte serverseitig nicht eindeutig nachgewiesen werden |

Belege: `git ls-remote origin refs/heads/main`; `gh run list` und
`gh api .../check-runs` für `a934140`. Der lesende Serverbericht bestätigt
Frontend und Control Plane als healthy, aber ohne Commit-Label für die
Fachapp-Images.

## Staging-Smoke-Test

Am 02.11.2026 um 20:18:30 UTC bestanden acht anonyme HTTP-Prüfungen:

- `/` und `/healthz`: HTTP 200, Health-Body `ok`
- `/api/auth/me`: HTTP 401 mit `X-Request-ID`
- fünf geladene JS-/CSS-Assets: HTTP 200
- keine Anmeldung und keine Schreibaktion

Die vollständige Ausgabe steht in `_luna/smoke-staging-2026-11-02.txt`.
Öffentlich ist kein Build-Commit-Endpunkt vorhanden; für den laufenden Build
liefern die Server-Image-Labels nur `unknown`. Der Smoke-Test allein beweist
damit keinen Deploy-Commit.

## Kennzahlen-Endpunkt SO-41

Der Control Plane enthält den Listener-Stand `205a72a`. Staging belegt ihn
noch nicht:

- der normale Control-Plane-Endpunkt lieferte für
  `/api/dashboard/v1/kennzahlen` HTTP 404;
- der vorgesehene Loopback-Port `127.0.0.1:8101` war nicht aktiv;
- der bestehende Control-Plane-Listener hing auf einem dynamischen Hostport
  `127.0.0.1:32769` statt auf `8101`.

Der fehlende Server-Hash, der Hostport und die Compose-Neuerstellung sind
Betreiberschritte. Die Checkliste steht in
[`operations-verification.md`](../operations-verification.md#dashboard-kennzahlen-über-den-control-plane).

## Backup, Restore, Monitoring und Rückfall

- **Staging-Backup:** `solooffice-staging-backup.timer` aktiv; täglicher Lauf
  am 02.11.2026 um 03:24:51 UTC erfolgreich (`BACKUP_OK`, `RESTORE_PROBE_OK`).
- **Restore-Probe:** Fachapp und Control-Plane-Zählwerte waren in Probe und
  Quelle identisch. Das verschlüsselte Bundle dieses Laufs war ungefähr
  98 MB groß.
- **Offsite:** nicht eingerichtet. Jeder Lauf meldet, dass die Sicherung nur
  auf demselben Host liegt. Das ist keine Ausfallvorsorge gegen Hostverlust.
- **Monitoring:** Container-Healthchecks und externe HTTP-Healthchecks sind
  belegt. Ein eigener SoloOffice-Monitoring-/Health-Timer oder eine
  Alarmierung ist nicht belegt.
- **Rückfall:** Vor Updates wird ein vollständiges Backup erstellt. Die
  Restore-Anleitung verlangt ein frisches Compose-Projekt bzw. leeres
  PostgreSQL-Volume. Ein automatischer Rollback von Datenbankmigrationen ist
  nicht vorgesehen; ein tatsächlicher Rückfalllauf wurde hier nicht getestet.
- **Historie:** Restore-Proben am 27. und 31.10.2026 schlugen laut
  Serverbericht wegen eines lokalen PostgreSQL-Sockets fehl. Die Läufe vom
  28.–30.10. sowie 01.–02.11. bestanden.

## Lücken und nächste Betreiber-Schritte

1. Den exakten Commit der laufenden App- und CP-Images mit einem Deploy-
   Nachweis festhalten; `unknown` genügt nicht als Release-Provenienz.
2. Für SO-41 Hash und Loopback-Port `8101` setzen, den CP-Stack kontrolliert
   aktualisieren, Tunnelzugriff prüfen und danach `verify.sh staging`
   ausführen.
3. Ein geschütztes Offsite-Ziel einrichten und Übertragungsfehler überwachen.
4. Eine Alarmierung für fehlgeschlagene Backup-/Restore-Proben nachweisen.
5. Einen Rückfall in eine getrennte Testinstanz regelmäßig praktisch
   durchführen; Migrationen werden nicht automatisch zurückgerollt.

## Quellen

- `git ls-remote` und GitHub Actions Check-Runs zum App-Commit `a934140`
- Lesende Staging-HTTP-, SSH-, Container-, Backup-Timer- und Restore-Probe
  vom 02.11.2026
- [`operations-verification.md`](../operations-verification.md)
- [`backup-restore-nachweis.md`](../backup-restore-nachweis.md)
- [`self-hosting.md`](../self-hosting.md)
