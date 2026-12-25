# Erweiterungen

Eine Erweiterung ist ein Baustein, den jeder Workspace unter **Einstellungen → Erweiterungen**
ein- und ausschaltet. Es gibt zwei Arten:

| Art (`billing`) | Gehostet | Eigener Server |
| --- | --- | --- |
| `included` | im Tarif enthalten | enthalten |
| `addon` | in der kostenlosen Zeit frei, danach einzeln zum Tarif buchbar | ohne Buchung nutzbar |

SoloOffice steht unter der AGPL. Bezahlt wird deshalb der Betrieb im gehosteten Angebot,
nicht der Code.

Bisherige Zusatzfunktionen: [Kurse & Unterricht](kurse-unterricht.md) und [Shop-Anbindung](shop-schnittstelle.md).

## Neue Erweiterung anlegen

1. **Definition:** `backend/shared/extensions/definitions/<id>.js` anlegen und in
   `backend/shared/extensions.js` in den Katalog aufnehmen. Die Felder erklärt
   `backend/shared/extensions/catalog.js`. Die ID steht in Datenbank und Stripe und
   bleibt für immer gleich. Fehler in der Definition brechen den Start ab.

   ```js
   export default {
     id: 'beispiel',
     name: 'Beispiel',
     description: 'Was sie tut, in einem Satz.',
     audience: 'Musiklehrer und Kursleiter',
     features: ['Erste Funktion', 'Zweite Funktion'],
     billing: 'addon',
     priceCents: 1000,
   };
   ```

2. **Typ:** ID in `ExtensionId` ergänzen (`backend/shared/extensions.d.ts`). Danach verlangt
   die Typprüfung den Eintrag aus Schritt 4.
3. **Server:** Routen in eigener Datei, ganz oben `router.use(requireExtension('beispiel'))`,
   dann in `backend/server.js` einhängen. Der Schutz sperrt alles, solange die Erweiterung
   aus ist. Ist eine Zusatzfunktion nicht mehr gebucht, gehen nur noch lesende Aufrufe
   (`GET`). Ein Export muss deshalb ein `GET` sein. Hintergrundläufe schützt das nicht, sie
   prüfen den Zugang selbst über `extensionAccessService.access`. Eigene Tabellen brauchen
   Workspace-RLS und einen Eintrag im Backup.
4. **Oberfläche:** Eintrag in `src/extensions/registry.ts` mit Icon und bei Bedarf
   Menüpunkten (`navItems`, `navChildren`), Seiten (`pages`) und dem Hinweistext zum ersten
   Einschalten (`consent`). App, Menü, Suche und Vorladen übernehmen ihn von dort. Die Seite
   prüft mit `useExtensions` selbst, ob sie eingeschaltet (`isActive`) und bearbeitbar
   (`isEnabled`) ist; Muster ist `src/components/VatOverview.tsx`.
5. **Hilfe und Demo:** Seiten in `src/help/validate.ts` eintragen, Hilfeartikel schreiben,
   Demodaten in `src/services/demoApi.ts` ergänzen.

Eine Zusatzfunktion kommt erst in den Katalog, wenn sie fertig ist. Alles im Katalog
sehen die Nutzer.

## Preis bei Stripe

`backend/scripts/stripeSetup.js` legt den Preis aus der Definition an und trägt ihn unter
`STRIPE_ADDON_PRICES` ein (`id=price_…`, mit Komma getrennt). Ohne Eintrag ist die
Zusatzfunktion nicht buchbar. Weicht der Preis bei Stripe von der Definition ab, lehnt die
App die Buchung ab.

Gebucht wird als weitere Position im Abo des Workspaces, durch den Inhaber und nur bei
laufendem Tarif. Welche Zusatzfunktionen freigeschaltet sind, steht in
`workspace_extension_entitlements`. Diese Tabelle füllt nur der Server, sie ist nicht Teil
des Backups.

## Ohne Zahlung freischalten

Für Testkunden oder den eigenen Shop, im Backend-Container:

```bash
node scripts/grantExtension.js <workspace-id oder -slug> <erweiterung> --until 2027-12-31
```

Ohne `--until` gilt die Freischaltung unbefristet, `--revoke` nimmt sie zurück.
