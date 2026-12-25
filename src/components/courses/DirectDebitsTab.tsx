import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Ban, Check, Download, FileDown, Landmark, Plus, Undo2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCustomers } from '../../context/CustomerContext';
import { useFeedback } from '../../context/FeedbackContext';
import { useInvoices } from '../../context/InvoiceContext';
import { directDebitApi, type DirectDebitBatch, type DirectDebitItem, type DirectDebitOverview, type Mandate } from '../../services/coursesApi';
import { bankDayAfter, collectionDateError, creditorIdError } from '../../../backend/shared/courses/index.js';
import { downloadBlob } from '../../utils/blobUtils';
import { statusLabel } from '../../utils/statusDisplay';
import { ActionMenu, ActionMenuItem } from '../ActionMenu';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { LocalizedDateInput } from '../LocalizedDateInput';
import { Notice } from '../Notice';
import { StatusBadge, type StatusBadgeTone } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { byName, cardClass, errorText, inputClass, useCourseFormat, type CourseTabProps } from './courseFormat';
import { CentsInput, Field } from './courseUi';

const itemTone: Record<DirectDebitItem['status'], StatusBadgeTone> = { submitted: 'blue', paid: 'emerald', returned: 'rose', cancelled: 'gray' };
const primaryClass = 'btn-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold text-white transition hover:brightness-90 disabled:cursor-not-allowed disabled:opacity-50';

/** Kleiner Dialog mit eigenem Speicherzustand. */
function FormDialog({ title, icon, primaryLabel, danger, onClose, onSave, children }: { title: string; icon: typeof Landmark; primaryLabel?: string; danger?: boolean; onClose: () => void; onSave: () => Promise<void>; children: React.ReactNode }) {
  const titleId = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try { await onSave(); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  return <DialogShell unsavedChangesGuard titleId={titleId} icon={icon} title={title} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} danger={danger} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : primaryLabel} />}>
    <div className="space-y-4">{error && <Notice variant="error">{error}</Notice>}{children}</div>
  </DialogShell>;
}

function MandateDialog({ overview, onClose, onDone }: { overview: DirectDebitOverview; onClose: () => void; onDone: () => Promise<void> }) {
  const { customers } = useCustomers();
  const { locale, company } = useCourseFormat();
  const [customerId, setCustomerId] = useState('');
  const [form, setForm] = useState({ accountHolder: '', iban: '', reference: overview.nextReference, signedOn: overview.today });
  const taken = new Set(overview.mandates.filter(item => item.status === 'active').map(item => item.customerId));
  const choices = customers.filter(item => !taken.has(item.id)).sort(byName);
  const customer = customers.find(item => item.id === customerId);
  const print = async () => {
    const { downloadMandateForm } = await import('./coursePdf');
    await downloadMandateForm({
      creditorName: overview.creditor.name, creditorId: overview.creditor.creditorId, reference: form.reference, payer: form.accountHolder || customer?.name || '',
      creditorAddress: [company?.address, [company?.postalCode, company?.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    });
  };
  return <FormDialog title="Mandat erfassen" icon={Landmark} onClose={onClose} onSave={async () => { await directDebitApi.createMandate({ ...form, customerId }); await onDone(); }}>
    <Field label="Zahler" required><select required value={customerId} className={inputClass} onChange={event => {
      const next = customers.find(item => item.id === event.target.value);
      setCustomerId(event.target.value); setForm(current => ({ ...current, accountHolder: next?.name.slice(0, 70) ?? '' }));
    }}><option value="">Bitte wählen</option>{choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
    <Field label="Mandatsreferenz" required hint="Sie steht auf dem Formular und auf dem Kontoauszug des Zahlers."><input required maxLength={35} value={form.reference} onChange={event => setForm(current => ({ ...current, reference: event.target.value }))} className={inputClass} /></Field>
    <button type="button" onClick={() => void print()} disabled={Boolean(creditorIdError(overview.creditor.creditorId)) || !form.reference} className="action-button text-primary-custom"><FileDown className="h-4 w-4" />Formular zum Unterschreiben</button>
    <p className="border-t border-gray-200 pt-4 text-sm text-gray-600">Sobald das unterschriebene Formular vorliegt, übertragen Sie die Angaben. Bewahren Sie das Original auf.</p>
    <Field label="Kontoinhaber" required><input required maxLength={70} value={form.accountHolder} onChange={event => setForm(current => ({ ...current, accountHolder: event.target.value }))} className={inputClass} /></Field>
    <Field label="IBAN" required hint="Wird verschlüsselt gespeichert. Danach zeigen wir nur die letzten vier Stellen."><input required autoComplete="off" spellCheck={false} maxLength={42} value={form.iban} onChange={event => setForm(current => ({ ...current, iban: event.target.value }))} className={`${inputClass} uppercase`} /></Field>
    <Field label="Unterschrieben am" required><LocalizedDateInput required value={form.signedOn} onChange={value => setForm(current => ({ ...current, signedOn: value }))} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
  </FormDialog>;
}

export function DirectDebitsTab({ writable, canSettle }: CourseTabProps & { canSettle: boolean }) {
  const { can } = useAuth();
  const { confirm, notify } = useFeedback();
  const { refreshInvoices } = useInvoices();
  const { date, money, locale, company } = useCourseFormat();
  const [overview, setOverview] = useState<DirectDebitOverview | null>(null);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [collectionDate, setCollectionDate] = useState('');
  const [creditorId, setCreditorId] = useState('');
  const [day, setDay] = useState('');
  const [returned, setReturned] = useState({ reason: '', feeCents: null as number | null });
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'mandate' | 'creditor' | { confirm: DirectDebitBatch } | { back: DirectDebitItem } | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);
  const isAdmin = can('workspace.settings');

  const load = useCallback(async () => {
    try {
      const next = await directDebitApi.overview();
      setOverview(next); setError('');
      setCollectionDate(current => current && !collectionDateError(current, next.today) ? current : bankDayAfter(next.today, 3));
    } catch (loadError) { setError(errorText(loadError)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const finish = async (message: string, variant: 'success' | 'warning' = 'success') => { setDialog(null); await Promise.all([load(), refreshInvoices()]); notify({ variant, message }); };
  const attempt = async (work: () => Promise<void>) => { setBusy(true); try { await work(); } catch (workError) { notify({ variant: 'error', message: errorText(workError) }); await load(); } finally { setBusy(false); } };

  if (!overview) return error ? <Notice variant="error" action={<button type="button" className="action-button" onClick={() => void load()}>Erneut laden</button>}>{error}</Notice> : <TableSkeleton rows={5} columns={3} label="Lastschriften werden geladen …" className={cardClass} />;

  const eligible = overview.invoices.filter(item => !item.problem);
  const selected = eligible.filter(item => !excluded.has(item.id));
  const total = selected.reduce((sum, item) => sum + item.amountCents, 0);
  const dateProblem = collectionDateError(collectionDate, overview.today);
  const mandates = overview.mandates.filter(item => showRevoked || item.status === 'active');
  const openCreditor = () => { setCreditorId(overview.creditor.creditorId); setDialog('creditor'); };

  const download = async (id: string) => {
    const { filename, xml } = await directDebitApi.file(id);
    downloadBlob(new Blob([xml], { type: 'application/xml' }), filename);
  };
  const create = () => attempt(async () => {
    if (!await confirm({ title: 'Lastschriftdatei erstellen?', message: `${selected.length === 1 ? 'Ein Einzug' : `${selected.length} Einzüge`} über zusammen ${money(total)} zum ${date(collectionDate)}. Die Datei laden Sie anschließend selbst im Online-Banking hoch.`, confirmText: 'Datei erstellen' })) return;
    const batch = await directDebitApi.createBatch({ collectionDate, invoiceIds: selected.map(item => item.id) });
    await load();
    await download(batch.id);
    notify({ variant: 'success', message: 'Die Datei ist erstellt. Laden Sie sie jetzt im Online-Banking hoch.' });
  });
  const discard = (batch: DirectDebitBatch) => attempt(async () => {
    if (!await confirm({ title: 'Lastschriftdatei verwerfen?', message: 'Nur verwerfen, wenn Sie die Datei nicht bei der Bank eingereicht haben. Sonst wird doppelt eingezogen, sobald Sie eine neue erstellen.', confirmText: 'Nicht eingereicht, verwerfen', isDestructive: true })) return;
    await directDebitApi.cancelBatch(batch.id);
    await finish('Die Datei ist verworfen. Die Rechnungen stehen wieder zur Auswahl.');
  });
  const revoke = (mandate: Mandate) => attempt(async () => {
    if (!await confirm({ title: 'Mandat widerrufen?', message: `Vom Konto von ${mandate.accountHolder} wird danach nichts mehr eingezogen. Für einen neuen Einzug brauchen Sie ein neues Mandat.`, confirmText: 'Widerrufen', isDestructive: true })) return;
    await directDebitApi.revokeMandate(mandate.id);
    await finish('Das Mandat ist widerrufen.');
  });

  return <div className="space-y-5">
    {error && <Notice variant="error">{error}</Notice>}
    {!overview.encryptionReady && <Notice variant="warning" title="Verschlüsselung fehlt">Auf diesem Server ist kein <code>ENCRYPTION_KEY</code> gesetzt. Ohne ihn werden keine Bankdaten gespeichert.</Notice>}
    {overview.creditor.problem ? <Notice variant="info" title="Bevor Sie einziehen können" action={isAdmin && writable ? <button type="button" className="action-button" onClick={openCreditor}>Gläubiger-ID eintragen</button> : undefined}>
      {overview.creditor.problem} Außerdem brauchen Sie bei Ihrer Bank eine Vereinbarung für Lastschriften.
    </Notice> : <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600"><span>Gläubiger-ID <span className="font-medium text-gray-900">{overview.creditor.creditorId}</span></span>{isAdmin && writable && <button type="button" className="action-button" onClick={openCreditor}>Ändern</button>}</p>}

    <section className={cardClass} aria-labelledby="debit-open">
      <header className="border-b border-gray-200 px-4 py-3"><h2 id="debit-open" className="font-semibold text-gray-900">Einzuziehende Rechnungen</h2><p className="text-xs text-gray-500">Versendete, offene Rechnungen von Zahlern mit Mandat</p></header>
      {overview.invoices.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">Zurzeit ist nichts einzuziehen. Entwürfe erscheinen hier, sobald sie versendet sind.</p> : <>
        <ul className="divide-y divide-gray-100">{overview.invoices.map(item => <li key={item.id}><label className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2 text-sm">
          <input type="checkbox" className="h-5 w-5 shrink-0" disabled={Boolean(item.problem) || !writable} checked={!item.problem && !excluded.has(item.id)} onChange={() => setExcluded(current => { const next = new Set(current); if (!next.delete(item.id)) next.add(item.id); return next; })} />
          <span className="min-w-0 flex-1"><span className="block truncate font-medium text-gray-900">{item.customerName}</span><span className="block truncate text-xs text-gray-500">{item.invoiceNumber} · fällig {date(item.dueDate)}</span>{item.problem && <span className="block text-xs text-red-600">{item.problem}</span>}</span>
          <span className="shrink-0 tabular-nums text-gray-900">{money(item.amountCents)}</span>
        </label></li>)}</ul>
        {writable && <div className="flex flex-wrap items-end justify-between gap-4 border-t border-gray-200 bg-gray-50 px-4 py-3">
          <Field label="Einzugstermin" className="w-44" hint={dateProblem ? <span className="text-red-600">{dateProblem}</span> : undefined}><LocalizedDateInput required value={collectionDate} onChange={setCollectionDate} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
          <div className="flex flex-wrap items-center gap-4"><span className="text-sm font-semibold tabular-nums text-gray-900">{selected.length} {selected.length === 1 ? 'Einzug' : 'Einzüge'}, {money(total)}</span>
            <button type="button" className={primaryClass} disabled={busy || !selected.length || Boolean(dateProblem) || Boolean(overview.creditor.problem)} onClick={() => void create()}><Download className="h-4 w-4" />Datei erstellen</button></div>
        </div>}
      </>}
    </section>

    {overview.batches.length > 0 && <section className="space-y-3" aria-labelledby="debit-batches">
      <h2 id="debit-batches" className="text-sm font-semibold text-gray-900">Lastschriftdateien</h2>
      {overview.batches.map(batch => {
        const submitted = batch.items.filter(item => item.status === 'submitted');
        const untouched = submitted.length === batch.items.length;
        return <article key={batch.id} className={cardClass}>
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-3">
            <div className="min-w-0"><h3 className="text-sm font-semibold text-gray-900">Einzug zum {date(batch.collectionDate)}</h3><p className="truncate text-xs text-gray-500">{batch.messageId} · {money(batch.items.reduce((sum, item) => sum + item.amountCents, 0))}</p></div>
            {submitted.length > 0 && canSettle && <div className="flex flex-wrap items-center gap-2">
              {untouched && writable && <button type="button" className="action-button" disabled={busy} onClick={() => void attempt(() => download(batch.id))}><Download className="h-4 w-4" />Datei</button>}
              <button type="button" className="action-button text-primary-custom" disabled={busy || batch.collectionDate > overview.today} title={batch.collectionDate > overview.today ? 'Möglich ab dem Einzugstermin' : undefined} onClick={() => { setDay(batch.collectionDate); setDialog({ confirm: batch }); }}><Check className="h-4 w-4" />Eingang bestätigen</button>
              {untouched && <ActionMenu ariaLabel="Weitere Aktionen für die Datei"><ActionMenuItem icon={<Ban className="h-4 w-4" />} tone="red" onClick={() => void discard(batch)}>Verwerfen</ActionMenuItem></ActionMenu>}
            </div>}
          </header>
          <ul className="divide-y divide-gray-100">{batch.items.map(item => <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
            <span className="min-w-0 flex-1 basis-40"><span className="block truncate font-medium text-gray-900">{item.customerName}</span><span className="block truncate text-xs text-gray-500">{item.invoiceNumber} · Konto … {item.ibanLast4}{item.returnedOn && ` · zurück am ${date(item.returnedOn)}`}{item.returnReason && ` · ${item.returnReason}`}</span></span>
            <StatusBadge tone={itemTone[item.status]} label={statusLabel('directDebitItem', item.status)} />
            <span className="tabular-nums text-gray-900">{money(item.amountCents)}</span>
            {canSettle && (item.status === 'submitted' || item.status === 'paid') && <button type="button" className="action-button" onClick={() => { setDay(overview.today); setReturned({ reason: '', feeCents: null }); setDialog({ back: item }); }}><Undo2 className="h-4 w-4" />Rücklastschrift</button>}
          </li>)}</ul>
        </article>;
      })}
    </section>}

    <section className={cardClass} aria-labelledby="debit-mandates">
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-4 py-2"><h2 id="debit-mandates" className="font-semibold text-gray-900">Mandate</h2>
        {writable && overview.encryptionReady && <button type="button" className="action-button text-primary-custom" onClick={() => setDialog('mandate')}><Plus className="h-4 w-4" />Mandat erfassen</button>}</header>
      {mandates.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">Noch kein Mandat. Ein Zahler erlaubt den Einzug mit seiner Unterschrift.</p>
        : <ul className="divide-y divide-gray-100">{mandates.map(item => <li key={item.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
          <span className="min-w-0 flex-1"><span className="block truncate font-medium text-gray-900">{item.customerName}</span><span className="block text-xs text-gray-500">{item.reference} · Konto … {item.ibanLast4} · unterschrieben {date(item.signedOn)}</span></span>
          {item.status === 'revoked' ? <StatusBadge tone="gray" label={`Widerrufen ${date(item.revokedOn)}`} /> : item.expiresOn < overview.today ? <StatusBadge tone="rose" label="Abgelaufen" /> : <span className="hidden text-xs text-gray-500 sm:inline">gültig bis {date(item.expiresOn)}</span>}
          {item.status === 'active' && canSettle && <ActionMenu ariaLabel={`Aktionen für das Mandat von ${item.customerName}`}><ActionMenuItem icon={<Ban className="h-4 w-4" />} tone="red" onClick={() => void revoke(item)}>Widerrufen</ActionMenuItem></ActionMenu>}
        </li>)}</ul>}
      {overview.mandates.some(item => item.status === 'revoked') && <button type="button" aria-expanded={showRevoked} onClick={() => setShowRevoked(value => !value)} className="min-h-11 w-full border-t border-gray-200 px-4 text-left text-xs font-semibold text-gray-600">{showRevoked ? 'Widerrufene ausblenden' : 'Widerrufene zeigen'}</button>}
    </section>

    {dialog === 'creditor' && <FormDialog title="Gläubiger-ID" icon={Landmark} onClose={() => setDialog(null)} onSave={async () => { await directDebitApi.saveCreditorId(creditorId); await finish('Die Gläubiger-ID ist gespeichert.'); }}>
      <Field label="Gläubiger-Identifikationsnummer" required hint="Sie beantragen sie kostenlos bei der Deutschen Bundesbank. Eine deutsche Nummer hat 18 Zeichen."><input required autoComplete="off" spellCheck={false} maxLength={42} value={creditorId} onChange={event => setCreditorId(event.target.value)} className={`${inputClass} uppercase`} placeholder="DE98ZZZ09999999999" /></Field>
    </FormDialog>}
    {dialog === 'mandate' && <MandateDialog overview={overview} onClose={() => setDialog(null)} onDone={() => finish('Das Mandat ist gespeichert.')} />}
    {dialog && typeof dialog === 'object' && 'confirm' in dialog && <FormDialog title="Eingang bestätigen" icon={Check} primaryLabel="Zahlungen buchen" onClose={() => setDialog(null)} onSave={async () => {
      const { booked, skipped } = await directDebitApi.confirmBatch(dialog.confirm.id, day);
      await finish(`${booked === 1 ? 'Eine Zahlung ist' : `${booked} Zahlungen sind`} gebucht.${skipped.length ? ` Schon anders bezahlt und jetzt zu viel eingezogen: ${skipped.join(', ')}.` : ''}`, skipped.length ? 'warning' : 'success');
    }}>
      <p className="text-sm text-gray-600">Bestätigen Sie erst, wenn der Sammelbetrag auf Ihrem Konto ist. Alle noch offenen Einzüge dieser Datei werden dann als bezahlt gebucht. Erfassen Sie Rücklastschriften einzeln. Buchen Sie den Sammelbetrag beim Kontoabgleich nicht noch einmal.</p>
      <Field label="Gutgeschrieben am" required><LocalizedDateInput required value={day} onChange={setDay} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
    </FormDialog>}
    {dialog && typeof dialog === 'object' && 'back' in dialog && <FormDialog title="Rücklastschrift erfassen" icon={Undo2} primaryLabel="Rücklastschrift buchen" danger onClose={() => setDialog(null)} onSave={async () => {
      const { previousYear } = await directDebitApi.returnItem(dialog.back.id, { returnedOn: day, reason: returned.reason, feeCents: returned.feeCents ?? 0 });
      await finish(previousYear ? 'Die Rechnung ist wieder offen. Die Zahlung lag im Vorjahr: Bitte prüfen Sie mit Ihrer Steuerberatung, in welches Jahr die Korrektur gehört.' : 'Die Rechnung ist wieder offen.', previousYear ? 'warning' : 'success');
    }}>
      <p className="text-sm text-gray-600">{dialog.back.invoiceNumber} von {dialog.back.customerName} über {money(dialog.back.amountCents)} ist danach wieder offen.</p>
      <Field label="Zurückgebucht am" required><LocalizedDateInput required value={day} onChange={setDay} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
      <Field label="Grund"><input maxLength={200} value={returned.reason} onChange={event => setReturned(current => ({ ...current, reason: event.target.value }))} className={inputClass} placeholder="z. B. Konto nicht gedeckt" /></Field>
      <Field label="Gebühr Ihrer Bank" hint="Wird als Ausgabe unter Bankgebühren gebucht."><CentsInput value={returned.feeCents} onChange={value => setReturned(current => ({ ...current, feeCents: value }))} /></Field>
    </FormDialog>}
  </div>;
}
