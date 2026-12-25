# Kurse & Unterricht

Zusatzfunktion `courses`. Regeln und Berechnungen liegen in `backend/shared/courses/` und gelten für
Server und Demo. Nutzersicht: Hilfeartikel in `src/help/articles/kurse.ts`.

## Aufbau

| Bereich | Server | Oberfläche |
| --- | --- | --- |
| Gruppen, Teilnehmer, Anmeldungen, Termine | `services/courses.js`, `/api/courses` | `GroupsTab`, `GroupDetail`, `ParticipantsTab` |
| Beitragslauf | `runContributions` in `services/courses.js` | `ContributionsTab` |
| Mandate und Lastschriften | `services/directDebits.js`, `/api/direct-debits` | `DirectDebitsTab` |

## Regeln

- **Termine** werden aus Wochentag und Rhythmus berechnet. Gespeichert wird ein Termin erst, wenn etwas
  an ihm hängt: Ausfall, Vermerk, Anwesenheit, andere Uhrzeit oder ein zusätzlicher Tag.
- **Beiträge** sind Endpreise in Cent. `invoices.agreed_total` hält den vereinbarten Endbetrag fest, weil
  sich etwa 45,00 € mit 19 % nicht aus ganzen Netto-Cent ergeben. Die Steuer gleicht höchstens einen Cent aus.
- **Kein Beitrag doppelt:** `course_charges` ist je Anmeldung und Monat eindeutig (`once` bei Einmalbeiträgen).
  Jede Rechnung des Laufs ist eine eigene Transaktion. Mit dem Entwurf verschwindet auch der Beitrag.
- **Löschen:** Teilnehmer ohne Beiträge werden gelöscht, sonst anonymisiert. Rechnungen bleiben unverändert.
- **Lastschrift:** SEPA-Basislastschrift als `pain.008.001.08`, alle Einzüge als `RCUR`. Der Einzugstermin
  muss ein TARGET-Tag sein. Bezahlt ist eine Rechnung erst nach „Eingang bestätigen“.
- **IBANs** liegen mit `ENCRYPTION_KEY` verschlüsselt in der Datenbank. Die Datei wird bei jedem Abruf aus den
  gespeicherten Einzügen erzeugt und verlangt Schreibrechte.
- **Ohne Buchung** bleiben die Daten lesbar. Widerrufen, bestätigen, verwerfen und Rücklastschriften gehen
  weiter (`settlementRouter`), damit eingereichte Einzüge abgeschlossen werden können.

## Wechsel auf einen anderen Server

Das Backup enthält die IBANs verschlüsselt. Der neue Server braucht denselben `ENCRYPTION_KEY`, sonst müssen
die Mandate neu erfasst werden.

## Vor dem Verkauf offen

- Eine echte Bank muss eine erzeugte Datei annehmen. Bisher sind Aufbau und Reihenfolge nur gegen die
  Formatbeschreibungen von Nordea und Bank of Ireland geprüft.
- Kauf der Zusatzfunktion in der Stripe-Sandbox durchspielen.
- AGB, Datenschutzhinweise und AVV um Teilnehmer- und Bankdaten ergänzen.
