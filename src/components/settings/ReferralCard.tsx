import { useState } from 'react';
import { Copy, Gift, Loader2 } from 'lucide-react';
import { SettingsCard } from './SettingsUi';
import { settingsInputClass } from './settingsStyles';
import { Notice } from '../Notice';
import { apiService } from '../../services/api';

/**
 * SO-53: Empfehlungslink. Der Link ist nur einmal im Klartext erhältlich; das
 * Control Plane speichert nur seinen Hash. Prämie: zwei Freimonate für den
 * Empfehlenden, ein Freimonat für das neue Konto, sobald es bezahlt hat.
 */
export function ReferralCard() {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true); setError(''); setCopied(false);
    try {
      const result = await apiService.createReferralLink();
      setLink(result.url);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Der Empfehlungslink konnte nicht erzeugt werden.');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <SettingsCard
      sectionId="empfehlen"
      icon={Gift}
      title="SoloOffice empfehlen"
      description="Für jede Empfehlung, die ein Abo bezahlt, erhalten Sie zwei Freimonate. Das neue Konto bekommt einen Freimonat."
    >
      {error && <div className="mb-3"><Notice variant="error" onDismiss={() => setError('')}>{error}</Notice></div>}
      {link ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="referral-link">Ihr Empfehlungslink</label>
          <input id="referral-link" readOnly value={link} onFocus={event => event.currentTarget.select()} className={`${settingsInputClass} min-w-0 flex-1`} />
          <button type="button" onClick={() => void copy()} className="btn-secondary inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium">
            <Copy className="h-4 w-4" aria-hidden="true" />{copied ? 'Kopiert' : 'Kopieren'}
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => void create()} disabled={busy} className="btn-primary inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Empfehlungslink erzeugen
        </button>
      )}
      {link && <p className="mt-2 text-xs text-gray-500">Der Link wird aus Sicherheitsgründen nur jetzt angezeigt. Bei Bedarf können Sie jederzeit einen neuen erzeugen.</p>}
    </SettingsCard>
  );
}
