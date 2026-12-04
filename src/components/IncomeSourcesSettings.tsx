import { useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Wallet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFeedback } from '../context/FeedbackContext';
import { apiService } from '../services/api';
import type { IncomeSource } from '../types';
import { SettingsCard } from './settings/SettingsUi';
import { settingsInputClass } from './settings/settingsStyles';

const MAX_NAME_LENGTH = 120;

const byName = (a: IncomeSource, b: IncomeSource) => a.name.localeCompare(b.name, 'de');

/**
 * Einkommensquellen des Workspaces (SO-82). Manuelle Einnahmen lassen sich im
 * EÜR-Dialog einer Quelle zuordnen; die Liste pflegt dieser Abschnitt.
 */
export function IncomeSourcesSettings() {
  const { can, workspace } = useAuth();
  const { notify } = useFeedback();
  const canWrite = can('data.write');
  const workspaceId = workspace?.id ?? null;

  const [sources, setSources] = useState<IncomeSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    apiService.getIncomeSources()
      .then(data => { if (active) setSources([...data].sort(byName)); })
      .catch(loadError => { if (active) setError(loadError instanceof Error ? loadError.message : 'Einnahmequellen konnten nicht geladen werden.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [workspaceId]);

  const validate = (value: string): string | null => {
    if (!value.trim()) return 'Bitte einen Namen eingeben.';
    if (value.trim().length > MAX_NAME_LENGTH) return `Der Name darf höchstens ${MAX_NAME_LENGTH} Zeichen lang sein.`;
    return null;
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const problem = validate(newName);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      const created = await apiService.createIncomeSource(newName.trim());
      setSources(current => [...current, created].sort(byName));
      setNewName('');
      notify({ variant: 'success', message: `Einnahmequelle „${created.name}“ wurde angelegt.` });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Einnahmequelle konnte nicht angelegt werden.');
    } finally {
      setBusy(false);
    }
  };

  const rename = async (event: FormEvent, source: IncomeSource) => {
    event.preventDefault();
    const problem = validate(editName);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      const updated = await apiService.updateIncomeSource(source.id, editName.trim());
      setSources(current => current.map(item => item.id === updated.id ? updated : item).sort(byName));
      setEditingId(null);
      notify({ variant: 'success', message: `Einnahmequelle wurde in „${updated.name}“ umbenannt. Bestehende EÜR-Buchungen behalten ihre Zuordnung.` });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Einnahmequelle konnte nicht umbenannt werden.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard
      sectionId="einnahmequellen"
      icon={Wallet}
      title="Einnahmequellen"
      description="Ordnen Sie manuellen Einnahmen eine Quelle zu, z. B. Website-Verkauf, Messen oder Beratung. Die Auswahl erscheint im EÜR-Dialog."
      info="Einnahmequellen ändern keine Steuerberechnung. Eine Umbenennung gilt für alle bereits zugeordneten Buchungen. Löschen ist hier nicht vorgesehen."
    >
      {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
      {!canWrite && <p className="mb-3 text-sm text-gray-600">Zum Ändern von Einnahmequellen sind Schreibrechte erforderlich.</p>}

      {loading ? (
        <p className="text-sm text-gray-500">Einnahmequellen werden geladen …</p>
      ) : sources.length === 0 ? (
        <p className="text-sm text-gray-500">Noch keine Einnahmequellen angelegt.</p>
      ) : (
        <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200">
          {sources.map(source => (
            <li key={source.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
              {editingId === source.id ? (
                <form onSubmit={event => rename(event, source)} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <input
                    aria-label={`Neuer Name für ${source.name}`}
                    className={`${settingsInputClass} min-w-0 flex-1`}
                    value={editName}
                    maxLength={MAX_NAME_LENGTH}
                    onChange={event => setEditName(event.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn-primary rounded-lg px-3 py-2 text-sm" disabled={busy}>Speichern</button>
                  <button type="button" className="btn-secondary rounded-lg px-3 py-2 text-sm" onClick={() => setEditingId(null)} disabled={busy}>Abbrechen</button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm text-gray-900">{source.name}</span>
                  {canWrite && (
                    <button
                      type="button"
                      className="btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm"
                      onClick={() => { setEditingId(source.id); setEditName(source.name); setError(''); }}
                      aria-label={`${source.name} umbenennen`}
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Umbenennen
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {canWrite && (
        <form onSubmit={create} className="mt-4 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm font-medium text-gray-700">
            Neue Einnahmequelle
            <input
              className={`${settingsInputClass} mt-1 w-full`}
              value={newName}
              maxLength={MAX_NAME_LENGTH}
              placeholder="z. B. Website-Verkauf"
              onChange={event => setNewName(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn-primary inline-flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
            disabled={busy || !newName.trim()}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Hinzufügen
          </button>
        </form>
      )}
    </SettingsCard>
  );
}
