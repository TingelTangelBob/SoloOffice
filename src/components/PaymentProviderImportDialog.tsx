import { useState } from 'react';
import { AlertTriangle, Check, Eye, Upload } from 'lucide-react';
import { apiService } from '../services/api';
import { parseImportFile, type ParsedImportFile } from '../utils/importParser';
import { DialogActions } from './DialogActions';
import { DialogShell } from './DialogShell';

type Preview = Awaited<ReturnType<typeof apiService.importPaymentProvider>>;
const money = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);

export function PaymentProviderImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void | Promise<void> }) {
  const [file, setFile] = useState<ParsedImportFile | null>(null);
  const [accountKey, setAccountKey] = useState('');
  const [incomeTaxRate, setIncomeTaxRate] = useState('');
  const [feeTaxRate, setFeeTaxRate] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invalidate = () => { setPreview(null); setResult(null); setError(''); };
  const close = () => { if (!busy) onClose(); };
  const loadFile = async (selected: File | undefined) => {
    invalidate(); setFile(null);
    if (!selected) return;
    setBusy(true);
    try {
      // Stripe verlangt alle Exportspalten; leere (z. B. ohne Erstattungen) nicht verwerfen.
      const parsed = await parseImportFile(selected, { keepEmptyColumns: true });
      if (parsed.format !== 'csv') throw new Error('Bitte einen Stripe-Zahlungsexport im CSV-Format auswählen.');
      setFile(parsed);
    } catch (e) { setError(e instanceof Error ? e.message : 'Die Datei konnte nicht gelesen werden.'); }
    finally { setBusy(false); }
  };
  const run = async (dryRun: boolean) => {
    if (!file || !accountKey.trim() || incomeTaxRate === '' || feeTaxRate === '') return;
    setBusy(true); setError('');
    try {
      const response = await apiService.importPaymentProvider({ provider: 'stripe', rows: file.rows.map((row, index) => ({ ...Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)])), _rowNumber: String(file.rowNumbers?.[index] ?? index + 2) })), accountKey: accountKey.trim(), incomeTaxRate: Number(incomeTaxRate), feeTaxRate: Number(feeTaxRate), dryRun, ...(dryRun ? {} : { previewDigest: preview?.previewDigest }) });
      if (dryRun) setPreview(response);
      else { setResult(response); await onImported(); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Der Import konnte nicht verarbeitet werden.'); if (!dryRun) setPreview(null); }
    finally { setBusy(false); }
  };
  const shown = result || preview;
  return <DialogShell title="Zahlungsdienstleister importieren" titleId="payment-import-title" icon={Upload} onClose={close} size="wide" footer={
    <DialogActions
      onCancel={close}
      cancelLabel="Schließen"
      cancelDisabled={busy}
      primaryType="button"
      onPrimary={() => void run(!preview)}
      primaryIcon={preview ? Check : Eye}
      primaryLabel={busy ? 'Wird geprüft …' : preview ? 'Geprüfte Buchungen übernehmen' : 'Vorschau prüfen'}
      primaryDisabled={busy || !file || !accountKey.trim() || incomeTaxRate === '' || feeTaxRate === '' || Boolean(preview && (!preview.summary.valid || preview.summary.errors))}
      hidePrimary={Boolean(result)}
    />
  }>
    <div className="space-y-4 text-sm">
      <p>Unterstützt wird der Stripe-Export der Zahlungen als CSV. Einnahmen und Gebühren werden getrennt erfasst. Erstattungen und nicht eindeutig verarbeitbare Vorgänge benötigen eine gesonderte Prüfung.</p>
      <p className="text-gray-600">Das Exportdatum ist das Stripe-Erstellungsdatum in UTC. Bitte prüfe das Buchungsdatum und die Steuerangaben fachlich. Bereits anderweitig erfasste Rechnungszahlungen müssen vor der Übernahme abgeglichen werden. Auszahlungen auf das Bankkonto erkennt der Kontoauszug-Assistent (EÜR starten) als Geldtransit; sie werden dort nicht noch einmal gebucht.</p>
      <label className="block font-medium">Stripe-CSV<input type="file" accept=".csv,text/csv" disabled={busy || Boolean(result)} className="form-input mt-1 block w-full" onChange={event => void loadFile(event.target.files?.[0])} /></label>
      {file && <p>{file.fileName}: {file.rows.length} Zeilen gelesen.</p>}
      <label className="block font-medium">Stripe-Kontokennung<input className="form-input mt-1 w-full" value={accountKey} maxLength={100} disabled={busy || Boolean(result)} onChange={event => { setAccountKey(event.target.value); invalidate(); }} placeholder="z. B. Stripe-Konto der GbR" /><span className="mt-1 block font-normal text-gray-600">Die Kontokennung wird zur Herkunft der Buchungen gespeichert. Bereits importierte Stripe-Transaktions-IDs werden unabhängig von dieser Bezeichnung erkannt.</span></label>
      <p className="text-gray-600">Die Auswahl speichert den Steuersatz; die steuerliche Behandlung bleibt unvollständig und muss in den Buchungen ergänzt werden. Für Stripe-Gebühren kann insbesondere das Reverse-Charge-Verfahren relevant sein. 0 % bedeutet nicht automatisch steuerfrei.</p>
      <div className="grid gap-4 sm:grid-cols-2">{([['Umsatzsteuer auf Einnahmen', incomeTaxRate, setIncomeTaxRate], ['Steuersatz auf Gebühren', feeTaxRate, setFeeTaxRate]] as const).map(([label, value, setValue]) => <label key={label} className="block font-medium">{label}<select className="form-input mt-1 w-full" value={value} disabled={busy || Boolean(result)} onChange={event => { setValue(event.target.value); invalidate(); }}><option value="">Bitte geprüft auswählen</option><option value="0">0 %</option><option value="7">7 %</option><option value="19">19 %</option></select></label>)}</div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      {shown && <section aria-label="Importergebnis" className="space-y-3"><h3 className="font-semibold">{result ? 'Ergebnis' : 'Vorschau'}</h3><p>{shown.summary.total} Zeilen · {shown.summary.valid} bereit · {shown.summary.duplicate} Duplikate · {shown.summary.errors} mit Fehlern</p><p>Einnahmen: {money(shown.summary.amountCents)} · Gebühren: {money(shown.summary.feeCents)}</p>{(shown.warnings ?? []).map(warning => <p key={warning} role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{warning}</span></p>)}{!result && shown.summary.errors > 0 && <p className="text-amber-700">Bitte Fehler vor der Übernahme klären. Die Datei wird nicht teilweise übernommen.</p>}<div className="max-h-72 overflow-auto rounded-lg border border-gray-200"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Zeile</th><th className="p-2">Datum</th><th className="p-2">Zahlung / Gebühr</th><th className="p-2">Prüfung</th></tr></thead><tbody>{shown.rows.map((row, i) => <tr key={`${row.rowNumber}-${i}`} className="border-t border-gray-200"><td className="p-2">{row.rowNumber}</td><td className="p-2">{row.date || '–'}</td><td className="p-2 whitespace-nowrap">{money(row.amountCents || 0)} / {money(row.feeCents || 0)}</td><td className="p-2 break-words">{row.status === 'valid' ? 'Bereit' : row.status === 'duplicate' ? 'Duplikat' : 'Fehler'}{row.messages.length > 0 && `: ${row.messages.join(' · ')}`}</td></tr>)}</tbody></table></div></section>}
    </div>
  </DialogShell>;
}
