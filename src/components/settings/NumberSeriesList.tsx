import { useEffect, useId, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Edit, Hash, Plus, Trash2 } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { numberSeriesApi, type NumberSeries, type NumberSeriesInput } from '../../services/shopApi';
import { formatInvoiceNumberPattern, validateInvoiceNumberPattern } from '../../utils/invoiceNumberPattern';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { Notice } from '../Notice';
import { SettingsField } from './SettingsUi';

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Das hat nicht geklappt. Bitte noch einmal versuchen.';

function SeriesDialog({ series, onClose, onSaved }: { series: NumberSeries | null; onClose: () => void; onSaved: () => void }) {
  const titleId = useId();
  const [form, setForm] = useState<NumberSeriesInput>(series ?? { name: 'Shop', invoicePattern: 'SHOP-{YYYY}-{NNN}', creditNotePattern: 'SHOPGS-{YYYY}-{NNN}', startNumber: 1 });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // Das Portal trennt nur das DOM; in React liefe das Ereignis ins Einstellungsformular weiter.
    event.stopPropagation();
    setSaving(true); setError('');
    const { name, invoicePattern, creditNotePattern, startNumber } = form;
    try { await numberSeriesApi.save({ name, invoicePattern, creditNotePattern, startNumber }, series?.id); onSaved(); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  const pattern = (key: 'invoicePattern' | 'creditNotePattern', label: string) => {
    const problem = validateInvoiceNumberPattern(form[key]);
    return <SettingsField id={`series-${key}`} label={label} error={problem || undefined} hint={problem ? undefined : `Vorschau: ${formatInvoiceNumberPattern(form[key], new Date(), form.startNumber)}`}>
      <input id={`series-${key}`} required maxLength={50} value={form[key]} onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))} className="form-input font-mono" />
    </SettingsField>;
  };
  // Die Einstellungen sind selbst ein Formular, der Dialog muss deshalb außerhalb liegen.
  return createPortal(<DialogShell unsavedChangesGuard titleId={titleId} icon={Hash} title={series ? 'Nummernkreis bearbeiten' : 'Nummernkreis anlegen'} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle footer={<DialogActions onCancel={onClose} primaryDisabled={saving} />}>
    <div className="space-y-4">
      {error && <Notice variant="error">{error}</Notice>}
      <SettingsField id="series-name" label="Name" required><input id="series-name" required maxLength={80} value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} className="form-input" /></SettingsField>
      {pattern('invoicePattern', 'Muster für Rechnungen')}
      {pattern('creditNotePattern', 'Muster für Gutschriften')}
      <SettingsField id="series-start" label="Startnummer" required><input id="series-start" type="number" required min={1} max={9999999} value={form.startNumber || ''} onChange={event => setForm(current => ({ ...current, startNumber: Number(event.target.value) }))} className="form-input" /></SettingsField>
    </div>
  </DialogShell>, document.getElementById('app-shell') ?? document.body);
}

/** Weitere Nummernkreise neben dem Standard, etwa für den Onlineshop. */
export function NumberSeriesList() {
  const { confirm, notify } = useFeedback();
  const [series, setSeries] = useState<NumberSeries[]>([]);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<NumberSeries | 'new' | null>(null);
  const load = () => numberSeriesApi.list().then(list => { setSeries(list); setError(''); }, loadError => setError(errorText(loadError)));
  useEffect(() => { void load(); }, []);
  const remove = async (item: NumberSeries) => {
    if (!await confirm({ title: `Nummernkreis „${item.name}“ löschen?`, message: 'Es gibt noch keine Rechnung mit diesem Nummernkreis.', confirmText: 'Löschen', isDestructive: true })) return;
    try { await numberSeriesApi.remove(item.id); } catch (removeError) { notify({ variant: 'error', message: errorText(removeError) }); }
    await load();
  };
  const iconButton = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md';
  return <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
    <p className="text-sm font-medium text-gray-900">Weitere Nummernkreise</p>
    <p className="mt-1 text-xs text-gray-600">Zählen getrennt, etwa für den Onlineshop. Beim Schreiben einer Rechnung wählen Sie den Kreis aus.</p>
    {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    {series.length > 0 && <ul className="mt-3 space-y-2">{series.map(item => <li key={item.id} className="flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1 text-sm">
      <span className="min-w-0 flex-1"><span className="font-medium text-gray-900">{item.name}</span> <span className="break-all font-mono text-xs text-gray-600">{item.invoicePattern}</span></span>
      <button type="button" className={`${iconButton} text-gray-600 hover:bg-gray-100`} aria-label={`${item.name} bearbeiten`} onClick={() => setDialog(item)}><Edit className="h-4 w-4" /></button>
      {!item.inUse && <button type="button" className={`${iconButton} text-red-600 hover:bg-red-50`} aria-label={`${item.name} löschen`} onClick={() => void remove(item)}><Trash2 className="h-4 w-4" /></button>}
    </li>)}</ul>}
    <button type="button" onClick={() => setDialog('new')} className="btn-secondary mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"><Plus className="h-4 w-4" aria-hidden="true" />Nummernkreis</button>
    {dialog && <SeriesDialog series={dialog === 'new' ? null : dialog} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void load(); }} />}
  </div>;
}
