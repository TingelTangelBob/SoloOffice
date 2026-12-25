import { useState } from 'react';
import { Check, CreditCard, Info, PackagePlus, Puzzle } from 'lucide-react';
import type { WorkspaceExtension } from '../../backend/shared/extensions.js';
import { useAuth } from '../context/AuthContext';
import { useCompany } from '../context/CompanyContext';
import { useFeedback } from '../context/FeedbackContext';
import { EXTENSION_UI } from '../extensions/registry';
import { useAccountBillingStatus } from '../hooks/useAccountBilling';
import { useExtensions } from '../hooks/useExtensions';
import { apiService } from '../services/api';
import { betaDisplayDate } from '../utils/accountBillingDisplay';
import { extensionAction, extensionPriceCents, extensionStatusText } from '../utils/extensionDisplay';
import { formatCurrency, formatDate } from '../utils/formatters';
import { DialogShell } from './DialogShell';
import { SettingsCard } from './settings/SettingsUi';
import { ToggleSwitch } from './ToggleSwitch';

type Dialog = { kind: 'consent' | 'book' | 'cancel'; extension: WorkspaceExtension };

const SECONDARY_BUTTON = 'rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50';
const PRIMARY_BUTTON = 'btn-primary rounded-lg px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50';

interface ExtensionsSettingsProps {
  onNavigate?: (page: string, filter?: string) => void;
}

export function ExtensionsSettings({ onNavigate }: ExtensionsSettingsProps) {
  const { workspace } = useAuth();
  const { company } = useCompany();
  const { notify } = useFeedback();
  const { extensions, loading, error, setEnabled, refresh } = useExtensions();
  const account = useAccountBillingStatus(workspace?.id);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const locale = company.locale || 'de-DE';
  const date = (value: string) => formatDate(betaDisplayDate(value, true), locale, company.dateFormat);
  const money = (cents: number, currency: string) => formatCurrency(cents / 100, locale, company.numberFormat, currency);
  // Aufträge, Angebote und Auswertungen schaltet weiterhin der Bereich „Workspace“.
  const listed = extensions.filter(extension => !EXTENSION_UI[extension.id]?.managedInWorkspace);
  const included = listed.filter(extension => extension.billing === 'included');
  const addons = listed.filter(extension => extension.billing === 'addon');

  const open = (kind: Dialog['kind'], extension: WorkspaceExtension) => {
    setAccepted(false);
    setLocalError(null);
    setDialog({ kind, extension });
  };

  const run = async (task: () => Promise<unknown>) => {
    setSaving(true);
    setLocalError(null);
    try {
      await task();
      return true;
    } catch (requestError) {
      setLocalError(requestError instanceof Error ? requestError.message : 'Die Änderung konnte nicht gespeichert werden.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const change = (extension: WorkspaceExtension, enabled: boolean) => {
    if (enabled && extension.requiresConsent && !extension.acceptedAt) {
      open('consent', extension);
      return;
    }
    void run(() => setEnabled(extension.id, enabled));
  };

  const confirmConsent = async (extension: WorkspaceExtension) => {
    if (accepted && await run(() => setEnabled(extension.id, true, true))) setDialog(null);
  };

  const confirmBooking = async (extension: WorkspaceExtension) => {
    if (!await run(() => apiService.bookExtension(extension.id))) return;
    setDialog(null);
    notify({ variant: 'success', message: `${extension.name} ist gebucht.` });
    await refresh();
    // Wer bucht, will die Funktion nutzen: gleich einschalten.
    if (!extension.enabled) change(extension, true);
  };

  const confirmCancel = async (extension: WorkspaceExtension) => {
    let endsAt: string | null = null;
    if (!await run(async () => { ({ endsAt } = await apiService.cancelExtension(extension.id)); })) return;
    setDialog(null);
    notify({ variant: 'success', message: endsAt ? `${extension.name} ist gekündigt und bis ${date(endsAt)} nutzbar.` : `${extension.name} ist gekündigt.` });
    await refresh();
  };

  const priceText = (extension: WorkspaceExtension) => {
    const cents = extensionPriceCents(extension);
    if (!extension.price || cents === null) return null;
    return (
      <>
        <span className="font-medium text-gray-900">{money(cents, extension.price.currency)}</span> pro Monat zzgl. USt.
        {extension.price.discountPercent > 0 && <> (statt <s>{money(extension.price.cents, extension.price.currency)}</s>, dauerhaft −{extension.price.discountPercent} % Beta-Rabatt)</>}
      </>
    );
  };

  const row = (extension: WorkspaceExtension) => {
    const ui = EXTENSION_UI[extension.id];
    const Icon = ui?.icon ?? Puzzle;
    const action = extensionAction(extension, account ?? { available: false, canManage: false });
    return (
      <li key={extension.id} className="flex flex-col gap-4 rounded-lg border border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary-custom" aria-hidden="true" />
          <div className="min-w-0">
            <h4 className="font-medium text-gray-900">{extension.name}</h4>
            {extension.audience && <p className="mt-0.5 text-xs text-gray-500">Für {extension.audience}</p>}
            <p className="mt-1 text-sm text-gray-600">{extension.description}</p>
            {extension.features.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm text-gray-700">
                {extension.features.map(feature => <li key={feature} className="flex items-start gap-1.5"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary-custom" aria-hidden="true" />{feature}</li>)}
              </ul>
            )}
            {ui?.note && <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-gray-500"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{ui.note}</p>}
            {extension.billing === 'addon' && (
              <div className="mt-3 space-y-1 text-sm text-gray-600">
                {extension.price && <p>{priceText(extension)}</p>}
                <p>{extensionStatusText(extension, date)}</p>
                {action === 'askOwner' && <p>Buchen kann der Inhaber des Workspaces.</p>}
              </div>
            )}
            {(action === 'book' || action === 'resume') && <button type="button" disabled={saving} onClick={() => open('book', extension)} className={`${PRIMARY_BUTTON} mt-3`}>{action === 'book' ? 'Buchen' : 'Weiter nutzen'}</button>}
            {action === 'cancel' && <button type="button" disabled={saving} onClick={() => open('cancel', extension)} className={`${SECONDARY_BUTTON} mt-3`}>Kündigen</button>}
            {action === 'choosePlan' && onNavigate && <button type="button" onClick={() => onNavigate('settings', 'billing')} className={`${SECONDARY_BUTTON} mt-3`}>Zuerst Tarif wählen</button>}
          </div>
        </div>
        <fieldset disabled={saving || (!extension.available && !extension.enabled)} className="shrink-0 disabled:opacity-60">
          <legend className="sr-only">{extension.name}</legend>
          <ToggleSwitch checked={extension.enabled} onChange={() => change(extension, !extension.enabled)} label={extension.readOnly ? 'Nur ansehen' : extension.enabled ? 'Aktiv' : 'Aus'} />
        </fieldset>
      </li>
    );
  };

  const close = () => { if (!saving) setDialog(null); };
  const consent = dialog?.kind === 'consent' ? EXTENSION_UI[dialog.extension.id]?.consent : undefined;
  const footer = (label: string, confirm: () => void, disabled = false) => (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <button type="button" disabled={saving} onClick={close} className={SECONDARY_BUTTON}>Abbrechen</button>
      <button type="button" disabled={disabled || saving} onClick={confirm} className={PRIMARY_BUTTON}>{saving ? 'Bitte warten …' : label}</button>
    </div>
  );
  const dialogError = localError && <p role="alert" className="text-sm text-red-700">{localError}</p>;
  const resuming = dialog?.kind === 'book' && dialog.extension.access.reason === 'booked';

  return (
    <>
      <SettingsCard sectionId="verfuegbar" icon={Puzzle} title="Verfügbare Erweiterungen" description="Änderungen werden sofort übernommen.">
        <div className="space-y-4">
          {loading && extensions.length === 0
            ? <p className="text-sm text-gray-500" role="status">Erweiterungen werden geladen …</p>
            : <ul className="space-y-4">{included.map(row)}</ul>}
          {!dialog && (error || localError) && <p role="alert" className="text-sm text-red-700">{localError || error}</p>}
        </div>
      </SettingsCard>

      {addons.length > 0 && (
        <SettingsCard icon={PackagePlus} title="Zusatzfunktionen" description="Einzeln buchbar, passend zu Ihrer Arbeit.">
          <ul className="space-y-4">{addons.map(row)}</ul>
        </SettingsCard>
      )}

      {dialog && consent && (
        <DialogShell title={consent.title} description={consent.badge} icon={EXTENSION_UI[dialog.extension.id].icon} titleId="extension-consent-title" onClose={close} size="md" fitContent
          footer={footer('Bestätigen & aktivieren', () => void confirmConsent(dialog.extension), !accepted)}>
          <div className="space-y-4 text-sm leading-6 text-gray-700">
            <p>{consent.body}</p>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 p-3">
              <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} className="mt-1 h-4 w-4 accent-primary-custom" />
              <span>{consent.checkbox}</span>
            </label>
            {dialogError}
          </div>
        </DialogShell>
      )}

      {dialog?.kind === 'book' && (
        <DialogShell title={resuming ? `${dialog.extension.name} weiter nutzen` : `${dialog.extension.name} buchen`} icon={CreditCard} titleId="extension-book-title" onClose={close} size="md" fitContent
          footer={footer('Zahlungspflichtig buchen', () => void confirmBooking(dialog.extension))}>
          <div className="space-y-3 text-sm leading-6 text-gray-700">
            <p>{priceText(dialog.extension)}</p>
            <p>{resuming
              ? 'Der laufende Monat ist schon bezahlt. Der Preis steht ab der nächsten Rechnung wieder darauf.'
              : 'Die Zusatzfunktion ist sofort nutzbar. Für den angebrochenen Monat buchen wir den anteiligen Betrag jetzt ab, danach steht sie auf Ihrer monatlichen Rechnung.'}</p>
            <p>Sie können jederzeit zum Ende des bezahlten Monats kündigen.</p>
            {dialogError}
          </div>
        </DialogShell>
      )}

      {dialog?.kind === 'cancel' && (
        <DialogShell title={`${dialog.extension.name} kündigen`} icon={CreditCard} titleId="extension-cancel-title" onClose={close} size="md" fitContent
          footer={footer('Zusatzfunktion kündigen', () => void confirmCancel(dialog.extension))}>
          <div className="space-y-3 text-sm leading-6 text-gray-700">
            <p>Sie können die Zusatzfunktion bis zum Ende des bezahlten Monats nutzen. Danach bleiben Ihre Daten sichtbar, neue kommen nicht hinzu. Ihr Tarif läuft weiter.</p>
            {dialogError}
          </div>
        </DialogShell>
      )}
    </>
  );
}
