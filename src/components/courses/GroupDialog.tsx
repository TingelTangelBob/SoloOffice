import { useEffect, useId, useState, type FormEvent } from 'react';
import { Users } from 'lucide-react';
import { DialogActions } from '../DialogActions';
import { DialogShell } from '../DialogShell';
import { LocalizedDateInput } from '../LocalizedDateInput';
import { LocalizedTimeInput } from '../LocalizedTimeInput';
import { Notice } from '../Notice';
import { coursesApi } from '../../services/coursesApi';
import { financeApi } from '../../services/financeApi';
import { VAT_MODES, isoWeekday, type CourseGroup, type CourseGroupInput, type VatMode } from '../../../backend/shared/courses/index.js';
import { WEEKDAYS, errorText, inputClass, useCourseFormat } from './courseFormat';
import { CentsInput, Field } from './courseUi';

export function GroupDialog({ group, today, onClose, onSaved }: { group: CourseGroup | null; today: string; onClose: () => void; onSaved: (group: CourseGroup) => void }) {
  const titleId = useId();
  const { locale, company } = useCourseFormat();
  const [form, setForm] = useState<CourseGroupInput>(() => group ?? {
    name: '', location: '', startsOn: today, endsOn: null, weekday: isoWeekday(today), startTime: '16:00', endTime: '17:00', intervalWeeks: 1,
    capacity: null, feeCents: 0, billingMode: 'monthly', vatMode: company?.isSmallBusiness ? 'small_business' : 'standard', status: 'active', notes: '',
  });
  const [vatTouched, setVatTouched] = useState(Boolean(group));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<CourseGroupInput>) => setForm(current => ({ ...current, ...patch }));

  // Vorschlag aus dem Steuerprofil. Die Entscheidung trifft der Nutzer.
  useEffect(() => {
    if (vatTouched) return;
    let active = true;
    financeApi.getProfile(Number(today.slice(0, 4))).then(profile => {
      const mode: VatMode | null = profile.vatStatus === 'education_exempt' ? 'exempt' : profile.vatStatus === 'small_business' ? 'small_business' : null;
      if (active && mode) setForm(current => ({ ...current, vatMode: mode }));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [today, vatTouched]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true); setError('');
    try { onSaved(await coursesApi.saveGroup(form, group?.id)); } catch (saveError) { setError(errorText(saveError)); setSaving(false); }
  };

  return <DialogShell unsavedChangesGuard titleId={titleId} icon={Users} title={group ? 'Gruppe bearbeiten' : 'Gruppe anlegen'} onClose={onClose} onSubmit={submit} fitContent simpleTitle
    footer={<DialogActions onCancel={onClose} primaryDisabled={saving} primaryLabel={saving ? 'Speichern …' : 'Speichern'} />}>
    <div className="space-y-5">
      {error && <Notice variant="error">{error}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" required><input required maxLength={120} value={form.name} onChange={event => set({ name: event.target.value })} className={inputClass} placeholder="z. B. Gitarre Anfänger" /></Field>
        <Field label="Ort"><input maxLength={200} value={form.location} onChange={event => set({ location: event.target.value })} className={inputClass} /></Field>
      </div>
      <fieldset className="border-t border-gray-200 pt-5">
        <legend className="sr-only">Termine</legend>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Wochentag" className="col-span-2">
            <select value={form.weekday ?? ''} onChange={event => set({ weekday: event.target.value ? Number(event.target.value) : null })} className={inputClass}>
              <option value="">Kein fester Wochentag</option>
              {WEEKDAYS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
            </select>
          </Field>
          <Field label="Beginn"><LocalizedTimeInput value={form.startTime ?? ''} onChange={value => set({ startTime: value || null })} timeFormat={company?.timeFormat} className="mt-1.5" /></Field>
          <Field label="Ende"><LocalizedTimeInput value={form.endTime ?? ''} onChange={value => set({ endTime: value || null })} timeFormat={company?.timeFormat} className="mt-1.5" /></Field>
          <Field label="Rhythmus" className="col-span-2">
            <select value={form.intervalWeeks} disabled={!form.weekday} onChange={event => set({ intervalWeeks: Number(event.target.value) })} className={inputClass}>
              <option value={1}>Jede Woche</option>
              {[2, 3, 4, 5, 6, 7, 8].map(weeks => <option key={weeks} value={weeks}>Alle {weeks} Wochen</option>)}
            </select>
          </Field>
          <Field label="Erster Tag" required className="col-span-2 sm:col-span-1"><LocalizedDateInput required value={form.startsOn} onChange={value => set({ startsOn: value })} locale={locale} dateFormat={company?.dateFormat} className={inputClass} /></Field>
          <Field label="Letzter Tag" className="col-span-2 sm:col-span-1"><LocalizedDateInput value={form.endsOn ?? ''} onChange={value => set({ endsOn: value || null })} locale={locale} dateFormat={company?.dateFormat} className={inputClass} placeholder="Offen" /></Field>
        </div>
      </fieldset>
      <fieldset className="border-t border-gray-200 pt-5">
        <legend className="sr-only">Beitrag</legend>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label="Beitrag je Teilnehmer" className="col-span-2 sm:col-span-1"><CentsInput value={form.feeCents} onChange={value => set({ feeCents: value ?? 0 })} /></Field>
          <Field label="Abrechnung" className="col-span-2 sm:col-span-1">
            <select value={form.billingMode} onChange={event => set({ billingMode: event.target.value as CourseGroupInput['billingMode'] })} className={inputClass}>
              <option value="monthly">Jeden Monat</option><option value="once">Einmal für den Kurs</option>
            </select>
          </Field>
          <Field label="Umsatzsteuer" className="col-span-2">
            <select value={form.vatMode} onChange={event => { setVatTouched(true); set({ vatMode: event.target.value as VatMode }); }} className={inputClass}>
              {Object.entries(VAT_MODES).map(([id, mode]) => <option key={id} value={id}>{mode.label}</option>)}
            </select>
          </Field>
        </div>
        <p className="mt-2 text-xs text-gray-500">Der Beitrag ist der Endpreis, den der Zahler überweist. Ob Ihr Unterricht steuerfrei ist, hängt unter anderem von einer Bescheinigung der Landesbehörde ab. Klären Sie das mit Ihrer Steuerberatung.</p>
      </fieldset>
      <div className="grid gap-4 border-t border-gray-200 pt-5 sm:grid-cols-2">
        <Field label="Höchstzahl" hint="Leer lassen, wenn es keine Grenze gibt."><input type="number" inputMode="numeric" min={1} max={1000} value={form.capacity ?? ''} onChange={event => set({ capacity: event.target.value ? Number(event.target.value) : null })} className={inputClass} /></Field>
        <Field label="Notiz"><textarea rows={2} maxLength={2000} value={form.notes} onChange={event => set({ notes: event.target.value })} className={inputClass} /></Field>
      </div>
    </div>
  </DialogShell>;
}
