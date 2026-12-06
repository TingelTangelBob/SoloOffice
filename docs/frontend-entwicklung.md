# Lokale Frontend-Entwicklung

Der Vite-Dev-Server lädt Änderungen an `src/` sofort im Browser (Hot Reload). Es gibt zwei Betriebsarten. Beide laufen über die Launch-Konfigurationen in `../.claude/launch.json`.

## 1. Demo-Modus (ohne Backend)

Konfiguration `solooffice-demo`, Port 5175. `.env.local` setzt `VITE_DEMO_MODE=true`; alle Daten liegen im localStorage des Browsers. Ansichten über den URL-Hash, z. B. `#invoices`, `#documents/incoming`, `#settings/app`.

Geeignet für reine Oberflächenarbeit. Der Demo-Modus ersetzt weder echte Anmeldung noch Backend-Logik (`src/services/demoApi.ts` bildet sie nach).

## 2. Gegen das Backend des LAN-Testservers

Konfiguration `solooffice-testserver`, Port 5177, echte Anmeldung und echte Daten der Testinstanz.

1. Tunnel öffnen (der Dev-Server erreicht das LAN nicht direkt):

   ```bash
   ssh -f -N -o ExitOnForwardFailure=yes -i ~/.ssh/id_kabot_test \
     -L 127.0.0.1:8090:127.0.0.1:8090 root@192.168.178.127
   ```

2. Läuft der Stack auf dem Testserver nicht (`curl http://127.0.0.1:8090/healthz`), die Container `belego-tor-s-db`, `belego-tor-s-backend`, `belego-tor-s-frontend` in dieser Reihenfolge mit `docker start` starten. Siehe die zentrale Serververwaltung.
3. `solooffice-testserver` starten und `http://localhost:5177` öffnen.

`vite.config.ts` leitet `/api` an `SO_PROXY_TARGET` (in `solooffice-testserver` auf `http://127.0.0.1:8090` gesetzt) weiter und setzt den Origin-Header auf `SO_PROXY_ORIGIN` (Standard `http://localhost:8090`), weil das Backend nur Origins aus `CORS_ORIGIN` zulässt. Ohne `SO_PROXY_TARGET` ändert sich nichts.

Grenzen:

- Der Testserver läuft mit dem zuletzt dort ausgelieferten Commit. Neue Backend-Endpunkte oder Migrationen aus dem lokalen Arbeitsstand fehlen dort, solange nicht deployt wurde.
- Es sind echte Testdaten. Schreibende Aktionen verändern die Testinstanz.
- Tunnel beenden: `pkill -f "8090:127.0.0.1:8090"`.
