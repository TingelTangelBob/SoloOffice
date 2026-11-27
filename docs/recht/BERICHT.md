# Bericht SO-62: Widerrufsbelehrung und -formular (Entwurf)

Auftrag: Steffen, Sprachanruf 27.11.2026, 16:36.

## Umgesetzt
- `docs/recht/widerruf-entwurf.md` (Commit `c178f9e` auf `feat/widerruf-entwurf`): Einordnung (nur Verbraucher, offene Verbraucherfrage, Platzhalter `[ANBIETER_…]`, Rechtsfragen), Widerrufsbelehrung nach Anlage 1, inkl. Fristbeginn, Wertersatz, vorzeitiges Erlöschen (§ 356 Abs. 4/5 BGB) und Hinweis auf die Checkout-Bestätigung, gesetzliches Muster-Widerrufsformular (Anlage 2), Zuordnungstabelle zu den Ingest-Feldern von `POST /widerrufe`, Liste der noch fehlenden Einbindung.
- **Keine Komponente/Seite**: Ohne Verlinkung, Menü oder Checkout hätte sie keinen Nutzen, und der Markdown-Entwurf enthält die Zuordnung bereits. Kein Code geändert.
- Nicht angefasst: AGB, Impressum, Datenschutz, AVV, Checkout, Landingpage, Dashboard-Repo, Main-Checkout, fremde Worktrees. Kein Push, keine API-Aufrufe, kein Token.

## Steffen muss prüfen/freigeben
1. **Verbrauchereinordnung**: AGB-Entwurf sagt nur Unternehmer, der Checkout fragt es aber nicht ab. Entscheidung B2B-only oder auch Verbraucher steht aus.
2. **Anbieterdaten**: Platzhalter ausfüllen (bewusst nicht aus dem Impressum übernommen).
3. **Anwaltliche Prüfung**, besonders: Abo = Dienstleistung (Erlöschen erst bei vollständiger Erbringung, Wertersatz nach § 357a Abs. 2) oder digitale Inhalte (§ 356 Abs. 5); Gesetzeswortlaut der Muster nicht gegen aktuelle Fassung abgeglichen (kein Online-Abgleich).
4. **Einbindung** in Checkout (zwei Bestätigungen samt Speicherung, Vertragsschluss-Feld), Landingpage, Kontomenü und Widerrufsprozess.

## Tests/Typecheck
Nicht gelaufen: nur Dokumentation geändert, kein Code. (`node_modules` wurde nicht geprüft, nichts installiert.)
