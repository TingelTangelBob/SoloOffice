import type { ShopOrderView } from '../../services/shopApi';
import type { StatusBadgeTone } from '../StatusBadge';

export const customerName = (order: ShopOrderView) => order.customer.company || order.customer.name || (order.state === 'open' ? 'Ohne Namen' : 'Kundendaten entfernt');

export const mailFailed = (order: ShopOrderView) => order.mailState === 'failed' || order.refunds.some(refund => refund.mailState === 'failed');

/** Ein Wort zum Stand der Bestellung. Probleme gehen vor. */
export function orderBadge(order: ShopOrderView): { label: string; tone: StatusBadgeTone } {
  if (order.problem || order.refunds.some(refund => refund.problem)) return { label: 'Bitte prüfen', tone: 'amber' };
  if (mailFailed(order)) return { label: 'E-Mail nicht versendet', tone: 'rose' };
  if (order.state === 'cancelled') return { label: 'Storniert', tone: 'gray' };
  if (order.state === 'dismissed') return { label: 'Ohne Rechnung erledigt', tone: 'gray' };
  if (order.state === 'invoiced') {
    const credited = order.refunds.filter(refund => refund.state === 'credited').reduce((sum, refund) => sum + refund.totalCents, 0);
    if (credited >= order.totalCents) return { label: 'Gutgeschrieben', tone: 'gray' };
    return { label: credited ? `${order.invoiceNumber}, Teil erstattet` : order.invoiceNumber ?? 'Rechnung erstellt', tone: 'emerald' };
  }
  if (order.trigger === 'manual') return { label: 'Bereit für die Rechnung', tone: 'amber' };
  return { label: order.trigger === 'paid' ? 'Wartet auf Zahlung' : 'Wartet auf Versand', tone: 'blue' };
}
