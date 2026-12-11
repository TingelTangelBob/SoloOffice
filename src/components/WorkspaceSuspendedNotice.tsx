import { Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAccountBillingStatus } from '../hooks/useAccountBilling';
import { Notice } from './Notice';

interface WorkspaceSuspendedNoticeProps {
  onNavigate: (page: string, filter?: string) => void;
}

/**
 * Dauerhinweis für einen vom Betreiber oder der Abrechnung gesperrten Arbeitsbereich (AP-4.4).
 *
 * Eine Sperre – typischerweise wegen offener Zahlungen – ist kein Löschvorgang:
 * Lesen und Export bleiben möglich, jeder Schreibzugriff antwortet mit
 * `403 WORKSPACE_SUSPENDED`. Bisher erfuhr der Nutzer das nur beim Speichern
 * als Fehlermeldung. Der Hinweis steht deshalb bewusst ruhig, nicht
 * wegklickbar und auf jeder Seite über dem Inhalt; es helfen eine
 * Sicherung der eigenen Daten und, wo verfügbar, der Weg zur Abrechnung.
 *
 * Rendert nichts, solange der aktive Arbeitsbereich nicht gesperrt ist.
 */
export function WorkspaceSuspendedNotice({ onNavigate }: WorkspaceSuspendedNoticeProps) {
  const { workspace } = useAuth();
  const billing = useAccountBillingStatus(workspace?.id);
  if (!workspace?.suspended) return null;

  const canPay = Boolean(billing?.available && billing.canManage && !billing.billingPending);
  const since = workspace.suspendedAt
    ? new Date(workspace.suspendedAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })
    : null;

  return (
    <div className="mb-4" data-testid="workspace-suspended-notice">
      <Notice
        variant="warning"
        icon={Lock}
        title={`Arbeitsbereich „${workspace.name}“ ist gesperrt`}
      >
        <p>
          Daten lassen sich weiterhin ansehen und exportieren; Änderungen sind bis zur Freigabe nicht möglich
          {since ? ` (gesperrt seit ${since})` : ''}. {canPay ? 'Mit einem gebuchten Tarif oder nach Eingang einer offenen Zahlung wird der Arbeitsbereich automatisch freigegeben.' : 'Bei Fragen zur Freigabe wenden Sie sich an den Betreiber Ihres Hosting-Abos.'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {canPay && (
            <button type="button" onClick={() => onNavigate('settings', 'billing')} className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700">
              Tarif & Abrechnung
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('settings', 'system')}
            className={canPay ? 'rounded-md px-3 py-1.5 text-sm font-medium underline' : 'rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700'}
          >
            Sicherung erstellen
          </button>
        </div>
      </Notice>
    </div>
  );
}
