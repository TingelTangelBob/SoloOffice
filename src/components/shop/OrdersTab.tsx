import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { usePageSearch } from '../../context/PageSearchContext';
import { shopApi, type ShopOrderFilter, type ShopOrderList, type ShopOrderView } from '../../services/shopApi';
import type { ExtensionPageProps } from '../../extensions/registry';
import { cardClass, errorText, useCourseFormat } from '../courses/courseFormat';
import { EmptyState } from '../EmptyState';
import { Notice } from '../Notice';
import { StatusBadge } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { OrderDialog } from './OrderDialog';
import { customerName, orderBadge } from './orderStatus';

const FILTERS: Array<[ShopOrderFilter, string]> = [['attention', 'Zu erledigen'], ['waiting', 'Warten'], ['done', 'Erledigt'], ['all', 'Alle']];
const EMPTY: Record<ShopOrderFilter, string> = {
  attention: 'Alles erledigt. Neue Bestellungen laufen von selbst durch.', waiting: 'Keine Bestellung wartet auf Versand oder Zahlung.', done: 'Noch keine Bestellung ist abgeschlossen.', all: 'Noch keine Bestellungen.',
};

export function OrdersTab({ writable, onNavigate }: { writable: boolean; onNavigate: ExtensionPageProps['onNavigate'] }) {
  const { query } = usePageSearch({ placeholder: 'Bestellungen durchsuchen …' });
  const { date, money } = useCourseFormat();
  const [filter, setFilter] = useState<ShopOrderFilter | null>(null);
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ShopOrderList | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<ShopOrderView | null>(null);
  const version = useRef(0);
  const search = query.trim();

  const load = useCallback(async () => {
    const current = ++version.current;
    try {
      let next = await shopApi.orders(filter ?? 'attention', search, page);
      // Beim ersten Öffnen die Ansicht wählen, in der etwas steht.
      if (!filter) {
        const start: ShopOrderFilter = next.counts.attention ? 'attention' : 'all';
        if (start !== 'attention') next = await shopApi.orders(start, search, page);
        if (version.current !== current) return;
        setFilter(start);
      }
      if (version.current === current) { setList(next); setError(''); }
    } catch (loadError) { if (version.current === current) setError(errorText(loadError)); }
  }, [filter, search, page]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 250 : 0);
    return () => { window.clearTimeout(timer); version.current += 1; };
  }, [load, search]);
  useEffect(() => { setPage(1); }, [search]);

  if (!list) return error ? <Notice variant="error" action={<button type="button" className="action-button" onClick={() => void load()}>Erneut laden</button>}>{error}</Notice> : <TableSkeleton rows={6} columns={4} label="Bestellungen werden geladen …" className={cardClass} />;
  if (!list.counts.all) return <EmptyState variant="invoices" title="Noch keine Bestellungen" description="Verbinden Sie Ihren Shop. Danach erscheint hier jede neue Bestellung, und die Rechnung entsteht von selbst." action={{ label: 'Shop verbinden', onClick: () => onNavigate('shop', 'connections') }} />;

  const choose = (next: ShopOrderFilter) => { setFilter(next); setPage(1); };
  return <div className="space-y-4">
    {error && <Notice variant="error">{error}</Notice>}
    <div className="flex flex-wrap gap-2" role="group" aria-label="Bestellungen filtern">
      {FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => choose(id)} className="filter-chip">{label}<span className="filter-chip-count">{list.counts[id]}</span></button>)}
    </div>
    <section className={cardClass}>
      {!list.orders.length ? <p className="p-6 text-center text-sm text-gray-500">{search ? 'Keine Bestellung passt zur Suche.' : EMPTY[filter ?? 'all']}</p> : <ul className="divide-y divide-gray-100">
        {list.orders.map(order => { const badge = orderBadge(order); return <li key={order.id}>
          <button type="button" onClick={() => setOpen(order)} className="grid min-h-16 w-full grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-3 gap-y-1 px-4 py-3 text-left text-sm transition-colors hover:bg-gray-50 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)_7rem_1rem]">
            <span className="min-w-0"><span className="block truncate font-medium text-gray-900">{customerName(order)}</span><span className="block truncate text-xs text-gray-500">{order.orderNumber} · {order.connectionName}</span></span>
            <span className="hidden text-gray-700 md:block">{date(order.orderedOn)}</span>
            <span className="col-start-1 row-start-2 min-w-0 md:col-start-auto md:row-start-auto"><StatusBadge label={badge.label} tone={badge.tone} /></span>
            <span className="col-start-2 row-start-1 whitespace-nowrap text-right font-medium tabular-nums text-gray-900 md:col-start-auto md:row-start-auto">{order.currency === 'EUR' ? money(order.totalCents) : `${(order.totalCents / 100).toFixed(2)} ${order.currency}`}</span>
            <ChevronRight className="col-start-3 row-span-2 row-start-1 h-4 w-4 text-gray-400 md:col-start-auto md:row-span-1 md:row-start-auto" aria-hidden="true" />
          </button>
        </li>; })}
      </ul>}
    </section>
    {(page > 1 || list.more) && <nav className="flex items-center justify-between text-sm" aria-label="Seiten">
      <button type="button" className="action-button" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Neuere</button><span className="text-gray-500">Seite {page}</span>
      <button type="button" className="action-button" disabled={!list.more} onClick={() => setPage(value => value + 1)}>Ältere</button>
    </nav>}
    {open && <OrderDialog order={open} writable={writable} onNavigate={onNavigate} onChanged={next => { setOpen(next); void load(); }} onClose={() => setOpen(null)} />}
  </div>;
}
