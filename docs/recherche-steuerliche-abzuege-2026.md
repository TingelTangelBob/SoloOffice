# Steuerliche Abzüge für SoloOffice – Recherche (Stand 30.10.2026, Werte für 2026)
Unverbindlich, keine Steuerberatung.

| Abzug | Wert 2026 | Wohin (Selbstständige) | Rechtsgrundlage / Quelle |
|---|---|---|---|
| Homeoffice-Tagespauschale | 6 €/Tag, max. 210 Tage = 1.260 €/Jahr; nicht neben Arbeitszimmer | EÜR (Betriebsausgabe) | § 4 Abs. 5 S. 1 Nr. 6c EStG; BMF LStH 2026 Tab. § 4; finanzamt.nrw.de „Häusliches Arbeiten" |
| Häusliches Arbeitszimmer (Mittelpunkt) | tatsächliche Kosten ODER Jahrespauschale 1.260 € (105 €/Monat zeitanteilig) | EÜR | § 4 Abs. 5 S. 1 Nr. 6b EStG; LStH 2026 |
| Fahrten Wohnung–Betriebsstätte | 0,38 €/Entfernungs-km ab dem 1. km (neu ab 2026), Höchstbetrag 4.500 € (nicht bei Pkw) | EÜR (Begrenzung über § 4 Abs. 5 Nr. 6) | § 9 Abs. 1 S. 3 Nr. 4 i. V. m. § 4 Abs. 5 Nr. 6 EStG; Steueränderungsgesetz 2025 (BMF-PM 10.09.2025); LStH 2026 Tab. § 9 |
| Geschäftsreisen, Fahrtkosten pauschal | Pkw 0,30 €/km, andere motorisierte Fahrzeuge 0,20 €/km | EÜR | § 9 Abs. 1 S. 3 Nr. 4a EStG (entsprechend); LStH 2026 Reisekosten |
| Verpflegungsmehraufwand Inland | 14 € (>8 h eintägig; An-/Abreisetag), 28 € (24 h) | EÜR | § 4 Abs. 5 S. 1 Nr. 5 i. V. m. § 9 Abs. 4a EStG; LStH 2026 |
| Übernachtung | tatsächliche Kosten (Pauschale 20 € nur Arbeitgeberersatz) | EÜR | LStH 2026 |
| Bewirtung (geschäftlich) | 70 % abziehbar | EÜR | § 4 Abs. 5 S. 1 Nr. 2 EStG |
| Geschenke an Geschäftspartner | bis 50 € netto je Empfänger/Jahr | EÜR | § 4 Abs. 5 S. 1 Nr. 1 EStG |
| GWG | Sofortabschreibung bis 800 € netto | EÜR | § 6 Abs. 2 EStG |
| Kranken-/Pflege-/Renten-/Arbeitslosenversicherung, Rürup | Vorsorgeaufwendungen | NUR Einkommensteuer (Sonderausgaben), NICHT EÜR | § 10 EStG |
| Spenden, Kirchensteuer, Kinderbetreuung | – | NUR Einkommensteuer | §§ 10, 10b EStG |
| Haushaltsnahe Dienstleistungen/Handwerker | Steuerermäßigung 20 % | NUR Einkommensteuer | § 35a EStG |

Hinweis: Bei der Verpflegungs-/Reisetabelle wurden die BMF-Lohnsteuer-Handbuch-Tabellen 2026 (bundesfinanzministerium.de, LStH 2026 tabellarische Übersicht §§ 4, 9) genutzt. Werte vor einem Einbau noch einmal gegen die amtliche Quelle prüfen.

## Fachlicher Konflikt
docs/steuern-abgaben.md (Stand 9.10.) legt fest: „SoloOffice liefert keine gesetzlichen Werte vor und prüft weder Anspruch noch steuerliche Zuordnung.“ Eine Vorauswahl mit Werten widerspricht dieser bewussten Entscheidung (Haftung/Aktualität, Rechtsprüfung 15.09.). Optionen:
A) Vorauswahl mit Werten + Jahresstand + Quelle + Hinweis „unverbindlich", jährlich zu pflegen (Wartungsaufwand, Haftungsrisiko).
B) Vorauswahl nur mit Bezeichnungen, Rechenweg und Links zu amtlichen Quellen; Werte trägt Steffen selbst ein (passt zur bisherigen Linie).
C) Wie B, aber Werte als Platzhalter-Vorschlag, die man aktiv übernehmen muss.
Technisch würde der Bereich an die vorhandene Pauschalen-Erfassung andocken (EuerAllowanceDialog, Kategorie „allowance", Migration 059). ESt-only-Posten (Vorsorge, Spenden …) gehören nicht in die EÜR-Summe, sondern in einen getrennt gekennzeichneten Block „Nur für die Einkommensteuererklärung".

## Umsetzungsstand 30.10.2026
Umgesetzt ist der technische Rahmen für alle drei Varianten: zentraler Katalog mit Bezeichnung, Rechenweg, Hinweis und amtlichen Links (`backend/shared/allowances.js`), Werte trägt der Nutzer ein (entspricht B). Das Feld `suggestions` ist für A bzw. C vorbereitet, aber leer. ESt-only-Posten liegen getrennt in `income_tax_items`. Die Entscheidung zwischen A, B und C ist weiter offen.
