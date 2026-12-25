import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Pause, Play, Settings2, Trash2 } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { numberSeriesApi, shopApi, type NumberSeries, type ShopConnection } from '../../services/shopApi';
import { SHOP_SYSTEMS, SHOP_TRADEMARK_NOTE, SHOP_TRIGGERS, shopSystem, type ShopSystem } from '../../../backend/shared/shop/index.js';
import { ActionMenu, ActionMenuItem } from '../ActionMenu';
import { cardClass, errorText, useCourseFormat } from '../courses/courseFormat';
import { Notice } from '../Notice';
import { StatusBadge, type StatusBadgeTone } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { ConnectionDialog, SetupDialog } from './ConnectionDialogs';

const STATUS: Record<ShopConnection['status'], { label: string; tone: StatusBadgeTone }> = {
  setup: { label: 'Einrichtung offen', tone: 'amber' }, active: { label: 'Verbunden', tone: 'emerald' }, paused: { label: 'Angehalten', tone: 'gray' }, locked: { label: 'Neuer Schlüssel nötig', tone: 'amber' },
};
type Dialog = { system: ShopSystem } | { edit: ShopConnection } | { setup: ShopConnection; key: string | null } | null;

export function ConnectionsTab({ writable }: { writable: boolean }) {
  const { confirm, notify } = useFeedback();
  const { date, locale } = useCourseFormat();
  const [connections, setConnections] = useState<ShopConnection[] | null>(null);
  const [series, setSeries] = useState<NumberSeries[]>([]);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);

  const load = useCallback(async () => {
    try {
      const [next, numbers] = await Promise.all([shopApi.connections(), numberSeriesApi.list()]);
      setConnections(next); setSeries(numbers); setError('');
    } catch (loadError) { setError(errorText(loadError)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const attempt = async (work: () => Promise<void>) => { try { await work(); } catch (workError) { notify({ variant: 'error', message: errorText(workError) }); } finally { await load(); } };

  const renew = (connection: ShopConnection) => attempt(async () => {
    if (connection.kind !== 'shopify') {
      if (connection.status !== 'setup' && !await confirm({ title: 'Neuen Schlüssel erstellen?', message: 'Der bisherige Schlüssel gilt sofort nicht mehr. Bis Sie den neuen im Shop eintragen, kommen keine Bestellungen an.', confirmText: 'Neuer Schlüssel' })) return;
      const result = await shopApi.renewKey(connection.id);
      setDialog({ setup: result.connection, key: result.key });
    } else setDialog({ setup: connection, key: null });
  });
  const pause = (connection: ShopConnection) => attempt(async () => {
    const paused = connection.status !== 'paused';
    if (paused && !await confirm({ title: `„${connection.name}“ anhalten?`, message: 'Bestellungen kommen weiter an, Rechnungen entstehen nur noch auf Klick.', confirmText: 'Anhalten' })) return;
    await shopApi.setPaused(connection.id, paused);
  });
  const remove = (connection: ShopConnection) => attempt(async () => {
    if (!await confirm({ title: `„${connection.name}“ löschen?`, message: 'Der Shop kann danach keine Bestellungen mehr senden. Entfernen Sie auch den Webhook im Shop.', confirmText: 'Löschen', isDestructive: true })) return;
    await shopApi.deleteConnection(connection.id);
  });

  if (!connections) return error ? <Notice variant="error" action={<button type="button" className="action-button" onClick={() => void load()}>Erneut laden</button>}>{error}</Notice> : <TableSkeleton rows={3} columns={3} label="Verbindungen werden geladen …" className={cardClass} />;
  return <div className="space-y-6">
    {error && <Notice variant="error">{error}</Notice>}
    {connections.length > 0 && <section className={cardClass} aria-label="Ihre Shops"><ul className="divide-y divide-gray-100">{connections.map(connection => {
      const status = STATUS[connection.status];
      return <li key={connection.id} className="flex items-start gap-3 px-4 py-4 text-sm">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-medium text-gray-900">{connection.name}</span><StatusBadge label={status.label} tone={status.tone} /></p>
          <p className="text-gray-600">{shopSystem(connection.system)?.name ?? 'Shop'} · Rechnung {SHOP_TRIGGERS[connection.trigger].replace(/^./, letter => letter.toLowerCase())}{connection.sendMail ? ', per E-Mail an den Kunden' : ''}</p>
          <p className="text-xs text-gray-500">{connection.lastEventAt ? `Letzte Meldung: ${date(connection.lastEventAt.slice(0, 10))}, ${new Date(connection.lastEventAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} Uhr` : 'Noch keine Meldung vom Shop'}</p>
          {connection.lastError && <p className="text-xs text-red-600">{connection.lastError}</p>}
        </div>
        {writable && <ActionMenu ariaLabel={`Aktionen für ${connection.name}`}>
          <ActionMenuItem icon={<Settings2 className="h-4 w-4" />} onClick={() => setDialog({ edit: connection })}>Einstellungen</ActionMenuItem>
          <ActionMenuItem icon={<KeyRound className="h-4 w-4" />} onClick={() => void renew(connection)}>{connection.kind === 'shopify' ? 'Anleitung und Schlüssel' : 'Neuer Schlüssel'}</ActionMenuItem>
          {['active', 'paused'].includes(connection.status) && <ActionMenuItem icon={connection.status === 'paused' ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />} onClick={() => void pause(connection)}>{connection.status === 'paused' ? 'Fortsetzen' : 'Anhalten'}</ActionMenuItem>}
          {!connection.orderCount && <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(connection)}>Löschen</ActionMenuItem>}
        </ActionMenu>}
      </li>;
    })}</ul></section>}

    <section aria-labelledby="shop-systems" className="space-y-3">
      <div><h2 id="shop-systems" className="font-semibold text-gray-900">{connections.length ? 'Weiteren Shop verbinden' : 'Welchen Shop nutzen Sie?'}</h2>
        <p className="mt-0.5 text-sm text-gray-600">Die ersten beiden verbinden Sie selbst in wenigen Minuten. Alle anderen melden Bestellungen über die offene Schnittstelle, dafür braucht es etwas Technik.</p></div>
      <div className={cardClass}><ul className="divide-y divide-gray-100">{SHOP_SYSTEMS.map(system => <li key={system.id} className="flex items-center gap-4 px-4 py-3 text-sm">
        <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="font-medium text-gray-900">{system.name}</span><span className="text-xs text-gray-500">{system.level === 'direct' ? 'Direkt' : 'Schnittstelle'}{system.openSource ? ', Open Source' : ''}</span></p><p className="text-gray-600">{system.note}</p></div>
        {writable && <button type="button" className={system.level === 'direct' ? 'btn-primary inline-flex min-h-11 shrink-0 items-center rounded-lg px-4 font-semibold text-white hover:brightness-90' : 'action-button shrink-0'} aria-label={`${system.name} verbinden`} onClick={() => setDialog({ system })}>Verbinden</button>}
      </li>)}</ul></div>
      <p className="text-xs text-gray-500">{SHOP_TRADEMARK_NOTE}{SHOP_SYSTEMS.some(system => system.id === 'etsy') && ' Etsy ist eine Marke der Etsy, Inc.'}</p>
      {!writable && <p className="text-sm text-gray-500">Verbindungen ändern kann nur, wer den Workspace verwaltet.</p>}
    </section>

    {dialog && 'system' in dialog && <ConnectionDialog system={dialog.system} connection={null} series={series} onClose={() => setDialog(null)} onSaved={(connection, key) => { setDialog({ setup: connection, key }); void load(); }} />}
    {dialog && 'edit' in dialog && <ConnectionDialog system={shopSystem(dialog.edit.system)} connection={dialog.edit} series={series} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void load(); }} />}
    {dialog && 'setup' in dialog && <SetupDialog connection={dialog.setup} secret={dialog.key} onClose={() => { setDialog(null); void load(); }} />}
  </div>;
}
