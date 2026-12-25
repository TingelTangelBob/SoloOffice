import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Archive, ArrowLeft, CalendarOff, CalendarPlus, ChevronLeft, ChevronRight, Edit, FileDown, RotateCcw, Trash2, UserMinus, UserPlus } from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import { coursesApi, type CourseSessionView } from '../../services/coursesApi';
import { addDays, monthRange, periodLabel, takenPlaces, type CourseEnrollment, type CourseGroup } from '../../../backend/shared/courses/index.js';
import { ActionMenu, ActionMenuItem } from '../ActionMenu';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { LocalizedDateInput } from '../LocalizedDateInput';
import { Notice } from '../Notice';
import { StatusBadge } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { AttendanceDialog } from './AttendanceDialog';
import { EnrollmentDialog } from './EnrollmentDialog';
import { GroupDialog } from './GroupDialog';
import { ParticipantDialog } from './ParticipantDialog';
import { cardClass, errorText, groupSchedule, inputClass, running, timeRange, useCourseFormat, type CourseTabProps } from './courseFormat';
import { Field } from './courseUi';

const shiftMonth = (period: string, step: number) => (step < 0 ? addDays(`${period}-01`, -1) : addDays(monthRange(period)!.to, 1)).slice(0, 7);

function DateDialog({ kind, today, onClose, onDone, group }: { kind: 'extra' | 'cancel'; today: string; group: CourseGroup; onClose: () => void; onDone: (message: string | null, date?: string) => void }) {
  const titleId = useId();
  const { locale, company } = useCourseFormat();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const extra = kind === 'extra';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (extra) { onDone(null, from); return; }
    setSaving(true); setError('');
    try {
      const { cancelled, kept } = await coursesApi.cancelSessions(group.id, { from, to, note });
      onDone(`${cancelled === 1 ? 'Ein Termin fällt' : `${cancelled} Termine fallen`} aus.${kept ? ` ${kept} mit erfasster Anwesenheit ${kept === 1 ? 'bleibt' : 'bleiben'} bestehen.` : ''}`);
    } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  return <DialogShell titleId={titleId} icon={extra ? CalendarPlus : CalendarOff} title={extra ? 'Zusätzlicher Termin' : 'Termine ausfallen lassen'} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} primaryDisabled={saving} primaryLabel={extra ? 'Weiter' : 'Ausfallen lassen'} primaryIcon={extra ? ChevronRight : CalendarOff} />}>
    <div className="space-y-4">
      {error && <Notice variant="error">{error}</Notice>}
      <div className="grid grid-cols-2 gap-4">
        <Field label={extra ? 'Datum' : 'Von'} required><LocalizedDateInput required value={from} onChange={value => { setFrom(value); if (value > to) setTo(value); }} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
        {!extra && <Field label="Bis" required><LocalizedDateInput required value={to} onChange={setTo} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>}
      </div>
      {!extra && <Field label="Grund"><input maxLength={1000} value={note} onChange={event => setNote(event.target.value)} className={inputClass} placeholder="z. B. Osterferien" /></Field>}
    </div>
  </DialogShell>;
}

export function GroupDetail({ group, data, reload, writable, onBack }: CourseTabProps & { group: CourseGroup; onBack: () => void }) {
  const { confirm, notify } = useFeedback();
  const { date, money, shortDay } = useCourseFormat();
  const [period, setPeriod] = useState(data.today.slice(0, 7));
  const [sessions, setSessions] = useState<CourseSessionView[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<CourseSessionView | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'extra' | 'cancel' | 'participant' | { enrollment: CourseEnrollment | null; participantId?: string } | null>(null);
  const [ended, setEnded] = useState(false);

  const loadSessions = useCallback(async () => {
    const range = monthRange(period)!;
    try { setSessions(await coursesApi.sessions(range.from, range.to, group.id)); setError(''); } catch (loadError) { setSessions([]); setError(errorText(loadError)); }
  }, [period, group.id]);
  // Auch nach Änderungen an Gruppe und Anmeldungen neu laden.
  useEffect(() => { void loadSessions(); }, [loadSessions, data]);

  const names = new Map(data.participants.map(item => [item.id, item]));
  const nameOf = (enrollment: CourseEnrollment) => names.get(enrollment.participantId)?.name ?? '–';
  const enrollments = data.enrollments.filter(item => item.groupId === group.id);
  const current = enrollments.filter(item => item.status === 'active' && running(item, data.today)).sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'de'));
  const waiting = enrollments.filter(item => item.status === 'waitlist');
  const past = enrollments.filter(item => item.status === 'active' && !running(item, data.today));
  const taken = takenPlaces(data.enrollments, group.id, data.today);

  const run = async (work: () => Promise<unknown>, message?: string) => {
    try { await work(); await reload(); if (message) notify({ variant: 'success', message }); } catch (workError) { notify({ variant: 'error', message: errorText(workError) }); }
  };
  const update = (enrollment: CourseEnrollment, patch: Partial<CourseEnrollment>, message: string) => run(() => coursesApi.saveEnrollment({
    groupId: enrollment.groupId, participantId: enrollment.participantId, startsOn: enrollment.startsOn, endsOn: enrollment.endsOn, feeCents: enrollment.feeCents, status: enrollment.status, ...patch,
  }, enrollment.id), message);
  const end = async (enrollment: CourseEnrollment) => {
    const day = enrollment.startsOn > data.today ? enrollment.startsOn : data.today;
    if (await confirm({ title: `${nameOf(enrollment)} abmelden?`, message: `Die Anmeldung endet am ${date(day)}. Anwesenheit und Rechnungen bleiben erhalten. Für ein anderes Datum bearbeiten Sie die Anmeldung.`, confirmText: 'Abmelden' })) await update(enrollment, { endsOn: day }, `${nameOf(enrollment)} ist abgemeldet.`);
  };
  const removeEnrollment = async (enrollment: CourseEnrollment) => {
    if (await confirm({ title: 'Anmeldung löschen?', message: `Die Anmeldung von ${nameOf(enrollment)} wird gelöscht. Das geht nur, solange kein Beitrag abgerechnet ist.`, confirmText: 'Löschen', isDestructive: true })) await run(() => coursesApi.deleteEnrollment(enrollment.id));
  };
  const removeGroup = async () => {
    if (!await confirm({ title: 'Gruppe löschen?', message: `„${group.name}“ wird mit allen Terminen gelöscht. Das lässt sich nicht rückgängig machen.`, confirmText: 'Löschen', isDestructive: true })) return;
    try { await coursesApi.deleteGroup(group.id); onBack(); await reload(); } catch (deleteError) { notify({ variant: 'error', message: errorText(deleteError) }); }
  };
  const archive = async () => {
    const next = group.status === 'archived' ? 'active' : 'archived';
    if (next === 'archived' && !await confirm({ title: 'Gruppe archivieren?', message: `Termine und Listen bleiben erhalten.${current.length ? ` ${current.length === 1 ? 'Eine Anmeldung läuft' : `${current.length} Anmeldungen laufen`} noch und ${current.length === 1 ? 'wird' : 'werden'} weiter abgerechnet, bis Sie sie beenden.` : ''}`, confirmText: 'Archivieren' })) return;
    await run(() => coursesApi.saveGroup({ ...group, status: next }, group.id), next === 'archived' ? 'Die Gruppe ist archiviert.' : 'Die Gruppe ist wieder aktiv.');
  };
  const print = async () => {
    const { downloadAttendancePdf } = await import('./coursePdf');
    await downloadAttendancePdf({
      group, schedule: groupSchedule(group), monthLabel: periodLabel(period), sessions: sessions ?? [], dayLabel: shortDay,
      participants: current.map(item => names.get(item.participantId)!).filter(Boolean),
    });
  };
  const removeSession = async (session: CourseSessionView) => {
    if (await confirm({ title: 'Termin löschen?', message: `Der zusätzliche Termin am ${date(session.date)} wird mit seiner Anwesenheit gelöscht.`, confirmText: 'Löschen', isDestructive: true })) await run(() => coursesApi.deleteExtraSession(group.id, session.date));
  };

  const row = (enrollment: CourseEnrollment) => <li key={enrollment.id} className="flex items-center gap-3 px-4 py-2.5">
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium text-gray-900">{nameOf(enrollment)}</p>
      <p className="truncate text-xs text-gray-500">{[
        enrollment.startsOn > data.today ? `ab ${date(enrollment.startsOn)}` : `seit ${date(enrollment.startsOn)}`,
        enrollment.endsOn && `bis ${date(enrollment.endsOn)}`, enrollment.feeCents !== null && money(enrollment.feeCents),
        names.get(enrollment.participantId)?.customerName !== nameOf(enrollment) && names.get(enrollment.participantId)?.customerName,
      ].filter(Boolean).join(' · ')}</p>
    </div>
    {writable && enrollment.status === 'waitlist' && <button type="button" className="action-button text-primary-custom" onClick={() => void update(enrollment, { status: 'active', startsOn: enrollment.startsOn > data.today ? enrollment.startsOn : data.today }, `${nameOf(enrollment)} hat jetzt einen festen Platz.`)}>Nachrücken</button>}
    {writable && <ActionMenu ariaLabel={`Aktionen für ${nameOf(enrollment)}`}>
      <ActionMenuItem icon={<Edit className="h-4 w-4" />} onClick={() => setDialog({ enrollment })}>Bearbeiten</ActionMenuItem>
      {enrollment.status === 'active' && running(enrollment, data.today) && <ActionMenuItem icon={<UserMinus className="h-4 w-4" />} onClick={() => void end(enrollment)}>Abmelden</ActionMenuItem>}
      <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void removeEnrollment(enrollment)}>Anmeldung löschen</ActionMenuItem>
    </ActionMenu>}
  </li>;

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={onBack} className="action-button"><ArrowLeft className="h-4 w-4" />Alle Gruppen</button>
      <span className="flex-1" />
      <button type="button" onClick={() => void print()} disabled={!sessions} className="action-button"><FileDown className="h-4 w-4" />Liste drucken</button>
      {writable && <><button type="button" onClick={() => setDialog('edit')} className="action-button"><Edit className="h-4 w-4" />Bearbeiten</button>
        <ActionMenu ariaLabel="Weitere Aktionen für die Gruppe">
          <ActionMenuItem icon={group.status === 'archived' ? <RotateCcw className="h-4 w-4" /> : <Archive className="h-4 w-4" />} onClick={() => void archive()}>{group.status === 'archived' ? 'Wieder aktivieren' : 'Archivieren'}</ActionMenuItem>
          <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" disabled={enrollments.length > 0} onClick={() => void removeGroup()}>Löschen</ActionMenuItem>
        </ActionMenu></>}
    </div>
    <div>
      <h2 className="break-words text-lg font-semibold text-gray-900">{group.name}{group.status === 'archived' && <span className="ml-2 align-middle"><StatusBadge tone="gray" label="Archiviert" /></span>}</h2>
      <p className="mt-0.5 text-sm text-gray-600">{[groupSchedule(group), group.location, group.feeCents ? `${money(group.feeCents)} ${group.billingMode === 'monthly' ? 'im Monat' : 'einmalig'}` : ''].filter(Boolean).join(' · ')}</p>
      {group.notes && <p className="mt-2 whitespace-pre-wrap text-sm text-gray-600">{group.notes}</p>}
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <section className={cardClass} aria-labelledby="group-members">
        <header className="flex min-h-14 items-center justify-between gap-3 border-b border-gray-200 px-4 py-2">
          <h3 id="group-members" className="font-semibold text-gray-900">Teilnehmer <span className="font-normal text-gray-500">{group.capacity ? `${taken} von ${group.capacity}` : taken}</span></h3>
          {writable && group.status === 'active' && <button type="button" onClick={() => setDialog({ enrollment: null })} className="action-button text-primary-custom"><UserPlus className="h-4 w-4" />Anmelden</button>}
        </header>
        {current.length ? <ul className="divide-y divide-gray-100">{current.map(row)}</ul> : <p className="p-6 text-center text-sm text-gray-500">Noch niemand angemeldet.</p>}
        {waiting.length > 0 && <><h4 className="border-t border-gray-200 bg-gray-50 px-4 py-2 text-xs font-semibold text-gray-600">Warteliste, nach Eingang</h4><ul className="divide-y divide-gray-100">{waiting.map(row)}</ul></>}
        {past.length > 0 && <div className="border-t border-gray-200"><button type="button" aria-expanded={ended} onClick={() => setEnded(value => !value)} className="min-h-11 w-full px-4 text-left text-xs font-semibold text-gray-600">{ended ? 'Frühere ausblenden' : `${past.length} frühere zeigen`}</button>{ended && <ul className="divide-y divide-gray-100">{past.map(row)}</ul>}</div>}
      </section>
      <section className={cardClass} aria-labelledby="group-sessions">
        <header className="flex min-h-14 items-center justify-between gap-2 border-b border-gray-200 px-4 py-2">
          <h3 id="group-sessions" className="sr-only">Termine</h3>
          <div className="flex items-center gap-1">
            <button type="button" className="action-icon-button" aria-label="Voriger Monat" onClick={() => setPeriod(value => shiftMonth(value, -1))}><ChevronLeft className="h-4 w-4" /></button>
            <span className="min-w-28 text-center text-sm font-semibold text-gray-900" aria-live="polite">{periodLabel(period)}</span>
            <button type="button" className="action-icon-button" aria-label="Nächster Monat" onClick={() => setPeriod(value => shiftMonth(value, 1))}><ChevronRight className="h-4 w-4" /></button>
          </div>
          {writable && <ActionMenu ariaLabel="Termine ändern">
            <ActionMenuItem icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setDialog('extra')}>Zusätzlicher Termin</ActionMenuItem>
            <ActionMenuItem icon={<CalendarOff className="h-4 w-4" />} onClick={() => setDialog('cancel')}>Zeitraum ausfallen lassen</ActionMenuItem>
          </ActionMenu>}
        </header>
        {error && <div className="p-4"><Notice variant="error">{error}</Notice></div>}
        {sessions === null ? <TableSkeleton rows={4} columns={2} withHeader={false} label="Termine werden geladen …" /> : sessions.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">In diesem Monat ist kein Termin.</p>
          : <ul className="divide-y divide-gray-100">{sessions.map(session => <li key={session.date} className="flex items-center">
            <button type="button" onClick={() => setOpen(session)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left text-sm transition hover:bg-gray-50">
              <span className="w-20 shrink-0 font-medium tabular-nums text-gray-900">{shortDay(session.date)}</span>
              <span className="min-w-0 flex-1"><span className={`block tabular-nums ${session.status === 'cancelled' ? 'text-gray-500 line-through' : 'text-gray-700'}`}>{timeRange(session) || 'Ohne Uhrzeit'}</span>{session.note && <span className="block truncate text-xs text-gray-500">{session.note}</span>}</span>
              {session.status === 'cancelled' ? <StatusBadge tone="gray" label="Fällt aus" /> : session.attendance.length ? <StatusBadge tone="emerald" label={`${session.attendance.filter(item => item.state === 'present').length} da`} /> : session.date <= data.today ? <StatusBadge tone="amber" label="Offen" /> : session.extra ? <StatusBadge tone="blue" label="Zusätzlich" /> : null}
            </button>
            {session.extra && writable && <button type="button" onClick={() => void removeSession(session)} className="action-icon-button mr-3" aria-label={`Termin am ${date(session.date)} löschen`}><Trash2 className="h-4 w-4" /></button>}
          </li>)}</ul>}
      </section>
    </div>
    {dialog === 'edit' && <GroupDialog group={group} today={data.today} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void reload(); }} />}
    {(dialog === 'extra' || dialog === 'cancel') && <DateDialog kind={dialog} group={group} today={data.today} onClose={() => setDialog(null)} onDone={(message, day) => {
      setDialog(null);
      if (day) setOpen(sessions?.find(item => item.date === day) ?? { id: null, groupId: group.id, groupName: group.name, location: group.location, date: day, startTime: group.startTime, endTime: group.endTime, status: 'planned', extra: true, note: '', attendance: [] });
      if (message) { notify({ variant: 'success', message }); void loadSessions(); }
    }} />}
    {dialog === 'participant' && <ParticipantDialog participant={null} onClose={() => setDialog(null)} onSaved={participant => { void reload().then(() => setDialog({ enrollment: null, participantId: participant.id })); }} />}
    {dialog && typeof dialog === 'object' && <EnrollmentDialog data={data} enrollment={dialog.enrollment} groupId={group.id} participantId={dialog.participantId} onNewParticipant={() => setDialog('participant')} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void reload(); }} />}
    {open && <AttendanceDialog session={open} data={data} writable={writable} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); setPeriod(open.date.slice(0, 7)); void loadSessions(); }} />}
  </div>;
}
