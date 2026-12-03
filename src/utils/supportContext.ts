/**
 * Kontext für Support-Anfragen: Aus welchem Bereich der Fachapp kommt die Frage?
 *
 * Die App merkt sich die zuletzt genutzte Fachseite (nicht Hilfe oder Support selbst)
 * in der Sitzung. Eine neue Anfrage schlägt den passenden Bereich vor und sendet nur
 * dessen Schlüssel mit, keine Inhalte, IDs oder Suchbegriffe. Die Control Plane und das
 * BP-Dashboard werten Anfragen damit nach Funktion aus.
 */

export interface SupportArea {
  key: string;
  label: string;
  pages: readonly string[];
}

export const SUPPORT_AREAS: readonly SupportArea[] = [
  { key: 'dashboard', label: 'Übersicht', pages: ['dashboard'] },
  { key: 'kunden', label: 'Kunden', pages: ['customers', 'customer-detail'] },
  { key: 'auftraege', label: 'Aufträge und Kalender', pages: ['jobs', 'calendar'] },
  { key: 'angebote', label: 'Angebote', pages: ['quotes', 'quote-editor'] },
  { key: 'rechnungen', label: 'Rechnungen und Mahnungen', pages: ['invoices', 'recurring-invoices', 'credit-notes', 'reminders'] },
  { key: 'steuern', label: 'Steuern und EÜR', pages: ['taxes', 'tax-overview', 'euer', 'euer-start', 'vat'] },
  { key: 'ausgaben', label: 'Belege, Fixkosten und Anlagen', pages: ['documents', 'receipts', 'incoming-e-invoices', 'fixed-costs', 'fixed-assets'] },
  { key: 'auswertungen', label: 'Auswertungen', pages: ['reporting'] },
  { key: 'vorlagen', label: 'Vorlagen und Positionen', pages: ['templates', 'positions'] },
  { key: 'import', label: 'Datenimport', pages: ['data-import'] },
  { key: 'einstellungen', label: 'Einstellungen, Konto und Tarif', pages: ['settings', 'profile', 'workspace'] },
];

const IGNORED_PAGES = new Set(['support', 'help']);
export const SUPPORT_ORIGIN_KEY = 'solooffice.support.origin';

type SessionStore = Pick<Storage, 'getItem' | 'setItem'>;

export function areaForPage(page: string | null | undefined): string | null {
  if (!page) return null;
  return SUPPORT_AREAS.find(area => area.pages.includes(page))?.key ?? null;
}

export function isSupportArea(key: string | null | undefined): key is string {
  return !!key && SUPPORT_AREAS.some(area => area.key === key);
}

/** Merkt sich den Bereich der aktuellen Seite; Hilfe und Support überschreiben ihn nicht. */
export function rememberSupportOrigin(page: string | null | undefined, store: SessionStore | null = safeSessionStorage()): void {
  if (!store || !page || IGNORED_PAGES.has(page)) return;
  const area = areaForPage(page);
  if (!area) return;
  try { store.setItem(SUPPORT_ORIGIN_KEY, area); } catch { /* Speicher voll oder gesperrt: kein Vorschlag. */ }
}

export function supportOriginArea(store: SessionStore | null = safeSessionStorage()): string | null {
  if (!store) return null;
  try {
    const value = store.getItem(SUPPORT_ORIGIN_KEY);
    return isSupportArea(value) ? value : null;
  } catch {
    return null;
  }
}

function safeSessionStorage(): SessionStore | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}
