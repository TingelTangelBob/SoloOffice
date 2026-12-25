import { useId, useState } from 'react';
import { Check, ExternalLink, FileText, Mail, Package, RotateCcw, Undo2 } from 'lucide-react';
import { useCustomers } from '../../context/CustomerContext';
import { useFeedback } from '../../context/FeedbackContext';
import { useInvoices } from '../../context/InvoiceContext';
import { shopApi, type ShopMailState, type ShopOrderView } from '../../services/shopApi';
import type { ExtensionPageProps } from '../../extensions/registry';
import { errorText, useCourseFormat } from '../courses/courseFormat';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { Notice } from '../Notice';
import { StatusBadge } from '../StatusBadge';
import { orderBadge } from './orderStatus';

const MAIL: Partial<Record<ShopMailState, string>> = { pending: 'E-Mail wird versendet', sending: 'E-Mail wird versendet', sent: 'per E-Mail versendet' };

export function OrderDialog({ order, writable, onNavigate, onChanged, onClose }: { order: ShopOrderView; writable: boolean; onNavigate: ExtensionPageProps['onNavigate']; onChanged: (order: ShopOrderView) => void; onClose: () => void }) {
  const titleId = useId();
  const { confirm, notify } = useFeedback();
  const { refreshInvoices } = useInvoices();
  const { refreshCustomers } = useCustomers();
  const { date, money, locale } = useCourseFormat();
  const [busy, setBusy] = useState(false);
  const badge = orderBadge(order);
  const { customer } = order;
  const amount = (cents: number) => order.currency === 'EUR' ? money(cents) : `${(cents / 100).toFixed(2)} ${order.currency}`;
  const credited = order.refunds.filter(refund => refund.state === 'credited').reduce((sum, refund) => sum + refund.totalCents, 0);
  const hint = Boolean(order.problem) || order.mailState === 'failed' || order.refunds.some(refund => refund.problem || refund.mailState === 'failed');

  const run = async (work: () => Promise<ShopOrderView>, message: string) => {
    setBusy(true);
    try {
      const next = await work();
      onChanged(next);
      await Promise.all([refreshInvoices(), refreshCustomers()]).catch(() => undefined);
      window.dispatchEvent(new Event('solooffice-finance-changed'));
      if (!next.problem) notify({ variant: 'success', message });
    } catch (error) { notify({ variant: 'error', message: errorText(error) }); } finally { setBusy(false); }
  };
  const invoice = async () => {
    const early = !order.problem && !order.shippedOn && !order.paidOn;
    if ((order.problem || early) && !await confirm({ title: 'Rechnung erstellen?', message: order.problem?.message ?? 'Die Bestellung ist weder bezahlt noch versendet. Die Rechnung ist danach fest und lässt sich nur mit einer Gutschrift aufheben.', confirmText: 'Rechnung erstellen' })) return;
    await run(() => shopApi.createInvoice(order.id, Boolean(order.problem)), 'Die Rechnung ist erstellt.');
  };
  const credit = async () => {
    if (!await confirm({ title: 'Gutschrift erstellen?', message: `Über ${amount(order.totalCents - credited)} zur Rechnung ${order.invoiceNumber}. Das Geld zahlen Sie dem Kunden selbst zurück, etwa im Shop.`, confirmText: 'Gutschrift erstellen' })) return;
    await run(() => shopApi.creditRest(order.id, 'Stornierung'), 'Die Gutschrift ist erstellt.');
  };
  const dismiss = async () => {
    if (order.state === 'open' && !await confirm({ title: 'Ohne Rechnung abschließen?', message: 'SoloOffice erstellt dann keine Rechnung mehr für diese Bestellung. Sie können sie später wieder öffnen.', confirmText: 'Abschließen' })) return;
    await run(() => shopApi.dismiss(order.id), order.state === 'open' ? 'Die Bestellung ist abgeschlossen.' : 'Der Hinweis ist erledigt.');
  };
  const canInvoice = writable && order.state === 'open' && (!order.problem || order.problem.confirmable || order.problem.code === 'company_incomplete');

  return <DialogShell titleId={titleId} icon={Package} title={`Bestellung ${order.orderNumber}`} size="lg" onClose={onClose} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} cancelLabel="Schließen" hidePrimary={!canInvoice} primaryType="button" primaryIcon={FileText} primaryLabel="Rechnung erstellen" primaryDisabled={busy} onPrimary={() => void invoice()} />}>
    <div className="space-y-5 text-sm">
      {order.problem && <Notice variant="warning">{order.problem.message}</Notice>}
      {order.refunds.filter(refund => refund.problem).map(refund => <Notice key={refund.id} variant="warning">{refund.problem?.message}</Notice>)}
      {order.mailState === 'failed' && <Notice variant="error" title="E-Mail nicht versendet">{order.mailError}</Notice>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><StatusBadge label={badge.label} tone={badge.tone} /><span className="text-gray-600">{order.connectionName}</span></div>
      <div className="grid gap-5 sm:grid-cols-2">
        <address className="not-italic text-gray-700"><span className="block font-medium text-gray-900">{customer.company || customer.name || 'Kundendaten nach 90 Tagen entfernt'}</span>
          {[customer.company ? customer.name : '', customer.address, customer.addressSupplement, [customer.postalCode, customer.city].filter(Boolean).join(' '), customer.country && customer.country !== 'DE' ? new Intl.DisplayNames([locale], { type: 'region' }).of(customer.country) : '', customer.email].filter(Boolean).map(value => <span key={value} className="block break-words">{value}</span>)}
        </address>
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1 text-gray-700">
          {([['Bestellt', order.orderedOn], ['Bezahlt', order.paidOn], ['Versendet', order.shippedOn], ['Rechnung', order.invoicedOn]] as const).map(([label, day]) => <div key={label} className="contents"><dt className="text-gray-500">{label}</dt><dd>{date(day)}</dd></div>)}
        </dl>
      </div>
      {order.lines.length > 0 && <ul className="divide-y divide-gray-100 border-y border-gray-200">{order.lines.map((line, index) => <li key={index} className="flex gap-4 py-2">
        <span className="min-w-0 flex-1 break-words text-gray-900">{line.quantity !== 1 && `${line.quantity.toLocaleString(locale)} × `}{line.description}<span className="block text-xs text-gray-500">{line.taxRate.toLocaleString(locale)} % USt.{line.discountCents ? `, ${amount(line.discountCents)} Rabatt abgezogen` : ''}</span></span>
        <span className="whitespace-nowrap tabular-nums text-gray-700">{amount(line.totalCents)}</span></li>)}
        <li className="flex justify-between py-2 font-semibold text-gray-900"><span>Endbetrag</span><span className="tabular-nums">{amount(order.totalCents)}</span></li>
      </ul>}
      {order.invoiceId && <p className="text-gray-700">Rechnung <button type="button" className="font-medium text-primary-custom hover:underline" onClick={() => onNavigate('invoices', undefined, undefined, order.invoiceId ?? undefined)}>{order.invoiceNumber}</button>{MAIL[order.mailState] && `, ${MAIL[order.mailState]}`}</p>}
      {order.refunds.filter(refund => refund.creditNoteNumber).map(refund => <p key={refund.id} className="text-gray-700">Gutschrift {refund.creditNoteNumber} über {amount(refund.totalCents)}{refund.reason && ` (${refund.reason})`}{MAIL[refund.mailState] && `, ${MAIL[refund.mailState]}`}</p>)}
      {writable && <div className="flex flex-wrap gap-2 empty:hidden">
        {order.invoiceId && <button type="button" className="action-button" onClick={() => onNavigate('invoices', undefined, undefined, order.invoiceId ?? undefined)}><ExternalLink className="h-4 w-4" />Rechnung öffnen</button>}
        {order.invoiceId && customer.email && !['pending', 'sending'].includes(order.mailState) && <button type="button" className="action-button" disabled={busy} onClick={() => void run(() => shopApi.sendMail(order.id), 'Die Rechnung ist unterwegs.')}><Mail className="h-4 w-4" />{order.mailState === 'none' ? 'Per E-Mail senden' : 'Erneut senden'}</button>}
        {order.state === 'invoiced' && credited < order.totalCents && order.lines.length > 0 && <button type="button" className="action-button" disabled={busy} onClick={() => void credit()}><Undo2 className="h-4 w-4" />{credited ? 'Rest gutschreiben' : 'Gutschrift erstellen'}</button>}
        {order.state === 'open' && <button type="button" className="action-button" disabled={busy} onClick={() => void dismiss()}><Check className="h-4 w-4" />Ohne Rechnung abschließen</button>}
        {order.state !== 'open' && hint && <button type="button" className="action-button" disabled={busy} onClick={() => void dismiss()}><Check className="h-4 w-4" />Hinweis erledigt</button>}
        {order.state === 'dismissed' && <button type="button" className="action-button" disabled={busy} onClick={() => void run(() => shopApi.reopen(order.id), 'Die Bestellung ist wieder offen.')}><RotateCcw className="h-4 w-4" />Wieder öffnen</button>}
      </div>}
    </div>
  </DialogShell>;
}
