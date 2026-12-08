/**
 * Aufnahmen für das README (docs/screenshots/).
 *
 * Fährt den Demo-Modus mit dem Chromium von Playwright an: headless, eigenes
 * temporäres Profil, kein installierter System-Browser. Playwright ist keine
 * Abhängigkeit der Anwendung; den Pfad gibt PLAYWRIGHT_MODUL an.
 *
 *   VITE_DEMO_MODE=true npx vite --port 5173
 *   PLAYWRIGHT_MODUL=/pfad/zu/node_modules/playwright node scripts/readme-screenshots.mjs
 *
 * Optional: SHOTS_BASE (Standard http://localhost:5173), Ausgabeordner als Argument.
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODUL || 'playwright');
const BASE = process.env.SHOTS_BASE || 'http://localhost:5173';
const OUT = process.argv[2] || 'docs/screenshots';
const SPEICHER = 'solooffice-demo-data-v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

/** Firmendaten vollständig und Ersteinrichtung erledigt, damit kein Hinweis im Bild steht. */
const patch = (themeMode) => `(() => {
  const raw = localStorage.getItem(${JSON.stringify(SPEICHER)});
  if (!raw) return 'kein Seed';
  const state = JSON.parse(raw);
  Object.assign(state.company, {
    name: 'Nordlicht Werkstatt', address: 'Hafenstraße 12', city: 'Hamburg', postalCode: '20457',
    email: 'buero@nordlicht-werkstatt.de', phone: '040 1234567', website: 'nordlicht-werkstatt.de',
    taxId: 'DE812345678', bankAccount: 'DE02 2007 0000 0123 4567 00', bic: 'DEUTDEHH',
    accountHolder: 'Nordlicht Werkstatt', themeMode: ${JSON.stringify(themeMode)},
  });
  state.workspaceSetup = { ...(state.workspaceSetup || { id: 'workspace-setup', createdAt: new Date().toISOString() }),
    currentStep: 5, completedAt: new Date().toISOString(), setupRequired: false, updatedAt: new Date().toISOString() };
  localStorage.setItem(${JSON.stringify(SPEICHER)}, JSON.stringify(state));
  return 'ok';
})()`;

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const MOBIL = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const aufnahmen = [
  // [Datei, Hash, Kontext, Thema, Vorbereitung]
  ['uebersicht', 'dashboard', DESKTOP, 'light'],
  ['uebersicht-dunkel', 'dashboard', DESKTOP, 'dark'],
  ['rechnungen', 'invoices', DESKTOP, 'light'],
  ['rechnung-erstellen', 'invoices/new', DESKTOP, 'light'],
  ['euer', 'euer', DESKTOP, 'light'],
  ['euer-start', 'euer-start', DESKTOP, 'light'],
  ['belege', 'documents/receipts', DESKTOP, 'light'],
  ['e-rechnungseingang', 'documents/incoming', DESKTOP, 'light'],
  ['auftraege', 'jobs', DESKTOP, 'light'],
  ['kalender', 'calendar', DESKTOP, 'light'],
  ['anlagen', 'fixed-assets', DESKTOP, 'light'],
  ['auswertungen', 'reporting', DESKTOP, 'light'],
  ['datenuebernahme', 'data-import', DESKTOP, 'light'],
  ['mobil-uebersicht', 'dashboard', MOBIL, 'light'],
  ['mobil-rechnungen', 'invoices', MOBIL, 'light'],
  ['mobil-euer', 'euer', MOBIL, 'light'],
];

// launch() legt selbst ein frisches temporäres Profil an und entfernt es beim Schließen.
const browser = await chromium.launch({ headless: true, args: ['--hide-scrollbars', '--lang=de-DE'] });
try {
  const kontexte = new Map();
  for (const [datei, hash, art, thema] of aufnahmen) {
    const schluessel = `${art === MOBIL ? 'm' : 'd'}-${thema}`;
    if (!kontexte.has(schluessel)) {
      const ctx = await browser.newContext({ ...art, locale: 'de-DE', timezoneId: 'Europe/Berlin', colorScheme: thema });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.log('  Seitenfehler:', e.message));
      await page.goto(BASE);
      await sleep(3000);
      console.log(`Seed ${schluessel}:`, await page.evaluate(patch(thema)));
      kontexte.set(schluessel, page);
    }
    const page = kontexte.get(schluessel);
    await page.goto(`${BASE}/#${hash}`);
    await sleep(1200);
    await page.reload();
    await sleep(1800);
    if (await page.evaluate(() => document.body.innerText.includes('Ersteinrichtung starten'))) throw new Error(`${datei}: Einrichtungs-Hinweis im Bild`);
    writeFileSync(`${OUT}/${datei}.png`, await page.screenshot({ type: 'png' }));
    const titel = await page.evaluate(() => document.querySelector('h1,h2')?.textContent?.trim().slice(0, 50) || '?');
    console.log(`  ✓ ${datei}.png – ${titel}`);
  }
} finally {
  await browser.close();
}
