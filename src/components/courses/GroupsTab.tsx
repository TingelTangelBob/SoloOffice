import { useCallback, useEffect, useState } from 'react';
import { Archive, CalendarClock, ChevronRight, MapPin, RotateCcw, Users } from 'lucide-react';
import { coursesApi, type CourseSessionView } from '../../services/coursesApi';
import { addDays, takenPlaces, type CourseGroup } from '../../../backend/shared/courses/index.js';
import { usePageSearch } from '../../context/PageSearchContext';
import { EmptyState } from '../EmptyState';
import { StatusBadge } from '../StatusBadge';
import { AttendanceDialog } from './AttendanceDialog';
import { cardClass, groupSchedule, timeRange, useCourseFormat, type CourseTabProps } from './courseFormat';

export function GroupsTab({ data, reload, writable, onNew, onOpen }: CourseTabProps & { onNew: () => void; onOpen: (group: CourseGroup) => void }) {
  const { money, shortDay, locale } = useCourseFormat();
  const { query } = usePageSearch({ placeholder: 'Gruppen durchsuchen …' });
  const [archived, setArchived] = useState(false);
  const [sessions, setSessions] = useState<CourseSessionView[]>([]);
  const [open, setOpen] = useState<CourseSessionView | null>(null);
  const loadSessions = useCallback(() => {
    coursesApi.sessions(data.today, addDays(data.today, 6)).then(setSessions).catch(() => setSessions([]));
  }, [data.today]);
  useEffect(loadSessions, [loadSessions, data.groups]);

  if (!data.groups.length) return <EmptyState variant="calendar" title="Noch keine Gruppen" description="Legen Sie Ihre erste Gruppe an. Termine entstehen aus Wochentag und Uhrzeit von selbst." action={writable ? { label: 'Gruppe anlegen', onClick: onNew } : undefined} />;

  const needle = query.trim().toLocaleLowerCase(locale);
  const groups = data.groups.filter(group => (group.status === 'archived') === archived && [group.name, group.location].some(value => value.toLocaleLowerCase(locale).includes(needle)));
  const hasArchived = data.groups.some(group => group.status === 'archived');
  return <div className="space-y-6">
    {!archived && !needle && sessions.length > 0 && <section aria-labelledby="courses-next">
      <h2 id="courses-next" className="mb-2 text-sm font-semibold text-gray-900">Nächste sieben Tage</h2>
      <ul className={`${cardClass} divide-y divide-gray-100`}>
        {sessions.map(session => <li key={`${session.groupId}-${session.date}`}>
          <button type="button" onClick={() => setOpen(session)} className="flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition hover:bg-gray-50">
            <span className={`w-20 shrink-0 tabular-nums ${session.date === data.today ? 'font-semibold text-primary-custom' : 'text-gray-600'}`}>{session.date === data.today ? 'Heute' : shortDay(session.date)}</span>
            <span className={`min-w-0 flex-1 truncate font-medium ${session.status === 'cancelled' ? 'text-gray-500 line-through' : 'text-gray-900'}`}>{session.groupName}</span>
            <span className="hidden shrink-0 tabular-nums text-gray-600 sm:inline">{timeRange(session)}</span>
            {session.status === 'cancelled' ? <StatusBadge tone="gray" label="Fällt aus" /> : session.attendance.length > 0 && <StatusBadge tone="emerald" label={`${session.attendance.filter(item => item.state === 'present').length} da`} />}
            <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>}

    <section aria-labelledby="courses-groups">
      <div className="mb-2 flex min-h-9 items-center justify-between gap-3">
        <h2 id="courses-groups" className="text-sm font-semibold text-gray-900">{archived ? 'Archivierte Gruppen' : 'Gruppen'}</h2>
        {(hasArchived || archived) && <button type="button" onClick={() => setArchived(value => !value)} className="action-button">{archived ? <RotateCcw className="h-4 w-4" /> : <Archive className="h-4 w-4" />}{archived ? 'Aktive zeigen' : 'Archiv zeigen'}</button>}
      </div>
      {groups.length === 0 ? <p className={`${cardClass} p-6 text-center text-sm text-gray-500`}>{needle ? 'Keine Gruppe passt zur Suche.' : 'Hier ist keine Gruppe.'}</p>
        : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{groups.map(group => {
          const taken = takenPlaces(data.enrollments, group.id, data.today);
          const waiting = data.enrollments.filter(item => item.groupId === group.id && item.status === 'waitlist').length;
          return <button key={group.id} type="button" onClick={() => onOpen(group)} className={`${cardClass} flex flex-col p-4 text-left transition hover:border-gray-300 hover:shadow`}>
            <span className="flex w-full items-start justify-between gap-3">
              <span className="min-w-0 break-words font-semibold text-gray-900">{group.name}</span>
              {group.capacity && taken >= group.capacity ? <StatusBadge tone="amber" label="Voll" /> : null}
            </span>
            <span className="mt-3 flex items-center gap-2 text-sm text-gray-600"><CalendarClock className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />{groupSchedule(group)}</span>
            {group.location && <span className="mt-1.5 flex min-w-0 items-center gap-2 text-sm text-gray-600"><MapPin className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" /><span className="truncate">{group.location}</span></span>}
            <span className="mt-1.5 flex items-center gap-2 text-sm text-gray-600"><Users className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />{taken}{group.capacity ? ` von ${group.capacity} Plätzen` : ' Teilnehmer'}{waiting > 0 && ` · ${waiting} auf der Warteliste`}</span>
            <span className="mt-3 border-t border-gray-100 pt-3 text-sm font-medium text-gray-900">{group.feeCents ? `${money(group.feeCents)} ${group.billingMode === 'monthly' ? 'im Monat' : 'einmalig'}` : 'Kein Beitrag'}</span>
          </button>;
        })}</div>}
    </section>
    {open && <AttendanceDialog session={open} data={data} writable={writable} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void reload(); }} />}
  </div>;
}
