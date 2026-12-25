import type { WorkspaceExtension } from '../../backend/shared/extensions.js';

export type ExtensionAction = 'book' | 'cancel' | 'resume' | 'choosePlan' | 'askOwner' | null;

/** Preis je Monat in Cent nach dauerhaftem Rabatt. */
export function extensionPriceCents(extension: Pick<WorkspaceExtension, 'price'>): number | null {
  const { price } = extension;
  return price ? Math.round(price.cents * (100 - price.discountPercent) / 100) : null;
}

/** Statuszeile einer Zusatzfunktion. `date` formatiert den letzten nutzbaren Tag. */
export function extensionStatusText(extension: Pick<WorkspaceExtension, 'access' | 'readOnly'>, date: (value: string) => string): string {
  const { reason, until } = extension.access;
  if (reason === 'selfhosted') return 'Auf dem eigenen Server kostenlos enthalten.';
  if (reason === 'booked') return until ? `Gekündigt, nutzbar bis ${date(until)}.` : 'Gebucht, monatlich kündbar.';
  if (reason === 'granted') return until ? `Freigeschaltet bis ${date(until)}.` : 'Für Sie kostenlos freigeschaltet.';
  if (reason === 'trial') return until ? `Kostenlos testen bis ${date(until)}.` : 'Derzeit kostenlos.';
  if (reason === 'booking_required') return extension.readOnly ? 'Nicht mehr gebucht. Vorhandene Daten können Sie weiter ansehen.' : 'Noch nicht gebucht.';
  return '';
}

/** Welcher Schritt zum Buchen oder Kündigen passt. */
export function extensionAction(extension: Pick<WorkspaceExtension, 'access' | 'billing' | 'bookable'>, account: { available: boolean; canManage: boolean }): ExtensionAction {
  const { reason, until } = extension.access;
  if (extension.billing !== 'addon' || !account.available || reason === 'selfhosted' || reason === 'granted') return null;
  if (reason === 'booked') return !account.canManage ? null : until ? (extension.bookable ? 'resume' : null) : 'cancel';
  if (!account.canManage) return reason === 'booking_required' ? 'askOwner' : null;
  if (extension.bookable) return 'book';
  return reason === 'booking_required' ? 'choosePlan' : null;
}
