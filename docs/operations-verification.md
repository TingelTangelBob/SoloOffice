# Automatisierte Instanzprüfung und Updates

**Stand:** 2026-08-30
**Status:** in `manage-instances.sh` integriert

## Schneller Commit-, Push- und Staging-Ablauf

Für einen normalen Änderungsstand bündelt das vorhandene Skript Commit, Push
und optional das Staging-Update:

```bash
bash deploy/solooffice-update-all.sh --message "Beschreibung" --staging
```

Das Skript verwendet keine Zugangsdaten aus dem Repository. Host, SSH-Nutzer,
Schlüssel, Zielverzeichnis und Instanz können über
`SOLOOFFICE_STAGING_HOST`, `SOLOOFFICE_STAGING_USER`, `SOLOOFFICE_STAGING_KEY`,
`SOLOOFFICE_STAGING_DEPLOY_DIR` und `SOLOOFFICE_STAGING_INSTANCE` gesetzt
werden. Standardmäßig wird der bekannte Staging-Server verwendet.

Der Ablauf ist absichtlich zweistufig: GitHub wird zuerst gepusht, danach wird
derselbe Commit als Archiv übertragen und serverseitig mit
`manage-instances.sh update` gebaut, gesichert und geprüft. So bleibt die
Staging-Instanz exakt auf dem Commit, der auch in GitHub liegt.

In einer eingeschränkten Agentenumgebung müssen `git push`, GitHub-Abfragen und
der Staging-Transfer direkt mit der nötigen Netzwerkfreigabe gestartet werden.
Ein vorheriger Versuch ohne Freigabe ist zu vermeiden, weil er nur einen
vorhersehbaren DNS-Fehler erzeugt. Schlägt ein bereits gestarteter Push dennoch
fehl, wird derselbe Push wiederholt; ein zweiter Commit oder ein erneutes
Staging-Archiv ist dafür nicht nötig. Der direkte Archivtransfer zu Staging
benötigt ebenfalls eine explizite Netzwerkfreigabe, weil dabei Quellcode an den
Server übertragen wird.

Für einen schnellen Standardablauf gilt daher:

1. lokal prüfen und committen;
2. `git push origin main` direkt mit Netzwerkfreigabe ausführen;
3. denselben Commit zur gewünschten Instanz übertragen und prüfen.

## Mailversand einrichten und prüfen

Unter **Einstellungen → E-Mail & Backup → Einrichten & testen** wird ein
Mailanbieter oder ein eigener SMTP-Server eingerichtet. Die Vorlagen füllen
Server, Port und Verschlüsselung aus; die Werte bleiben anpassbar. Ein bereits
gespeichertes Passwort wird nicht zurückgegeben. Ein leeres Passwortfeld
behält es bei; eine neue Eingabe ersetzt es verschlüsselt.

**Verbindung prüfen** verwendet die sichtbaren Eingaben und prüft Verbindung
und Anmeldung, ohne eine Nachricht zu senden. Bei STARTTLS ist die
verschlüsselte Verbindung verpflichtend. Anschließend die Einrichtung speichern
und den Versand aktivieren. **Testmail senden** verwendet den gespeicherten
Stand; als Empfänger ist die eigene Absenderadresse vorbelegt. Die erfolgreiche
Antwort bestätigt die Annahme durch den Mailserver. Der Empfang einschließlich
Spamordner wird anschließend im echten Postfach geprüft.

Rechnungen, Angebote und Zahlungserinnerungen erhalten automatisch eine
BCC-Kopie an die gespeicherte Absenderadresse mit denselben Inhalten und
Anhängen. Ist diese Adresse bereits Empfänger, wird keine zusätzliche Kopie
hinzugefügt. Lehnt der Mailserver nur die Kopie oder einzelne Empfänger ab,
zeigt SoloOffice eine Warnung und behandelt bereits angenommene Nachrichten
weiter als versendet. So führt eine Kopie-Warnung nicht zum Doppelversand.

Der reale Zustellnachweis aus der manuellen Release-Prüfung bleibt erforderlich:
SMTP-Annahme und automatisierte Tests ersetzen keinen Empfangsnachweis bei
GMX/Gmail und keinen SPF-/DKIM-Nachweis.

## Lastprüfung bei großen Rechnungsläufen

Am 21.09.2026 wurde die Staging-Maschine bei der Analyse eines großen
Rechnungslaufs mit sechs Messpunkten über rund eine Minute beobachtet. Der Host
hat 4 vCPU; die Systemlast sank dabei von `0,52` auf `0,19` (1-Minuten-Wert).
Das Backend lag bei etwa `57 MiB` von `1 GiB`, PostgreSQL bei etwa `69 MiB` von
`768 MiB`. Backend und Datenbank lagen fast durchgehend nahe `0 %` CPU; ein
kurzer Backend-Peak von `15,67 %` blieb ohne erkennbare Auswirkung auf die
Hostlast.

Zusätzlich wurden Speicher und Containerzustand geprüft: etwa `4,5 GiB` RAM
waren verfügbar, rund `49 GiB` Speicher frei und der Swap praktisch ungenutzt.
Es gab keine lang laufende oder blockierte Datenbankabfrage. Eine direkte
Zählung der Fachtabellen ist ohne Workspace-Anfragekontext wegen aktivem und
erzwungenem RLS nicht aussagekräftig.

Die Verarbeitung von 494 Rechnungen ist aktuell vor allem durch den Browser
begrenzt: Pro Rechnung wird ein eigener API-Aufruf ausgeführt, vorher wird
clientseitig ein PDF erzeugt und zwischen den Aufrufen liegen bewusst 300 ms.
Das schützt das API-Limit, verlängert den Lauf aber auf mindestens rund 2,5
Minuten plus PDF-Erzeugung. Für deutlich größere Mengen wäre eine serverseitige
Sammelerstellung mit einer gemeinsamen Transaktion und optionaler
Hintergrundwarteschlange der nächste sinnvolle Performance-Schritt.

SoloOffice kann eine laufende Self-Hosting-Instanz technisch prüfen, ohne sich
anzumelden oder Fachdaten zu verändern:

```bash
./manage-instances.sh verify <instanz>
```

Die Prüfung umfasst:

- Dateimodus `600` für beide Instanzdateien;
- gesunde Container für PostgreSQL, Backend und Frontend;
- interne Backend-Readiness mit erreichbarer Datenbank;
- Startseite und `/healthz` über den veröffentlichten Frontend-Port;
- erwartetes `401` für einen anonymen Aufruf von `/api/auth/me` samt
  `X-Request-ID`;
- PostgreSQL-Laufzeitrolle ohne `SUPERUSER` und `BYPASSRLS`;
- ausschließlich erzwungene RLS-Tabellen;
- neuesten registrierten Datenbank-Migrationsstand;
- gleiche Versions- und Commit-Labels für Frontend- und Backend-Image.

GitHub Actions startet mit jedem Commit zusätzlich eine frische vollständige
Compose-Instanz, wartet auf alle drei Healthchecks und führt genau diese
Prüfung gegen den erwarteten Commit aus. Damit werden Containerrechte,
schreibgeschütztes Frontend, Proxy, Migrationen und RLS bereits vor einem
Serverupdate gemeinsam erprobt.

Auf einer ganz frischen Datenbank entzieht die RLS-Migration dem Laufzeitkonto
einmalig seine PostgreSQL-Sonderrechte. Das Backend baut seine Verbindungen
danach innerhalb desselben Containers kontrolliert neu auf; der Container
bleibt dabei stabil und fordert höchstens einen solchen Neustart an.

Ein bestimmter Commit lässt sich zusätzlich erzwingen:

```bash
./manage-instances.sh verify <instanz> <vollständiger-commit-sha>
```

## Gesichertes Update

Nachdem der gewünschte Quellstand im Projektordner liegt, fasst der
Update-Befehl den serverseitigen Ablauf zusammen:

```bash
./manage-instances.sh update <instanz> [vollständiger-commit-sha]
```

Der Befehl verweigert veränderte Git-Arbeitsbäume und Quellstände ohne
eindeutigen Commit. Danach:

1. werden Prüfsummen der geschützten Instanzdateien aufgenommen;
2. wird ein vollständiges Instanzbackup erstellt;
3. werden Frontend und Backend mit Version und Commit als OCI-Image-Labels
   gebaut;
4. werden die laufenden Container erst nach erfolgreichen Builds ersetzt;
5. wird auf gesunde Container gewartet;
6. werden die Instanzdateien erneut per Prüfsumme verglichen;
7. läuft die vollständige technische Instanzprüfung.

Schlägt ein Image-Build fehl, bleiben die laufenden Container unverändert. Ein
fehlgeschlagener Start oder Smoke-Test wird deutlich gemeldet und nicht als
erfolgreiches Update ausgegeben. Datenbankmigrationen werden nicht automatisch
zurückgerollt; dafür bleibt das vorab erzeugte Backup maßgeblich.

## Commit-Nachweis ohne `.git`

Die Datei `BUILD_COMMIT` enthält im normalen Checkout nur einen Git-Platzhalter.
Beim Export mit `git archive` ersetzt Git ihn automatisch durch den exakten
40-stelligen Commit:

```bash
git archive --format=tar <commit> | \
  ssh <server> 'tar -xf - -C /opt/solooffice'
```

Damit kann auch ein Archiv-Deployment ohne `.git` den tatsächlichen Quellstand
ermitteln. Der Update-Befehl übernimmt diesen Wert in beide Images und die
Instanzprüfung vergleicht ihn anschließend.

## Abgrenzung

Die technische Prüfung ersetzt weder Anmeldung mit einem echten Konto noch
SMTP-Zustellung, Fachabläufe, OCR-Qualität, Responsive-Prüfung oder externe
E-Rechnungsvalidatoren. Diese Punkte bleiben in der
[manuellen Release-Checkliste](manual-release-checklist.md) getrennt geführt.

## Anonymer Staging-Smoke-Test

Der lesende Smoke-Test aus `scripts/smoke-staging.mjs` prüft Startseite, Assets,
`/healthz` und den anonymen `401`-Schutz von `/api/auth/me`. Er meldet keine
Zugangsdaten und führt keine Anmeldung oder Schreibaktion aus:

```bash
node scripts/smoke-staging.mjs
```

Eine andere HTTPS-Instanz kann als einzelnes Argument übergeben werden. Der
Build-Commit wird nicht über eine öffentliche HTTP-Antwort veröffentlicht und
muss separat über Server-Image-Labels oder einen freigegebenen Verify belegt
werden.

## Dashboard-Kennzahlen über den Control Plane

SO-41 stellt `GET /api/dashboard/v1/kennzahlen` als getrennten, nur lesenden
Listener bereit. Der Listener ist in der Control Plane implementiert, aber auf
Staging am 02.11.2026 noch nicht aktiv: Port `8101` antwortete nicht und der
Kennzahlenpfad auf dem normalen Control-Plane-Port lieferte `404`. Bis zur
Freigabe bleibt das Dashboard ohne SoloOffice-Kennzahlen.

### Betreiber-Checkliste für Staging

Diese Schritte sind noch nicht auf dem Server ausgeführt:

1. Token mit einem kryptografischen Zufallsgenerator auf dem Mac erzeugen
   (siehe `PROJEKT-KENNZAHLEN.md`). Den Klartext direkt in den geschützten
   Kennzahlenquellen-Eintrag im Dashboard übernehmen. Nicht in Shell-History,
   Logs, Ticket oder Serverdatei ablegen.
2. Den berechneten SHA-256-Wert als
   `DASHBOARD_KENNZAHLEN_TOKEN_SHA256=<SHA256_HEX>` in
   `/opt/solooffice-staging/control-plane/.env` setzen. Nur den Hash auf dem
   Server speichern.
3. In derselben Datei `DASHBOARD_KENNZAHLEN_HOSTPORT=8101` und
   `DASHBOARD_KENNZAHLEN_PORT=3011` setzen. Der Compose-Overlay bindet den
   Hostport nur als `127.0.0.1:8101` ein; den Listener nicht öffentlich
   veröffentlichen.
4. Vor dem Umschalten ein vollständiges Backup erstellen. Den Control Plane
   aus dem freigegebenen Quellstand mit `docker compose config` prüfen und den
   Stack gemäß Betreiber-Deployablauf neu erstellen. Dabei keine vollständige
   Compose-Ausgabe in Tickets oder Logs kopieren.
5. Lesend mit `docker compose ps`, `docker port <CP_CONTAINER> 3011/tcp` und
   `ss -ltnp` prüfen, dass `127.0.0.1:8101` aktiv ist. Ein Aufruf ohne Token
   muss `401` liefern; mit dem nur im Dashboard gehaltenen Token muss der
   Antwortstatus `200` sein.
6. Den Dashboard-SSH-Tunnel einrichten: lokal `127.0.0.1:18702` auf
   Server-Loopback `127.0.0.1:8101` weiterleiten. Als Quelle den Pfad
   `/api/dashboard/v1/kennzahlen` verwenden und „über SSH-Tunnel“ markieren.
   `PROJEKT-KENNZAHLEN.md` beschreibt dafür den Tunnelzugang und die
   Dashboard-Quelle.
7. Im Control-Plane-Verzeichnis `bash deploy/hetzner/verify.sh staging` ausführen. Der
   Verify muss den Loopback-Port und `401` ohne Token bestätigen; anschließend
   einen authentifizierten Testabruf aus dem Dashboard durchführen.

Keine der oben genannten Serveränderungen wurde im Rahmen des Lesetests
ausgeführt. Die Control-Plane-Verifikation prüft Hostport, Hash-Format,
Loopback-Bindung und den anonymen `401`-Status, ohne Hash oder Token
auszugeben.
