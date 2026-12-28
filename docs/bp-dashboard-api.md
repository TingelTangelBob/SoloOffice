# BP-Dashboard-Schnittstelle (`bp-dashboard/v1`)

Über diese Schnittstelle holt das BP-Dashboard Kunden, Kennzahlen, Tickets und Beta-Anfragen aus der Fachapp ab, beantwortet Tickets, entscheidet Beta-Anfragen und legt Workspaces an, sperrt, entsperrt oder löscht sie nach Vertragsende. Sie löst die Dashboard-API der Control Plane ab. Grundlage sind der Plan „Control Plane ablösen“ und der Vertrag „Erweiterung `bp-dashboard/v1`“ vom 02.12.2026. Tarif, Abo und Zahlung bleiben vorerst in der Control Plane.

Nur der gehostete Betrieb braucht sie. Self-Hosting-Installationen lassen sie aus.

## Aufbau

- Die Schnittstelle ist ein **eigener Listener** (`backend/bpDashboardListener.js`) mit eigenem Express-Objekt. Sie hängt nicht an der öffentlichen API, und der Reverse-Proxy reicht sie nicht nach außen durch.
- **Ohne Container** lauscht sie standardmäßig auf `127.0.0.1`. **Im Container** lauscht sie auf Port 3012 aller Adressen. Compose veröffentlicht diesen Port nur auf `127.0.0.1` des Servers, siehe `docker-compose.saas.yml`. Das Dashboard erreicht ihn per SSH-Tunnel.
- Es gibt **zwei getrennte Schlüssel**. Der Leseschlüssel gilt für alle lesenden Endpunkte (`GET /kunden`, `GET /kennzahlen`, `GET /tickets*`, `GET /beta-anfragen`). Der Administrationsschlüssel gilt für alles, was etwas ändert, und für `/workspaces*` und `/loeschungen*`. Ein Schlüssel öffnet nie die Endpunkte des anderen. Die Fachapp kennt von beiden nur den SHA-256-Hash. Die Schlüssel selbst liegen ausschließlich im BP-Dashboard.
- Das Ratenlimit liegt bei 600 Anfragen pro Minute und wird nur im Prozessspeicher gezählt.
- Jede Antwort trägt `Cache-Control: no-store`. Fehler kommen ohne Details zurück: `unauthorized`, `invalid_request`, `not_found`, `conflict`, `internal_error`.

## Endpunkte

Basis: `/api/bp-dashboard/v1`, Authentifizierung mit `Authorization: Bearer <Schlüssel>`.

| Methode und Pfad | Schlüssel | Antwort |
|---|---|---|
| `GET /kunden?cursor=<uuid>` | Lesen | `{ verfuegbar: true, kunden: [{ id, name, email, erstellt, zuletztAktiv }], nextCursor }`, höchstens 200 pro Seite |
| `GET /kennzahlen` | Lesen | `dashboard-kennzahlen/v1` (wie bisher von der Control Plane), siehe unten |
| `GET /workspaces` | Administration | `{ workspaces: [{ id, name, status }] }`, höchstens 500 |
| `POST /workspaces/anlegen` | Administration | Body `{ accountId, reason, akteur, vorgangId? }`, Antwort `{ status: 'created' \| 'exists' \| 'in_progress' \| 'skipped' \| 'failed', grund, workspaceId }` |
| `POST /workspaces/:id/status` | Administration | Body `{ vorgangId, reason, status: 'active' \| 'suspended', akteur }`, Antwort `{ verfuegbar: true, vorgangId, workspace: { id, status } }` |
| `GET /loeschungen` | Administration | `{ abrechnungAktiv, eintraege: [{ id, name, email, grund: 'gekuendigt' \| 'nicht_bezahlt', vertragsende, loeschbarAb, loeschenBis, faellig, zuletztAktiv }] }`, älteste zuerst |
| `POST /loeschungen/:id` | Administration | Body `{ vorgangId, name, akteur }`, Antwort `{ geloescht: true, vorgangId, workspaceId }` |
| `GET /tickets?offset=<n>` | Lesen | `{ verfuegbar: true, tickets: Ticket[], total, limit: 200, offset }`, neueste Änderung zuerst |
| `GET /tickets/:id` | Lesen | `{ verfuegbar: true, ticket: Ticket, nachrichten: [{ id, authorType, authorName, body, createdAt }] }` |
| `POST /tickets/:id/nachrichten` | Administration | Body `{ body, benachrichtigen? }`, Antwort `201` mit Detail, `nachrichtId` und `mail` |
| `PATCH /tickets/:id` | Administration | Body `{ status: 'open' \| 'pending' \| 'resolved', benachrichtigen? }`, Antwort Detail mit `mail` |
| `GET /beta-anfragen?status=offen\|angenommen\|abgelehnt\|alle&offset=<n>` | Lesen | `{ anfragen: Anfrage[], weiter: number \| null }`, höchstens 200 pro Seite, neueste zuerst |
| `POST /beta-anfragen/:id/entscheidung` | Administration | Body `{ vorgangId, entscheidung: 'annehmen' \| 'ablehnen', akteur, absageMail? }`, Antwort `{ anfrage: Anfrage }` |
| `POST /beta-anfragen/:id/einladung-erneut` | Administration | Body `{ vorgangId, akteur }`, Antwort `{ anfrage: Anfrage }` |

- **Kunden:** Ein Kunde ist ein Workspace, so festgelegt in Entscheidung E1. `email` ist die Adresse des Eigentümers. Ist der Eigentümer noch nicht angemeldet, bleibt `email` leer.
- **Sperren:** Die Fachapp setzt den Status in einer Datenbanktransaktion und ruft dabei nichts außerhalb auf. `vorgangId` dient als Idempotenz-Schlüssel (`bp-dashboard:<vorgangId>`). Dieselbe `vorgangId` mit gleichem Inhalt wird als Wiederholung behandelt. Dieselbe `vorgangId` mit anderem Inhalt ergibt `409`. Ein unbekannter Workspace ergibt `404`. Gesperrte Workspaces bleiben lesbar und exportierbar.
- **Löschliste (AGB 9.4):** `GET /loeschungen` nennt Workspaces, deren Abo beendet ist und die im Lesemodus stehen. Eine abgelaufene Testphase oder Beta ohne Buchung gehört nicht dazu: Diese Daten bleiben im Lesemodus, bis der Vertrag gekündigt wird (AGB 4.6). Löschbar sind sie 30 Tage nach Beginn des Lesemodus. **Von selbst löscht die Fachapp nichts.** `POST /loeschungen/:id` löscht genau einen Workspace endgültig, samt Benutzerkonten, die nur zu ihm gehörten.
  - `name` muss dem Namen des Workspaces entsprechen, sonst `400`.
  - Vorher holt die Fachapp den Stand frisch bei Stripe. Läuft ein Abo oder ein Bezahlvorgang, ist die Frist nicht vorbei oder hat der Betreiber von Hand entsperrt, kommt `409`. Ist Stripe nicht erreichbar, wird nicht gelöscht.
  - Dieselbe `vorgangId` mit gleichem Inhalt ist eine Wiederholung. Als Nachweis bleibt ein Eintrag in `control_plane_audit_events` ohne Namen und Adressen.
  - Serverseitige Datensicherungen enthalten die Daten, bis sie nach 30 Tagen ablaufen. Damit die Zusage der AGB hält, sollte die Löschung am Tag der Fälligkeit bestätigt werden. Fällige Einträge meldet `GET /kennzahlen` als Warnung `loeschung_faellig`.
- **Kennzahlen:** Dieselben Kennzahl-IDs wie `control-plane/src/dashboardKennzahlen.js`, damit das Dashboard nur die Quelle umschaltet. Aus der Fachapp kommen `konten_aktiv`, `konten_neu_30t` (mit Vorperiode), `workspaces_aktiv` (ein Kundenkonto ist ein Workspace), `fachapp_nutzer_aktiv_30t` und `tickets_offen`. `abos_laufend`, `mrr_naeherung`, `einnahmen_monat`, `postfach_ungelesen` und `backup_letztes` liefern `wert: null` mit Hinweis, weil die Daten nicht in der Fachapp liegen. Warnungen: `tickets_wartend`, `workspace_fehler` (fehlgeschlagene oder hängende Anlage nach der Registrierung), `beta_anfragen_offen` (info). Fällt eine Abfrage aus, wird nur ihr Wert `null` und es kommt eine `info`-Warnung. Umgebung aus `DASHBOARD_KENNZAHLEN_UMGEBUNG`, sonst aus dem Host von `APP_BASE_URL`; Version aus `SOLOOFFICE_VERSION`.
- **Workspace anlegen:** `accountId` ist eine Workspace-ID aus `/kunden` (Antwort `exists`) oder die ID einer Registrierung (Tabelle `signup_registrations`). Ist die ID unbekannt oder die Adresse noch nicht bestätigt, kommt wie bisher bei der Control Plane `skipped` mit `grund: 'account_not_ready'`. Sonst legt die Fachapp den Workspace an, idempotent je Registrierung, und schickt die Eigentümer-Einladung (`created`). Eine fehlgeschlagene Anlage wird frühestens nach 30 Sekunden erneut versucht (`failed` mit Fehlercode in `grund`). `vorgangId` ist optional (das Dashboard schickt sie derzeit nicht); gleiche `vorgangId` mit anderem Inhalt ergibt `409`.
- **Tickets:** Die Fachapp führt die Tickets selbst (Migration 067, Tabellen `support_tickets`, `support_messages`, `support_templates`). `Ticket` hat die Felder `id`, `ticketNumber`, `reference` (`T-<n>`), `accountId` (Workspace-ID wie bei `/kunden`), `subject`, `status` (`open`, `pending`, `resolved`, `closed`), `priority`, `category`, `source`, `requesterEmail`, `requesterName`, `funktion` (Seite der Fachapp, von der die Anfrage kam), `createdAt`, `updatedAt`. Maßgeblich sind die zod-Schemas `soTicket`, `soListe` und `soDetail` im Dashboard (`apps/api/src/workspaces/supportAnschluesse.ts`).
  - Eine Betreiberantwort setzt das Ticket auf `pending`, außer es ist schon gelöst oder geschlossen. Eine Kundenantwort öffnet es wieder (`open`).
  - Mails an den Kunden: Beim neuen Ticket geht immer eine Eingangsbestätigung raus. Antwort und „gelöst“ gehen nur bei `benachrichtigen: true` raus. Das Dashboard verschickt Antworten in der Regel selbst und schickt `false`. Versendet wird über den Mailserver der Instanz (`SMTP_HOST`), immer nach dem Commit. Ein Mailfehler ändert am Ticket nichts.
  - Der Listener liest Tickets aller Workspaces über einen transaktionslokalen Betreiberschalter (`app.operator_scope`). Aus einer Kundensitzung gilt die übliche Workspace-RLS.
  - In der Fachapp ist der Support-Bereich sichtbar, sobald der Listener eingerichtet ist. `SUPPORT_TICKETS_ENABLED=true|false` überschreibt das.
- **Beta-Anfragen:** Das Formular der Website schickt an `POST /api/signup/beta-request` der Fachapp. Die Fachapp speichert die Anfrage (Migration 068, Tabelle `beta_requests`), schickt eine Mail an `BETA_REQUEST_EMAIL` (Reply-To ist der Interessent) und eine Bestätigung an den Interessenten, höchstens eine je Adresse und 24 Stunden. `Anfrage` hat die Felder `id`, `art` (`einladung`, `warteliste`), `email`, `nutzung` (`allein`, `team` oder `null`), `nachricht`, `status` (`offen`, `angenommen`, `abgelehnt`), `erstellt`, `entschieden`, `entschiedenVon`, `einladungVersendet`, `einladungGueltigBis`, `einladungEingeloest`.
  - `annehmen` erzeugt einen Einladungscode, 14 Tage gültig und einmal nutzbar. Gespeichert wird nur der SHA-256-Hash (Tabelle `registration_invites`). Der Interessent bekommt `<APP_BASE_URL>/?einladung=<code>`. Löst er ihn bei der Registrierung ein, steht die Zeit in `einladungEingeloest`.
  - `ablehnen` schickt nur bei `absageMail: true` eine kurze Absage.
  - `einladung-erneut` gilt nur für angenommene, noch nicht eingelöste Anfragen. Der alte Code wird ungültig. Sonst `409`.
  - Idempotenz über `vorgangId` (Tabelle `beta_request_operations`): gleiche `vorgangId` mit gleichem Inhalt ist eine Wiederholung ohne neue Mail, mit anderem Inhalt `409`. Eine schon anders entschiedene Anfrage ergibt `409`.
  - Mails gehen erst nach dem Commit raus. Scheitert die Einladungsmail, bleibt die Entscheidung stehen und `einladungVersendet` leer; `einladung-erneut` holt sie nach.
- **Registrierung:** Läuft ohne Control Plane in der Fachapp (`/api/signup/*`, Tabelle `signup_registrations`): Adresse bestätigen, danach legt die Fachapp den Workspace direkt an und schickt die Eigentümer-Einladung. Es gibt keinen Checkout. Für solche Workspaces zeigt „Tarif & Abrechnung“ „Abrechnung folgt“, bis Tarif und Zahlung eingerichtet sind. Schalter: `SIGNUP_ENABLED`, `SIGNUP_REGISTRATION_MODE` (`invite_only` oder `open`). Ohne `SIGNUP_ENABLED` gilt: im gehosteten Betrieb an (`SOLOOFFICE_HOSTED=true`, fest in `docker-compose.saas.yml`), sonst aus.

## Einrichten auf dem Server

1. Die beiden Schlüssel auf dem Server erzeugen und nur ihre Hashes in die Instanz-Umgebung schreiben. Die Schlüssel selbst nie ins Terminal oder in Logs ausgeben. Ein Beispiel, das die Schlüssel in Dateien mit Modus 600 ablegt:

   ```bash
   umask 077
   openssl rand -hex 32 > bp-dashboard-lesen.key
   openssl rand -hex 32 > bp-dashboard-admin.key
   printf 'BP_DASHBOARD_READ_TOKEN_SHA256=%s\n' "$(tr -d '\n' < bp-dashboard-lesen.key | sha256sum | cut -d' ' -f1)"
   printf 'BP_DASHBOARD_ADMIN_TOKEN_SHA256=%s\n' "$(tr -d '\n' < bp-dashboard-admin.key | sha256sum | cut -d' ' -f1)"
   ```

2. `BP_DASHBOARD_HOST_PORT` je Instanz festlegen. Staging und Prod brauchen verschiedene Ports.
3. Den Stack neu starten. Im Log steht danach `BP-Dashboard-Listener gestartet`.
4. Im BP-Dashboard Folgendes eintragen:
   - `PRODUKT_SOLOOFFICE_API_ORIGIN` auf den Tunnel-Endpunkt setzen.
   - Den Leseschlüssel als Zugang `daten` hinterlegen.
   - Den Administrationsschlüssel als Zugang `administration` hinterlegen.
   - Danach die Schlüsseldateien auf dem Server löschen.

## Variablen

| Variable | Bedeutung |
|---|---|
| `BP_DASHBOARD_READ_TOKEN_SHA256` | Hash des Leseschlüssels. Ist er leer, bleibt der Listener aus. |
| `BP_DASHBOARD_ADMIN_TOKEN_SHA256` | Hash des Administrationsschlüssels. Ist er leer, gibt es nur lesende Endpunkte. Er muss sich vom Lese-Hash unterscheiden. |
| `BP_DASHBOARD_PORT` | Port des Listeners. Im Container legt Compose ihn auf 3012 fest. Er darf nicht gleich `PORT` sein. |
| `BP_DASHBOARD_HOST` | Standard `127.0.0.1`. Andere Adressen sind nur mit `BP_DASHBOARD_ALLOW_NON_LOOPBACK=true` erlaubt. |
| `BP_DASHBOARD_HOST_PORT` | Port auf `127.0.0.1` des Servers (nur Compose). Ist er leer, wählt Docker einen freien Port. |
