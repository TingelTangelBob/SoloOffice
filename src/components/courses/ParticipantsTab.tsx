import { useState } from 'react';
import { Edit, Trash2, UserPlus } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { usePageSearch } from '../../context/PageSearchContext';
import { coursesApi } from '../../services/coursesApi';
import type { CourseParticipant } from '../../../backend/shared/courses/index.js';
import { ActionMenu, ActionMenuItem } from '../ActionMenu';
import { EmptyState } from '../EmptyState';
import { EnrollmentDialog } from './EnrollmentDialog';
import { cardClass, errorText, running, useCourseFormat, type CourseTabProps } from './courseFormat';

export function ParticipantsTab({ data, reload, writable, onNew, onEdit }: CourseTabProps & { onNew: () => void; onEdit: (participant: CourseParticipant) => void }) {
  const { confirm, notify } = useFeedback();
  const { locale } = useCourseFormat();
  const { query } = usePageSearch({ placeholder: 'Teilnehmer durchsuchen …' });
  const [enroll, setEnroll] = useState<string | null>(null);
  const groupName = new Map(data.groups.map(group => [group.id, group.name]));
  const groupsOf = (id: string) => data.enrollments.filter(item => item.participantId === id && running(item, data.today))
    .map(item => `${groupName.get(item.groupId) ?? '–'}${item.status === 'waitlist' ? ' (Warteliste)' : ''}`).join(', ');
  const visible = data.participants.filter(item => !item.anonymized);
  const needle = query.trim().toLocaleLowerCase(locale);
  const rows = visible.filter(item => [item.name, item.customerName ?? '', groupsOf(item.id)].some(value => value.toLocaleLowerCase(locale).includes(needle)));

  const remove = async (participant: CourseParticipant) => {
    if (!await confirm({ title: `${participant.name} löschen?`, message: 'Teilnehmer, Anmeldungen und Anwesenheit werden gelöscht. Sind schon Beiträge abgerechnet, wird der Name hier anonymisiert; die Rechnungen bleiben wegen der Aufbewahrungspflicht unverändert.', confirmText: 'Löschen', isDestructive: true })) return;
    try {
      const { result } = await coursesApi.removeParticipant(participant.id);
      await reload();
      notify({ variant: 'success', message: result === 'deleted' ? 'Der Teilnehmer ist gelöscht.' : 'Der Teilnehmer ist anonymisiert. Die Rechnungen bleiben erhalten.' });
    } catch (error) { notify({ variant: 'error', message: errorText(error) }); }
  };
  const actions = (item: CourseParticipant) => writable && <ActionMenu ariaLabel={`Aktionen für ${item.name}`}>
    <ActionMenuItem icon={<UserPlus className="h-4 w-4" />} onClick={() => setEnroll(item.id)}>Zu Gruppe anmelden</ActionMenuItem>
    <ActionMenuItem icon={<Edit className="h-4 w-4" />} onClick={() => onEdit(item)}>Bearbeiten</ActionMenuItem>
    <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(item)}>Löschen</ActionMenuItem>
  </ActionMenu>;

  if (!visible.length) return <EmptyState variant="customers" title="Noch keine Teilnehmer" description="Ein Teilnehmer gehört immer zu dem Kunden, der die Rechnung bekommt. Bei Kindern ist das meist ein Elternteil." action={writable ? { label: 'Teilnehmer anlegen', onClick: onNew } : undefined} />;
  return <>
    <section className={cardClass}>
      {rows.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">Kein Teilnehmer passt zur Suche.</p> : <>
        <table className="hidden w-full table-fixed text-left text-sm md:table">
          <thead className="table-head bg-gray-50 text-gray-500"><tr><th className="px-4 py-3">Name</th><th className="px-4 py-3">Rechnung geht an</th><th className="px-4 py-3">Gruppen</th><th className="w-16 px-4 py-3"><span className="sr-only">Aktionen</span></th></tr></thead>
          <tbody className="divide-y divide-gray-100">{rows.map(item => <tr key={item.id}>
            <td className="px-4 py-3"><span className="block truncate font-medium text-gray-900">{item.name}</span>{item.birthYear && <span className="text-xs text-gray-500">Jahrgang {item.birthYear}</span>}</td>
            <td className="truncate px-4 py-3 text-gray-700">{item.customerName}</td>
            <td className="px-4 py-3 text-gray-700">{groupsOf(item.id) || <span className="text-gray-400">Keine</span>}</td>
            <td className="px-4 py-3 text-right">{actions(item)}</td>
          </tr>)}</tbody>
        </table>
        <ul className="divide-y divide-gray-100 md:hidden">{rows.map(item => <li key={item.id} className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-gray-900">{item.name}</p><p className="truncate text-xs text-gray-500">{item.customerName}</p><p className="text-xs text-gray-600">{groupsOf(item.id) || 'Keine Gruppe'}</p></div>{actions(item)}
        </li>)}</ul>
      </>}
    </section>
    {enroll && <EnrollmentDialog data={data} enrollment={null} participantId={enroll} onClose={() => setEnroll(null)} onSaved={() => { setEnroll(null); void reload(); }} />}
  </>;
}
