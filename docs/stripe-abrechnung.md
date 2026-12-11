# Abrechnung über Stripe in der Fachapp

Gilt nur für den gehosteten Betrieb. Ohne Stripe-Angaben zeigt „Tarif & Abrechnung“
weiter „Abrechnung folgt“. Ein Abo gehört zu genau einem Workspace.

## Regeln (AGB 4 bis 6)

| Thema | Verhalten |
| --- | --- |
| Tarife | Solo 6 € (1 Nutzer), Team 12 € (bis 5 Nutzer), je Monat netto |
| Beta-Rabatt | dauerhaft 30 %, wenn Workspace oder Beta-Anfrage vor `HOSTED_START_AT` entstanden ist und bis drei Monate danach gebucht wird. Verfällt mit dem Ende des Vertrags |
| Höherer Tarif | sofort, anteilige Abbuchung. Schlägt sie fehl, bleibt der alte Tarif |
| Niedrigerer Tarif | zum Ende des bezahlten Zeitraums, nur bei passender Nutzerzahl (SO-98). Bei Stripe steht sofort der neue Preis für die nächste Rechnung, in der App gelten Name und Grenzen des bisherigen Tarifs bis dahin weiter (`downgrade_from_plan_id`, `downgrade_effective_at`). Bis dahin lässt sich der Wechsel ohne Nachberechnung zurücknehmen, neue Mitglieder über die Grenze des kleineren Tarifs sind gesperrt. Bewusst kein Zeitplan (Subscription Schedule) bei Stripe: Der würde die Kündigung im Kundenportal sperren |
| Ohne Abo | Vor `HOSTED_START_AT` unbegrenzt kostenlos. Danach: Beta-Teilnehmer bis drei Monate nach dem Start (Ende des Rabattfensters), neue Workspaces 30 Tage ab Anlage. Erinnerung 21 und 7 Tage (Beta) bzw. 7 und 1 Tag (Testphase) vorher, danach Lesemodus mit Mail. Eine Buchung gibt sofort frei |
| Zahlungsausfall | Mail an den Kunden, 14 Tage nach Fälligkeit Lesemodus, nach Zahlung automatisch frei |
| Kündigung | im Kundenportal zum Monatsende. Danach gilt die kostenlose Zeit wie ohne Abo, ist sie vorbei, der Lesemodus |
| Löschen | erst nach der Kündigung, sonst würde weiter abgebucht |

Sperren des Betreibers hebt die Abrechnung nie auf. Entsperrt der Betreiber von Hand,
sperrt sie denselben Ausfall nicht erneut.

Stripe ist die Quelle der Wahrheit. Jede Meldung an `/api/stripe/webhook` löst nur einen
frischen Abgleich aus; zusätzlich gleicht ein stündlicher Lauf fällige Fristen und alle
Abos ab, deren Stand älter als ein Tag ist. Ab drei Wochen vor `HOSTED_START_AT` prüft er
außerdem die kostenlose Zeit aller Workspaces ohne laufendes Abo.

## Testmodus einrichten

1. Datei mit `STRIPE_SECRET_KEY=` anlegen (nur für den Besitzer lesbar) und den
   Testschlüssel `sk_test_…` selbst eintragen. Nicht in Chat, Commit oder Log kopieren.
2. Einrichten. Das Skript prüft oder legt an: Preise, Gutschein, Steuersatz, Kundenportal
   und mit Adresse auch den Webhook. Die Kennungen landen in derselben Datei.

   ```bash
   node backend/scripts/stripeSetup.js <datei> --webhook-url https://<app>/api/stripe/webhook
   ```

3. Werte in die Umgebung der Instanz übernehmen und das Backend neu starten. Fehlt
   etwas, warnt das Log mit „Stripe-Abrechnung bleibt aus“ und dem Grund. Läuft sie, zeigt
   „Tarif & Abrechnung“ die Tarife und den Hinweis „Testmodus“.
4. Im Stripe-Dashboard unter Abrechnung die Wiederholversuche auf mindestens 14 Tage stellen
   und nach dem letzten Versuch das Abo auf „unbezahlt“ lassen. Wird es stattdessen beendet,
   muss der Kunde neu buchen und verliert den Beta-Rabatt.

In der Sandbox gibt es Solo `price_1UbzcN2RrP3lMUBjr3cVz7Oe` und Team
`price_1UbzcO2RrP3lMUBj7vODB5Ko`. Der frühere Gutschein über 50 % wird nicht verwendet.

## Livebetrieb

Erst nach ausdrücklicher Freigabe: Live-Schlüssel, Lauf des Skripts mit `--live`,
`STRIPE_LIVE_ENABLED=true` und `HOSTED_START_AT`. Testabos gelten danach nicht mehr.

Festgelegt von Steffen am 11.12.2026: Start am **1. Februar 2027**
(`HOSTED_START_AT=2027-02-01`) mit offener Registrierung
(`SIGNUP_REGISTRATION_MODE=open`). Beta-Teilnehmer arbeiten damit bis 30.04.2027
kostenlos, ihre Erinnerungen gehen am 10.04. und 24.04.2027 raus. Dieser Stand muss samt
`HOSTED_START_AT` vor dem 01.02.2027 ausgerollt sein, damit neue Konten ab dem Start die
Testphase bekommen. Die Website-Startfassung
liegt im landingpage-Repo auf dem Branch `start/so-92-testphase`.

## Offen

- Die Website nennt für Team mehrere Mandanten. Ein Abo deckt heute einen Workspace ab. In der
  Startfassung der Website korrigiert.
- Ohne Stripe Tax sind nur Rechnungsanschriften in Deutschland buchbar.
