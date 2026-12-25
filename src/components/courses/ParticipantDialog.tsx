import { useId, useState, type FormEvent } from 'react';
import { UserPlus } from 'lucide-react';
import { useCustomers } from '../../context/CustomerContext';
import { coursesApi } from '../../services/coursesApi';
import type { CourseParticipant, CourseParticipantInput } from '../../../backend/shared/courses/index.js';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { Notice } from '../Notice';
import { byName, errorText, inputClass } from './courseFormat';
import { Field } from './courseUi';

export function ParticipantDialog({ participant, onClose, onSaved }: { participant: CourseParticipant | null; onClose: () => void; onSaved: (participant: CourseParticipant) => void }) {
  const titleId = useId();
  const { customers } = useCustomers();
  const [form, setForm] = useState<CourseParticipantInput>(() => participant
    ? { customerId: participant.customerId, name: participant.name, birthYear: participant.birthYear, notes: participant.notes }
    : { customerId: '', name: '', birthYear: null, notes: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<CourseParticipantInput>) => setForm(current => ({ ...current, ...patch }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try { onSaved(await coursesApi.saveParticipant(form, participant?.id)); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };
  const choices = [...customers].sort(byName);
  // Ein archivierter Kunde fehlt in der Liste, bleibt hier aber sichtbar.
  const missing = participant && !choices.some(customer => customer.id === participant.customerId);

  return <DialogShell unsavedChangesGuard titleId={titleId} icon={UserPlus} title={participant ? 'Teilnehmer bearbeiten' : 'Teilnehmer anlegen'} size="md" onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : 'Speichern'} />}>
    <div className="space-y-4">
      {error && <Notice variant="error">{error}</Notice>}
      <Field label="Rechnung geht an" required hint="Bei Kindern meist ein Elternteil. Neue Zahler legen Sie unter „Kunden“ an.">
        <select required value={form.customerId} className={inputClass} onChange={event => {
          const customer = customers.find(item => item.id === event.target.value);
          set({ customerId: event.target.value, ...(form.name ? {} : { name: customer?.name ?? '' }) });
        }}>
          <option value="">Bitte wählen</option>
          {missing && <option value={participant.customerId}>{participant.customerName}</option>}
          {choices.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </select>
      </Field>
      <Field label="Name des Teilnehmers" required><input required maxLength={160} value={form.name} onChange={event => set({ name: event.target.value })} className={inputClass} /></Field>
      <Field label="Geburtsjahr"><input type="number" inputMode="numeric" min={1900} max={new Date().getFullYear()} value={form.birthYear ?? ''} onChange={event => set({ birthYear: event.target.value ? Number(event.target.value) : null })} className={inputClass} /></Field>
      <Field label="Notiz" hint="Bitte keine Gesundheitsdaten eintragen, etwa Allergien oder Verletzungen."><textarea rows={2} maxLength={1000} value={form.notes} onChange={event => set({ notes: event.target.value })} className={inputClass} /></Field>
    </div>
  </DialogShell>;
}
