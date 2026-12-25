import { useId, useState, type FormEvent } from 'react';
import { Check, KeyRound, Store } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { publicUrl, shopApi, type NumberSeries, type ShopConnection } from '../../services/shopApi';
import { SHOP_TRIGGERS, type ShopConnectionInput, type ShopPaymentSource, type ShopSystem, type ShopTrigger } from '../../../backend/shared/shop/index.js';
import { errorText, inputClass } from '../courses/courseFormat';
import { Field } from '../courses/courseUi';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { Notice } from '../Notice';
import { CopyField } from './CopyField';

const DOCS = 'https://github.com/TingelTangelBob/SoloOffice/blob/main/docs/shop-schnittstelle.md';

export function ConnectionDialog({ system, connection, series, onClose, onSaved }: { system: ShopSystem | null; connection: ShopConnection | null; series: NumberSeries[]; onClose: () => void; onSaved: (connection: ShopConnection, key: string | null) => void }) {
  const titleId = useId();
  const [form, setForm] = useState<ShopConnectionInput>(() => connection
    ? { name: connection.name, trigger: connection.trigger, paymentSource: connection.paymentSource, sendMail: connection.sendMail, numberSeriesId: connection.numberSeriesId }
    : { name: system?.name ?? '', trigger: 'shipped', paymentSource: 'import', sendMail: false, numberSeriesId: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<ShopConnectionInput>) => setForm(current => ({ ...current, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      if (connection) onSaved(await shopApi.updateConnection(connection.id, form), null);
      else if (system) { const result = await shopApi.createConnection({ ...form, kind: system.kind, system: system.id }); onSaved(result.connection, result.key); }
    } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  return <DialogShell unsavedChangesGuard titleId={titleId} icon={Store} title={connection ? 'Verbindung bearbeiten' : `${system?.name} verbinden`} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : connection ? 'Speichern' : 'Weiter'} primaryIcon={connection ? undefined : Check} />}>
    <div className="space-y-4">
      {error && <Notice variant="error">{error}</Notice>}
      <Field label="Name" required hint="So heißt der Shop in Ihrer Bestellliste."><input required maxLength={80} value={form.name} onChange={event => set({ name: event.target.value })} className={inputClass} /></Field>
      <Field label="Wann soll die Rechnung entstehen?"><select value={form.trigger} onChange={event => set({ trigger: event.target.value as ShopTrigger })} className={inputClass}>{Object.entries(SHOP_TRIGGERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="Woher kommen die Zahlungen in die EÜR?" hint={form.paymentSource === 'import'
        ? 'Empfohlen, wenn Sie Kontoauszug oder Stripe importieren. Die Rechnung gilt als bezahlt, die Einnahme bucht der Import. So zählt nichts doppelt.'
        : 'SoloOffice bucht die Einnahme am Zahltag. Importieren Sie die Auszahlungen Ihres Zahlungsanbieters dann nicht zusätzlich. Gebühren und Rückzahlungen tragen Sie selbst ein.'}>
        <select value={form.paymentSource} onChange={event => set({ paymentSource: event.target.value as ShopPaymentSource })} className={inputClass}><option value="import">Aus Kontoauszug oder Zahlungsimport</option><option value="shop">Direkt aus dem Shop</option></select></Field>
      <Field label="Nummernkreis" hint={series.length ? undefined : 'Eigene Nummernkreise für den Shop legen Sie unter Einstellungen, Rechnungen & Zahlung an.'}><select value={form.numberSeriesId ?? ''} onChange={event => set({ numberSeriesId: event.target.value || null })} className={inputClass}><option value="">Wie alle anderen Rechnungen</option>{series.map(item => <option key={item.id} value={item.id}>{item.name} ({item.invoicePattern})</option>)}</select></Field>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-gray-700"><input type="checkbox" checked={form.sendMail} onChange={event => set({ sendMail: event.target.checked })} className="mt-0.5 h-5 w-5 shrink-0" /><span><span className="block font-medium">Belege gleich per E-Mail senden</span><span className="block text-xs text-gray-500">Rechnung und Gutschrift gehen als PDF an die Adresse aus der Bestellung. Schalten Sie das erst ein, wenn die ersten Rechnungen stimmen.</span></span></label>
    </div>
  </DialogShell>;
}

/** Zweiter Schritt: Adresse und Schlüssel im Shop eintragen. */
export function SetupDialog({ connection, secret, onClose }: { connection: ShopConnection; secret: string | null; onClose: () => void }) {
  const titleId = useId();
  const { notify } = useFeedback();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const shopify = connection.kind === 'shopify';
  const address = publicUrl(connection.hookPath ?? '/api/shop/v1');
  const local = /^http:|\/\/(localhost|127\.)/.test(address);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!shopify) { onClose(); return; }
    setSaving(true); setError('');
    try { await shopApi.saveSecret(connection.id, value); notify({ variant: 'success', message: 'Der Shop ist verbunden.' }); onClose(); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  const steps = shopify ? [
    'Öffnen Sie in Shopify „Einstellungen“, dann „Benachrichtigungen“ und „Webhooks“.',
    'Legen Sie einen Webhook für das Ereignis „Bestellungsaktualisierung“ (Order update) im Format JSON an und fügen Sie die Adresse ein.',
    'Shopify zeigt unter der Liste einen Schlüssel, mit dem alle Webhooks signiert werden. Tragen Sie ihn hier ein.',
  ] : connection.kind === 'woocommerce' ? [
    'Öffnen Sie in WordPress „WooCommerce“, „Einstellungen“, „Erweitert“ und „Webhooks“.',
    'Legen Sie einen Webhook an: Status „Aktiv“, Thema „Bestellung aktualisiert“.',
    'Tragen Sie Adresse und Schlüssel ein (Felder „Auslieferungs-URL“ und „Geheimnis“) und speichern Sie.',
  ] : [
    'Ihr Shop oder ein Werkzeug wie n8n sendet jede Bestellung an die Schnittstelle, noch einmal bei Zahlung, Versand und Stornierung.',
    'Der Schlüssel steht in jeder Anfrage im Kopf „Authorization: Bearer …“. Er gehört auf den Server des Shops, nie in die Webseite.',
    'SoloOffice antwortet mit Rechnungsnummer und PDF-Adresse.',
  ];
  return <DialogShell titleId={titleId} icon={KeyRound} title={`${connection.name}: im Shop eintragen`} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={shopify ? onClose : undefined} cancelLabel="Später" primaryDisabled={saving} primaryIcon={Check} primaryLabel={shopify ? 'Verbinden' : 'Fertig'} />}>
    <div className="space-y-4 text-sm">
      {error && <Notice variant="error">{error}</Notice>}
      {local && <Notice variant="warning">Diese Adresse ist nicht über https aus dem Internet erreichbar. Ihr Shop kann so nichts senden.</Notice>}
      <ol className="list-decimal space-y-2 pl-5 text-gray-700">{steps.map(step => <li key={step}>{step}</li>)}</ol>
      <CopyField label={connection.kind === 'api' ? 'Adresse der Schnittstelle' : 'Adresse'} value={address} />
      {secret && <CopyField label="Schlüssel" value={secret} hint="Er wird nur jetzt angezeigt. Geht er verloren, erstellen Sie einen neuen." />}
      {shopify && <Field label="Schlüssel aus Shopify" required hint="Er wird verschlüsselt gespeichert und danach nicht mehr angezeigt."><input required type="password" autoComplete="off" spellCheck={false} maxLength={200} value={value} onChange={event => setValue(event.target.value)} className={inputClass} /></Field>}
      {connection.kind === 'api' && <p><a href={DOCS} target="_blank" rel="noreferrer" className="font-medium text-primary-custom hover:underline">Anleitung für Entwickler mit Beispielen</a></p>}
      <p className="text-gray-500">Bestellungen von früher holt SoloOffice nicht nach. Eine alte Bestellung kommt an, sobald sie sich im Shop ändert.</p>
    </div>
  </DialogShell>;
}
