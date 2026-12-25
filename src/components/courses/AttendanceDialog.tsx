import { useId, useState, type FormEvent } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { coursesApi, type CourseOverview, type CourseSessionView } from '../../services/coursesApi';
import { ATTENDANCE_STATES, enrolledOn, type AttendanceState } from '../../../backend/shared/courses/index.js';
import { useCompany } from '../../context/CompanyContext';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { LocalizedTimeInput } from '../LocalizedTimeInput';
import { Notice } from '../Notice';
import { ToggleSwitch } from '../ToggleSwitch';
import { byName, errorText, inputClass, useCourseFormat } from './courseFormat';
import { Field } from './courseUi';

const STATES = Object.entries(ATTENDANCE_STATES) as Array<[AttendanceState, string]>;
const activeTone: Record<AttendanceState, string> = {
  present: 'border-emerald-300 bg-emerald-50 text-emerald-700', absent: 'border-rose-300 bg-rose-50 text-rose-700', excused: 'border-amber-300 bg-amber-50 text-amber-800',
};

/** Ein Termin mit Anwesenheit. Große Schaltflächen, weil die Liste im Unterricht am Telefon geführt wird. */
export function AttendanceDialog({ session, data, writable, onClose, onSaved }: { session: CourseSessionView; data: CourseOverview; writable: boolean; onClose: () => void; onSaved: () => void }) {
  const titleId = useId();
  const { company } = useCompany();
  const { shortDay } = useCourseFormat();
  const [cancelled, setCancelled] = useState(session.status === 'cancelled');
  const [note, setNote] = useState(session.note);
  const [startTime, setStartTime] = useState(session.startTime);
  const [endTime, setEndTime] = useState(session.endTime);
  const [states, setStates] = useState<Record<string, AttendanceState>>(() => Object.fromEntries(session.attendance.map(item => [item.participantId, item.state])));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const present = new Set(data.enrollments.filter(item => item.groupId === session.groupId && enrolledOn(item, session.date)).map(item => item.participantId));
  const members = data.participants.filter(item => present.has(item.id)).sort(byName);
  const mark = (id: string, state: AttendanceState) => {
    setTouched(true);
    setStates(current => {
      const next = { ...current };
      if (next[id] === state) delete next[id]; else next[id] = state;
      return next;
    });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      await coursesApi.saveSession(session.groupId, session.date, {
        status: cancelled ? 'cancelled' : 'planned', note, startTime, endTime,
        attendance: members.filter(item => states[item.id]).map(item => ({ participantId: item.id, state: states[item.id] })),
      });
      onSaved();
    } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };

  return <DialogShell unsavedChangesGuard isDirty={touched} titleId={titleId} icon={ClipboardCheck} title={`${session.groupName}, ${shortDay(session.date)}`} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} hidePrimary={!writable} cancelLabel={writable ? 'Abbrechen' : 'Schließen'} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : 'Speichern'} />}>
    <fieldset disabled={!writable} className="space-y-5">
      {error && <Notice variant="error">{error}</Notice>}
      <ToggleSwitch checked={cancelled} onChange={() => { setTouched(true); setCancelled(value => !value); }} label="Termin fällt aus" />
      {!cancelled && <section aria-label="Anwesenheit">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-gray-900">Anwesenheit</h3>
          {writable && members.length > 0 && <button type="button" className="action-button" onClick={() => { setTouched(true); setStates(current => ({ ...Object.fromEntries(members.map(item => [item.id, 'present' as const])), ...current })); }}>Alle übrigen da</button>}
        </div>
        {members.length === 0 ? <p className="text-sm text-gray-500">An diesem Tag ist niemand angemeldet.</p> : <ul className="divide-y divide-gray-100">
          {members.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
            <span className="min-w-0 flex-1 basis-32 break-words text-sm font-medium text-gray-900">{item.name}</span>
            <span className="flex gap-1.5" role="group" aria-label={`Anwesenheit von ${item.name}`}>
              {STATES.map(([state, label]) => <button key={state} type="button" aria-pressed={states[item.id] === state} onClick={() => mark(item.id, state)}
                className={`min-h-11 rounded-lg border px-3 text-sm font-medium transition ${states[item.id] === state ? activeTone[state] : 'border-gray-300 bg-white text-gray-600'}`}>{label}</button>)}
            </span>
          </li>)}
        </ul>}
      </section>}
      {!cancelled && <div className="grid grid-cols-2 gap-4">
        <Field label="Beginn"><LocalizedTimeInput value={startTime ?? ''} onChange={value => setStartTime(value || null)} timeFormat={company?.timeFormat} className="mt-1.5" /></Field>
        <Field label="Ende"><LocalizedTimeInput value={endTime ?? ''} onChange={value => setEndTime(value || null)} timeFormat={company?.timeFormat} className="mt-1.5" /></Field>
      </div>}
      <Field label={cancelled ? 'Grund' : 'Vermerk'}><textarea rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} className={inputClass} placeholder={cancelled ? 'z. B. Ferien' : 'z. B. behandelte Themen'} /></Field>
    </fieldset>
  </DialogShell>;
}
