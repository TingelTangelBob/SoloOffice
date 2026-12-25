import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, Landmark, Plus, Receipt, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExtensions } from '../../hooks/useExtensions';
import type { ExtensionPageProps } from '../../extensions/registry';
import { coursesApi, type CourseOverview } from '../../services/coursesApi';
import type { CourseParticipant } from '../../../backend/shared/courses/index.js';
import { Notice } from '../Notice';
import { PageHeader } from '../PageHeader';
import { TableSkeleton } from '../TableSkeleton';
import { ThemeTabBar } from '../ThemeTabBar';
import { ContributionsTab } from './ContributionsTab';
import { DirectDebitsTab } from './DirectDebitsTab';
import { GroupDetail } from './GroupDetail';
import { GroupDialog } from './GroupDialog';
import { GroupsTab } from './GroupsTab';
import { ParticipantDialog } from './ParticipantDialog';
import { ParticipantsTab } from './ParticipantsTab';
import { cardClass, errorText } from './courseFormat';

const TABS = [
  { id: 'groups', label: 'Gruppen', icon: CalendarDays }, { id: 'participants', label: 'Teilnehmer', icon: Users },
  { id: 'contributions', label: 'Beiträge', icon: Receipt }, { id: 'direct-debits', label: 'Lastschriften', icon: Landmark },
] as const;
type TabId = typeof TABS[number]['id'];
const tabOf = (value?: string): TabId => TABS.find(tab => tab.id === value)?.id ?? 'groups';

export function CoursesPage({ onNavigate, initialAction }: ExtensionPageProps) {
  const { workspace, can } = useAuth();
  const { isActive, isEnabled, loading: extensionsLoading } = useExtensions();
  const workspaceId = workspace?.id ?? null;
  const active = isActive('courses');
  const writable = can('data.write') && isEnabled('courses');
  const [data, setData] = useState<CourseOverview | null>(null);
  const [error, setError] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'group' | { participant: CourseParticipant | null } | null>(null);
  const version = useRef(0);
  const tab = tabOf(initialAction);

  const load = useCallback(async () => {
    const current = ++version.current;
    if (!workspaceId || !active) return;
    try {
      const next = await coursesApi.overview();
      if (version.current === current) { setData(next); setError(''); }
    } catch (loadError) { if (version.current === current) setError(errorText(loadError)); }
  }, [workspaceId, active]);
  useEffect(() => { setData(null); setGroupId(null); void load(); return () => { version.current += 1; }; }, [load]);

  const openTab = (next: TabId) => { setGroupId(null); onNavigate('courses', next); };
  const add = tab === 'groups' ? { label: 'Neue Gruppe', open: () => setDialog('group') } : tab === 'participants' ? { label: 'Neuer Teilnehmer', open: () => setDialog({ participant: null }) } : null;
  const header = <PageHeader title="Kurse">
    {data && writable && add && !groupId && <button type="button" onClick={add.open} aria-label={add.label} title={add.label} className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-white transition-colors duration-300 hover:brightness-90 sm:min-w-0 sm:px-4"><Plus className="h-4 w-4" /><span className="hidden sm:inline">Neu</span></button>}
  </PageHeader>;

  if (!extensionsLoading && !active) return <div className="page-root space-y-5">{header}<Notice variant="info" title="Erweiterung nicht aktiv" action={<button type="button" className="action-button" onClick={() => onNavigate('settings', 'extensions')}>Erweiterungen öffnen<ArrowRight className="h-4 w-4" /></button>}>Aktivieren Sie „Kurse & Unterricht“, um Gruppen, Beiträge und Lastschriften zu nutzen.</Notice></div>;

  const group = data?.groups.find(item => item.id === groupId);
  const props = data && { data, reload: load, writable, onNavigate };
  return <div className="page-root space-y-5">
    {header}
    <ThemeTabBar tabs={TABS} activeTab={tab} onChange={openTab} ariaLabel="Bereiche" />
    {!extensionsLoading && !isEnabled('courses') && <Notice variant="info" title="Nur Ansicht">Die Erweiterung ist nicht mehr gebucht. Ihre Daten bleiben sichtbar, eingereichte Lastschriften können Sie noch abschließen.</Notice>}
    {error && <Notice variant="error" action={<button type="button" className="action-button" onClick={() => void load()}>Erneut laden</button>}>{error}</Notice>}
    {!props ? !error && <TableSkeleton rows={6} columns={3} label="Kurse werden geladen …" className={cardClass} />
      : tab === 'groups' ? (group ? <GroupDetail key={group.id} {...props} group={group} onBack={() => setGroupId(null)} /> : <GroupsTab {...props} onNew={() => setDialog('group')} onOpen={item => setGroupId(item.id)} />)
      : tab === 'participants' ? <ParticipantsTab {...props} onNew={() => setDialog({ participant: null })} onEdit={participant => setDialog({ participant })} />
      : tab === 'contributions' ? <ContributionsTab {...props} />
      : <DirectDebitsTab {...props} canSettle={can('data.write')} />}
    {data && dialog === 'group' && <GroupDialog group={null} today={data.today} onClose={() => setDialog(null)} onSaved={saved => { setDialog(null); void load().then(() => setGroupId(saved.id)); }} />}
    {dialog && typeof dialog === 'object' && <ParticipantDialog participant={dialog.participant} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void load(); }} />}
  </div>;
}
