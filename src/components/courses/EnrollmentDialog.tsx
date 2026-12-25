import { useId, useState, type FormEvent } from 'react';
import { UserPlus } from 'lucide-react';
import { coursesApi, type CourseOverview } from '../../services/coursesApi';
import { takenPlaces, type CourseEnrollment, type CourseEnrollmentInput } from '../../../backend/shared/courses/index.js';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { LocalizedDateInput } from '../LocalizedDateInput';
import { Notice } from '../Notice';
import { byName, errorText, inputClass, useCourseFormat } from './courseFormat';
import { CentsInput, Field } from './courseUi';

interface Props {
  data: CourseOverview;
  enrollment: CourseEnrollment | null;
  groupId?: string;
  participantId?: string;
  onClose: () => void;
  onSaved: () => void;
  onNewParticipant?: () => void;
}

export function EnrollmentDialog({ data, enrollment, groupId = '', participantId = '', onClose, onSaved, onNewParticipant }: Props) {
  const titleId = useId();
  const { locale, company, money } = useCourseFormat();
  const isFull = (id: string) => {
    const group = data.groups.find(item => item.id === id);
    return Boolean(group?.capacity && takenPlaces(data.enrollments, id, data.today, enrollment?.id) >= group.capacity);
  };
  const [form, setForm] = useState<CourseEnrollmentInput>(() => {
    if (enrollment) return { groupId: enrollment.groupId, participantId: enrollment.participantId, startsOn: enrollment.startsOn, endsOn: enrollment.endsOn, feeCents: enrollment.feeCents, status: enrollment.status };
    const start = data.groups.find(item => item.id === groupId)?.startsOn ?? '';
    return { groupId, participantId, startsOn: start > data.today ? start : data.today, endsOn: null, feeCents: null, status: isFull(groupId) ? 'waitlist' : 'active' };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<CourseEnrollmentInput>) => setForm(current => ({ ...current, ...patch }));
  const group = data.groups.find(item => item.id === form.groupId);
  const groups = data.groups.filter(item => item.status === 'active' || item.id === form.groupId).sort(byName);
  const participants = data.participants.filter(item => !item.anonymized || item.id === form.participantId).sort(byName);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try { await coursesApi.saveEnrollment(form, enrollment?.id); onSaved(); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };

  return <DialogShell unsavedChangesGuard titleId={titleId} icon={UserPlus} title={enrollment ? 'Anmeldung bearbeiten' : 'Teilnehmer anmelden'} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : 'Speichern'} />}>
    <div className="space-y-4">
      {error && <Notice variant="error">{error}</Notice>}
      <Field label="Teilnehmer" required>
        <select required disabled={Boolean(enrollment || participantId)} value={form.participantId} onChange={event => set({ participantId: event.target.value })} className={inputClass}>
          <option value="">Bitte wählen</option>
          {participants.map(item => <option key={item.id} value={item.id}>{item.name}{item.customerName && item.customerName !== item.name ? ` (${item.customerName})` : ''}</option>)}
        </select>
      </Field>
      {!enrollment && !participantId && onNewParticipant && <button type="button" onClick={onNewParticipant} className="action-button -mt-2 text-primary-custom"><UserPlus className="h-4 w-4" />Neuer Teilnehmer</button>}
      <Field label="Gruppe" required>
        <select required disabled={Boolean(enrollment || groupId)} value={form.groupId} onChange={event => set({ groupId: event.target.value, status: isFull(event.target.value) ? 'waitlist' : 'active' })} className={inputClass}>
          <option value="">Bitte wählen</option>
          {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      <Field label="Platz" hint={isFull(form.groupId) ? 'Die Gruppe ist voll.' : undefined}>
        <select value={form.status} onChange={event => set({ status: event.target.value as CourseEnrollmentInput['status'] })} className={inputClass}>
          <option value="active">Fester Platz</option><option value="waitlist">Warteliste</option>
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Von" required><LocalizedDateInput required value={form.startsOn} onChange={value => set({ startsOn: value })} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
        <Field label="Bis"><LocalizedDateInput value={form.endsOn ?? ''} onChange={value => set({ endsOn: value || null })} locale={locale} dateFormat={company?.dateFormat} className={inputClass} placeholder="Offen" /></Field>
      </div>
      <Field label="Abweichender Beitrag" hint={group ? `Leer lassen für den Beitrag der Gruppe (${money(group.feeCents)}).` : undefined}><CentsInput value={form.feeCents} onChange={value => set({ feeCents: value })} /></Field>
    </div>
  </DialogShell>;
}
