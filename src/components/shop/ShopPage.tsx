import { ArrowRight, Inbox, Plug } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExtensions } from '../../hooks/useExtensions';
import type { ExtensionPageProps } from '../../extensions/registry';
import { Notice } from '../Notice';
import { PageHeader } from '../PageHeader';
import { ThemeTabBar } from '../ThemeTabBar';
import { ConnectionsTab } from './ConnectionsTab';
import { OrdersTab } from './OrdersTab';

const TABS = [{ id: 'orders', label: 'Bestellungen', icon: Inbox }, { id: 'connections', label: 'Verbindungen', icon: Plug }] as const;

export function ShopPage({ onNavigate, initialAction }: ExtensionPageProps) {
  const { workspace, can } = useAuth();
  const { isActive, isEnabled, loading } = useExtensions();
  const active = isActive('shop');
  const booked = isEnabled('shop');
  const tab = initialAction === 'connections' ? 'connections' : 'orders';

  if (!loading && !active) return <div className="page-root space-y-5"><PageHeader title="Shop" /><Notice variant="info" title="Erweiterung nicht aktiv" action={<button type="button" className="action-button" onClick={() => onNavigate('settings', 'extensions')}>Erweiterungen öffnen<ArrowRight className="h-4 w-4" /></button>}>Aktivieren Sie die „Shop-Anbindung“, damit aus Bestellungen Rechnungen werden.</Notice></div>;

  return <div className="page-root space-y-5">
    <PageHeader title="Shop" />
    <ThemeTabBar tabs={TABS} activeTab={tab} onChange={next => onNavigate('shop', next)} ariaLabel="Bereiche" />
    {!loading && !booked && <Notice variant="info" title="Nur Ansicht">Die Erweiterung ist nicht mehr gebucht. SoloOffice nimmt keine neuen Bestellungen an. Erstattungen zu vorhandenen Rechnungen kommen weiter an.</Notice>}
    {active && workspace && (tab === 'orders'
      ? <OrdersTab key={workspace.id} writable={can('data.write') && booked} onNavigate={onNavigate} />
      : <ConnectionsTab key={workspace.id} writable={can('workspace.settings') && booked} />)}
  </div>;
}
