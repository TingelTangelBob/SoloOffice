import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, Calculator, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useCompany } from '../context/CompanyContext';
import { apiService } from '../services/api';
import type { DepreciationMethod, EuerEntry, FixedAsset, FixedAssetPayload, FixedAssetStatus } from '../types';
import { GWG_LIMIT, POOL_LIMIT, POOL_MIN_EXCLUSIVE, depreciationForYear } from '../../backend/shared/depreciation.js';
import { findAssetPurchaseCandidates, isAssetPurchaseCandidateEntry, MATCH_DAYS_AFTER } from '../../backend/shared/assetPurchaseMatch.js';
import { formatCurrency, formatDate, parseLocalizedNumber, getCurrencySymbol } from '../utils/formatters';
import { LocalizedNumberInput } from './LocalizedNumberInput';
import { LocalizedDateInput } from './LocalizedDateInput';
import { PageHeader } from './PageHeader';
import { ActionMenu, ActionMenuItem } from './ActionMenu';
import { useElementWidth } from '../hooks/useElementWidth';
import { ACTION_MENU_COLUMN_WIDTH, actionColumnWidth } from '../utils/tableLayout';
import { DialogShell } from './DialogShell';
import { useFeedback } from '../context/FeedbackContext';
import { useAuth } from '../context/AuthContext';
import { SkeletonBlock, TableSkeleton } from './TableSkeleton';
import { EmptyState } from './EmptyState';
import { SortableTableHeader } from './SortableTableHeader';
import { compareTableValues, sortByTableState, type SortState } from '../utils/tableSort';

type AssetDraft = {
  name: string;
  category: string;
  acquisitionDate: string;
  acquisitionCost: string;
  usefulLifeYears: string;
  depreciationMethod: DepreciationMethod;
  status: FixedAssetStatus;
  disposalDate: string;
  notes: string;
  /** Verknüpfte EÜR-Ausgabe des Kaufs, leer = keine. */
  purchaseEuerEntryId: string;
};

const emptyDraft = (): AssetDraft => ({
  name: '',
  category: 'Betriebs- und Geschäftsausstattung',
  acquisitionDate: new Date().toISOString().slice(0, 10),
  acquisitionCost: '',
  usefulLifeYears: '3',
  depreciationMethod: 'linear',
  status: 'active',
  disposalDate: '',
  notes: '',
  purchaseEuerEntryId: '',
});

const DEPRECIATION_METHOD_OPTIONS: { value: DepreciationMethod; label: string; hint: string }[] = [
  { value: 'linear', label: 'Lineare AfA', hint: 'Gleichmäßig über die Nutzungsdauer, monatsgenau (§ 7 EStG).' },
  { value: 'gwg', label: 'GWG-Sofortabschreibung', hint: `Geringwertiges Wirtschaftsgut bis ${GWG_LIMIT} € netto, voller Abzug im Anschaffungsjahr (§ 6 Abs. 2 EStG).` },
  { value: 'pool', label: 'Sammelposten', hint: `Über ${POOL_MIN_EXCLUSIVE} € bis ${POOL_LIMIT.toLocaleString('de-DE')} € netto, je 20 % in 5 Jahren, ganzjährig; ein Abgang mindert den Posten nicht (§ 6 Abs. 2a EStG).` },
  { value: 'digital', label: 'Digitales Wirtschaftsgut', hint: 'Computer-Hardware und Software mit Nutzungsdauer 1 Jahr, voller Abzug im Anschaffungsjahr (BMF-Schreiben vom 26.02.2021 und 22.02.2022).' },
];

/**
 * Die Anlagentabelle hat feste Spalten (Anschaffung, Kosten, AfA, Status je
 * 112 Pixel) und keine Mindestbreite; die Bezeichnung samt Kategorie kürzt
 * sich. Die zwei Icon-Aktionen erscheinen, sobald die Bezeichnung daneben
 * noch 160 Pixel behält, sonst das Drei-Punkte-Menü.
 */
const FIXED_ASSET_INLINE_ACTIONS_MIN_WIDTH = 4 * 112 + 160 + actionColumnWidth(2);

/**
 * Vorschläge für die Kategorie. Eine eigene Eingabe bleibt möglich, damit
 * bestehende Anlagen mit anderen Bezeichnungen unverändert weiterlaufen.
 */
const FIXED_ASSET_CATEGORY_SUGGESTIONS = [
  'Betriebs- und Geschäftsausstattung',
  'EDV / Computer und Zubehör',
  'Software',
  'Fahrzeuge',
  'Maschinen und Werkzeuge',
  'Betriebsvorrichtungen',
  'Gebäude und Einbauten',
  'Geringwertige Wirtschaftsgüter',
];

export function FixedAssetManagement() {
  const { confirm } = useFeedback();
  const { can } = useAuth();
  const canWrite = can('data.write');
  const { company } = useCompany();
  const locale = company?.locale || 'de-DE';
  const currentYear = new Date().getFullYear();
  const { ref: tableRef, width: tableWidth } = useElementWidth<HTMLDivElement>();
  const showInlineActions = tableWidth >= FIXED_ASSET_INLINE_ACTIONS_MIN_WIDTH;
  const [assets, setAssets] = useState<FixedAsset[]>([]);
  const [year, setYear] = useState(currentYear);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialogAsset, setDialogAsset] = useState<FixedAsset | null | undefined>(undefined);
  const [draft, setDraft] = useState<AssetDraft>(emptyDraft());

  const [euerEntries, setEuerEntries] = useState<EuerEntry[]>([]);
  const dialogOpen = dialogAsset !== undefined;
  useEffect(() => {
    if (!dialogOpen) return;
    let active = true;
    // Die Kaufbuchung ist optional: ohne Zugriff auf die EÜR bleibt die Auswahl einfach leer.
    apiService.getEuerEntries().then(list => { if (active) setEuerEntries(list); }).catch(() => { if (active) setEuerEntries([]); });
    return () => { active = false; };
  }, [dialogOpen]);

  const formatAmount = (amount: number) => formatCurrency(amount, locale, company?.numberFormat, company?.currency);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setAssets(await apiService.getFixedAssets());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Das Anlagenverzeichnis konnte nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAssets(); }, [loadAssets]);

  // Rechenkern gemeinsam mit EÜR und Steuerprognose (backend/shared/depreciation.js).
  const depreciation = useMemo(() => assets.slice().sort((left, right) => (
    String(right.acquisitionDate || '').localeCompare(String(left.acquisitionDate || ''))
    || String(right.createdAt || '').localeCompare(String(left.createdAt || ''))
  )).map(asset => ({ asset, ...depreciationForYear({ ...asset, depreciationMethod: asset.depreciationMethod || 'linear' }, year) })), [assets, year]);

  const [sortState, setSortState] = useState<SortState>({ key: 'acquisitionDate', direction: 'desc' });
  const handleSort = (key: string) => setSortState(previous => previous.key === key
    ? { key, direction: previous.direction === 'asc' ? 'desc' : 'asc' }
    : { key, direction: 'asc' });
  const sortedDepreciation = useMemo(() => sortByTableState(depreciation, sortState, (item, key) => {
    if (key === 'name') return item.asset.name;
    if (key === 'cost') return Number(item.asset.acquisitionCost || 0);
    if (key === 'amount') return item.amount;
    if (key === 'status') return item.asset.status;
    return item.asset.acquisitionDate;
  }, company?.locale || 'de-DE', (left, right) => compareTableValues(left.asset.name, right.asset.name, company?.locale || 'de-DE')), [depreciation, sortState, company?.locale]);

  const totalCost = assets.reduce((sum, asset) => sum + Number(asset.acquisitionCost || 0), 0);
  const totalDepreciation = depreciation.reduce((sum, item) => sum + item.amount + item.residual, 0);

  const openNew = () => { setDraft(emptyDraft()); setDialogAsset(null); setError(''); };
  const openEdit = (asset: FixedAsset) => {
    setDraft({
      name: asset.name,
      category: asset.category,
      acquisitionDate: String(asset.acquisitionDate).slice(0, 10),
      acquisitionCost: String(asset.acquisitionCost),
      usefulLifeYears: String(asset.usefulLifeYears),
      depreciationMethod: asset.depreciationMethod || 'linear',
      status: asset.status,
      disposalDate: asset.disposalDate ? String(asset.disposalDate).slice(0, 10) : '',
      notes: asset.notes || '',
      purchaseEuerEntryId: asset.purchaseEuerEntryId || '',
    });
    setDialogAsset(asset);
    setError('');
  };
  const closeDialog = () => setDialogAsset(undefined);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const acquisitionCost = parseLocalizedNumber(draft.acquisitionCost, locale, company?.numberFormat);
    const usefulLifeYears = parseLocalizedNumber(draft.usefulLifeYears, locale, company?.numberFormat);
    if (!draft.name.trim() || !draft.category.trim() || !draft.acquisitionDate || !Number.isFinite(acquisitionCost) || acquisitionCost < 0 || !Number.isFinite(usefulLifeYears) || usefulLifeYears <= 0) {
      setError('Bitte Bezeichnung, Kategorie, Datum, Kosten und Nutzungsdauer prüfen.');
      return;
    }
    if (draft.status === 'disposed' && !draft.disposalDate) {
      setError('Für abgegangene Anlagen ist ein Abgangsdatum erforderlich.');
      return;
    }
    if (draft.depreciationMethod === 'gwg' && acquisitionCost > GWG_LIMIT) {
      setError(`Ein geringwertiges Wirtschaftsgut darf höchstens ${GWG_LIMIT} € kosten (Anschaffungskosten netto, bei Kleinunternehmern brutto).`);
      return;
    }
    if (draft.depreciationMethod === 'pool' && (acquisitionCost <= POOL_MIN_EXCLUSIVE || acquisitionCost > POOL_LIMIT)) {
      setError(`Ein Sammelposten setzt Anschaffungskosten über ${POOL_MIN_EXCLUSIVE} € bis ${POOL_LIMIT} € voraus (netto, bei Kleinunternehmern brutto).`);
      return;
    }
    const payload: FixedAssetPayload = {
      name: draft.name.trim(),
      category: draft.category.trim(),
      acquisitionDate: draft.acquisitionDate,
      acquisitionCost,
      usefulLifeYears,
      depreciationMethod: draft.depreciationMethod,
      status: draft.status,
      disposalDate: draft.disposalDate || undefined,
      notes: draft.notes.trim() || undefined,
      purchaseEuerEntryId: draft.purchaseEuerEntryId || null,
    };
    setBusy(true);
    setError('');
    try {
      if (dialogAsset) {
        const updated = await apiService.updateFixedAsset(dialogAsset.id, payload);
        setAssets(current => current.map(asset => asset.id === updated.id ? updated : asset));
        setNotice('Anlage wurde aktualisiert.');
      } else {
        const created = await apiService.createFixedAsset(payload);
        setAssets(current => [created, ...current]);
        setNotice('Anlage wurde erfasst.');
      }
      closeDialog();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Die Anlage konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (asset: FixedAsset) => {
    const confirmed = await confirm({
      title: 'Anlage entfernen',
      message: `„${asset.name}“ wirklich aus dem Anlagenverzeichnis entfernen?`,
      confirmText: 'Entfernen',
      isDestructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await apiService.deleteFixedAsset(asset.id);
      setAssets(current => current.filter(item => item.id !== asset.id));
      setNotice('Anlage wurde entfernt.');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Die Anlage konnte nicht entfernt werden.');
    } finally {
      setBusy(false);
    }
  };

  const dayKey = (value: Date | string) => String(value).slice(0, 10);
  const purchaseOptions = useMemo(() => {
    if (!dialogOpen) return { candidates: [] as EuerEntry[], others: [] as EuerEntry[] };
    const cost = parseLocalizedNumber(draft.acquisitionCost, locale, company?.numberFormat);
    const otherAssets = assets.filter(asset => asset.id !== dialogAsset?.id);
    const linkedElsewhere = new Set(otherAssets.map(asset => asset.purchaseEuerEntryId).filter(Boolean));
    const pool = euerEntries.filter(entry => entry.id !== undefined && !linkedElsewhere.has(entry.id) && isAssetPurchaseCandidateEntry({ ...entry, entryDate: dayKey(entry.entryDate) }))
      .map(entry => ({ ...entry, entryDate: dayKey(entry.entryDate) as unknown as Date }));
    const candidates: EuerEntry[] = [];
    if (Number.isFinite(cost) && cost > 0 && draft.acquisitionDate) {
      const probe = { id: 'draft', acquisitionDate: draft.acquisitionDate, acquisitionCost: cost };
      let remaining = pool;
      for (let round = 0; round < 5; round += 1) {
        const [match] = findAssetPurchaseCandidates([probe], remaining, {});
        if (!match) break;
        const found = remaining.find(entry => entry.id === match.entryId);
        if (!found) break;
        candidates.push(found);
        remaining = remaining.filter(entry => entry.id !== match.entryId);
      }
    }
    const start = Date.parse(`${draft.acquisitionDate}T00:00:00Z`);
    const others = Number.isNaN(start) ? [] : pool.filter(entry => {
      if (candidates.some(candidate => candidate.id === entry.id)) return false;
      const diff = (Date.parse(`${dayKey(entry.entryDate)}T00:00:00Z`) - start) / 86400000;
      return diff >= -MATCH_DAYS_AFTER && diff <= MATCH_DAYS_AFTER;
    });
    return { candidates, others };
  }, [dialogOpen, dialogAsset?.id, assets, euerEntries, draft.acquisitionCost, draft.acquisitionDate, locale, company?.numberFormat]);
  const linkedEntry = draft.purchaseEuerEntryId ? euerEntries.find(entry => entry.id === draft.purchaseEuerEntryId) : undefined;
  const describeEntry = (entry: EuerEntry) => `${formatDate(dayKey(entry.entryDate), locale, company?.dateFormat)} · ${entry.description} · ${formatAmount(entry.amount)}`;
  const suggestedEntry = !dialogAsset && !draft.purchaseEuerEntryId && purchaseOptions.candidates.length === 1 ? purchaseOptions.candidates[0] : undefined;
  const purchaseSection = dialogOpen ? <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
    <h4 className="text-base font-semibold text-gray-900">Kaufbuchung in der EÜR (optional)</h4>
    {draft.purchaseEuerEntryId ? <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-700">
      <span>Verknüpft mit Buchung {linkedEntry ? describeEntry(linkedEntry) : '(wird geladen oder nicht mehr verfügbar)'}</span>
      <button type="button" onClick={() => setDraft(current => ({ ...current, purchaseEuerEntryId: '' }))} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100">Verknüpfung lösen</button>
    </div> : <>
      {suggestedEntry && <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <span>Diese Ausgabe sieht wie der Kauf aus: {describeEntry(suggestedEntry)}</span>
        <button type="button" onClick={() => setDraft(current => ({ ...current, purchaseEuerEntryId: suggestedEntry.id }))} className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700">Verknüpfen</button>
      </div>}
      <label className="mt-2 block text-sm font-medium text-gray-700">Gebuchte Ausgabe wählen
        <select value="" onChange={event => setDraft(current => ({ ...current, purchaseEuerEntryId: event.target.value }))} className="form-input mt-1 w-full">
          <option value="">Keine Verknüpfung</option>
          {purchaseOptions.candidates.length > 0 && <optgroup label="Passende Buchungen">{purchaseOptions.candidates.map(entry => <option key={entry.id} value={entry.id}>{describeEntry(entry)}</option>)}</optgroup>}
          {purchaseOptions.others.length > 0 && <optgroup label={`Weitere Ausgaben (±${MATCH_DAYS_AFTER} Tage)`}>{purchaseOptions.others.map(entry => <option key={entry.id} value={entry.id}>{describeEntry(entry)}</option>)}</optgroup>}
        </select>
      </label>
    </>}
  </div> : null;

  return <div className="page-root space-y-6">
    <PageHeader icon={Boxes} title="Anlagenverzeichnis" shortTitle="Anlagen" subtitle="Anlagegüter und Abschreibung (AfA) für die EÜR">
      <select value={year} onChange={event => setYear(Number(event.target.value))} className="form-input select-compact h-11 w-[5.25rem] shrink-0 pl-3 text-sm sm:w-auto" aria-label="Jahr auswählen" title="Jahr auswählen">{Array.from({ length: 6 }, (_, index) => currentYear - index).map(option => <option key={option} value={option}>{option}</option>)}</select>
      <button disabled={!canWrite} type="button" onClick={openNew} className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-white transition hover:brightness-90 sm:min-w-0 sm:px-4" aria-label="Anlage erfassen" title="Anlage erfassen"><Plus className="h-4 w-4" /><span className="hidden sm:inline">Anlage erfassen</span></button>
    </PageHeader>

    {notice && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{notice}</div>}
    {error && <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"><span>{error}</span><button type="button" onClick={() => setError('')}><X className="h-4 w-4" /></button></div>}

    <section className="rounded-xl border border-blue-200 bg-blue-50 p-5 text-blue-950 shadow-sm"><div className="flex items-start gap-3"><Calculator className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" /><div><h2 className="font-semibold">AfA fließt in den EÜR-Überschuss</h2><p className="mt-1 text-sm leading-6 text-blue-900">Die AfA des Jahres wird automatisch im EÜR-Überschuss und in der Steuerprognose berücksichtigt. Ist der Kauf schon als Ausgabe gebucht, hier verknüpfen; dann zählt er nur über die AfA, die Vorsteuer bleibt abziehbar. Nutzungsdauer, Anschaffungskosten und Abschreibungsbeginn bitte vor der Abgabe prüfen; das ist keine Steuerberatung.</p></div></div></section>

    <div className="grid gap-4 md:grid-cols-3"><article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"><p className="text-sm text-gray-500">Anlagegüter</p><p className="mt-2 text-2xl font-semibold tabular-nums text-gray-900">{loading ? <SkeletonBlock className="h-7 w-10" /> : assets.length}</p></article><article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"><p className="text-sm text-gray-500">Anschaffungskosten</p><p className="mt-2 text-2xl font-semibold tabular-nums text-gray-900">{loading ? <SkeletonBlock className="h-7 w-28" /> : formatAmount(totalCost)}</p></article><article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"><p className="text-sm text-gray-500">AfA {year}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-primary-custom">{loading ? <SkeletonBlock className="h-7 w-28" /> : formatAmount(totalDepreciation)}</p></article></div>

    <section className="rounded-xl border border-gray-100 bg-white shadow-sm">
      <div className="p-5"><div className="flex items-center gap-2"><Boxes className="h-5 w-5 text-primary-custom" /><h2 className="text-lg font-semibold text-gray-900">Erfasste Anlagegüter</h2></div></div>
      {loading ? <TableSkeleton rows={4} columns={6} label="Anlagen werden geladen …" className="border-t border-gray-100" /> : assets.length === 0 ? (
        <EmptyState variant="bars" title="Noch keine Anlagegüter erfasst." action={{ label: 'Anlage erfassen', onClick: openNew }} />
      ) : <>
        <div ref={tableRef} className="hidden w-full min-w-0 max-w-full overflow-hidden tablet:block">
          <table className="w-full table-fixed">
            <thead className="bg-gray-50"><tr><SortableTableHeader label="Bezeichnung" sortKey="name" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" /><SortableTableHeader label="Anschaffung" sortKey="acquisitionDate" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-32 px-3 py-3" /><SortableTableHeader label="Kosten" sortKey="cost" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} align="right" className="w-28 px-3 py-3" /><SortableTableHeader label={`AfA ${year}`} sortKey="amount" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} align="right" className="w-28 px-3 py-3" /><SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-32 px-3 py-3" /><th style={{ width: showInlineActions ? actionColumnWidth(2) : ACTION_MENU_COLUMN_WIDTH }} className={`sticky right-0 z-20 whitespace-nowrap bg-gray-50 py-3 text-left table-head text-gray-500 ${showInlineActions ? 'px-3' : 'px-2'}`}><span className="sr-only">Aktionen</span></th></tr></thead>
            <tbody className="divide-y divide-gray-200 bg-white">{sortedDepreciation.map(({ asset, amount, residual }) => <tr key={asset.id} className="group hover:bg-gray-50"><td className="max-w-0 px-3 py-4 text-sm"><div className="truncate font-medium text-gray-900" title={asset.name}>{asset.name}</div><div className="mt-1 truncate text-xs text-gray-500" title={[asset.category, asset.notes].filter(Boolean).join(' · ')}>{[asset.category, asset.notes].filter(Boolean).join(' · ')}</div></td><td className="whitespace-nowrap px-3 py-4 text-sm text-gray-600">{formatDate(asset.acquisitionDate, locale, company?.dateFormat)}</td><td className="whitespace-nowrap px-3 py-4 text-right text-sm font-medium text-gray-900">{formatAmount(asset.acquisitionCost)}</td><td className="whitespace-nowrap px-3 py-4 text-right text-sm font-medium text-primary-custom">{formatAmount(amount)}{residual > 0 && <span className="block text-xs font-normal text-gray-500">+ Restbuchwert {formatAmount(residual)}</span>}</td><td className="px-3 py-4"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${asset.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-700'}`}>{asset.status === 'active' ? 'Aktiv' : 'Abgegangen'}</span></td><td style={{ width: showInlineActions ? actionColumnWidth(2) : ACTION_MENU_COLUMN_WIDTH }} className={`sticky right-0 z-10 bg-white py-4 text-sm transition-colors group-hover:bg-gray-50 ${showInlineActions ? 'px-3' : 'px-2'}`}>{showInlineActions ? <div className="flex flex-nowrap items-center justify-end gap-1"><button type="button" onClick={() => openEdit(asset)} className="action-icon-button action-icon-indigo" title="Bearbeiten" disabled={!canWrite || busy}><Pencil className="h-4 w-4" /></button><button type="button" onClick={() => void remove(asset)} className="action-icon-button action-icon-red" title="Entfernen" disabled={!canWrite || busy}><Trash2 className="h-4 w-4" /></button></div> : <ActionMenu triggerClassName="action-icon-button action-icon-blue"><ActionMenuItem icon={<Pencil className="h-4 w-4" />} tone="indigo" onClick={() => openEdit(asset)} disabled={busy}>Bearbeiten</ActionMenuItem><ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(asset)} disabled={busy}>Entfernen</ActionMenuItem></ActionMenu>}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="divide-y divide-gray-100 tablet:hidden">{sortedDepreciation.map(({ asset, amount, residual }) => <article key={asset.id} className="p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="truncate text-sm font-medium text-gray-900" title={asset.name}>{asset.name}</h3><p className="mt-1 truncate text-xs text-gray-500">{asset.category} · {formatDate(asset.acquisitionDate, locale, company?.dateFormat)}</p></div><div className="flex shrink-0 items-start gap-2"><span className={`rounded-full px-2 py-1 text-xs font-medium ${asset.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-700'}`}>{asset.status === 'active' ? 'Aktiv' : 'Abgegangen'}</span><ActionMenu containerClassName="self-center" triggerClassName="action-icon-button action-icon-blue"><ActionMenuItem icon={<Pencil className="h-4 w-4" />} tone="indigo" onClick={() => openEdit(asset)} disabled={busy}>Bearbeiten</ActionMenuItem><ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => void remove(asset)} disabled={busy}>Entfernen</ActionMenuItem></ActionMenu></div></div><div className="mt-3 grid grid-cols-2 gap-3 text-sm"><div><p className="text-xs text-gray-500">Anschaffungskosten</p><p className="mt-1 font-medium text-gray-900">{formatAmount(asset.acquisitionCost)}</p></div><div><p className="text-xs text-gray-500">AfA {year}</p><p className="mt-1 font-medium text-primary-custom">{formatAmount(amount)}</p>{residual > 0 && <p className="text-xs text-gray-500">+ Restbuchwert {formatAmount(residual)}</p>}</div></div>{asset.notes && <p className="mt-3 line-clamp-2 text-xs text-gray-500">{asset.notes}</p>}</article>)}</div>
      </>}
    </section>

    {dialogAsset !== undefined && (
      <DialogShell unsavedChangesGuard
        titleId="fixed-asset-dialog-title"
        icon={Boxes}
        title={dialogAsset ? 'Anlage bearbeiten' : 'Anlage erfassen'}
        description="Bitte die Werte aus dem Beleg oder Kaufvertrag übernehmen."
        onClose={closeDialog}
        onSubmit={submit}
        size="lg"
        footer={(
          <>
            <button type="button" onClick={closeDialog} className="min-h-12 rounded-lg border border-gray-300 bg-white px-8 py-2 text-base font-medium text-gray-700 transition hover:bg-gray-50">Abbrechen</button>
            <button type="submit" disabled={!canWrite || busy} className="btn-primary min-h-12 rounded-lg px-8 py-2 text-base font-semibold text-white transition hover:brightness-90">{busy ? 'Speichern …' : 'Speichern'}</button>
          </>
        )}
      >
        <div className="space-y-3 pb-2">
          <section className="rounded-xl border border-gray-200 bg-white p-5 sm:p-6" aria-labelledby="fixed-asset-data-title">
            <h3 id="fixed-asset-data-title" className="mb-4 text-xl font-semibold text-gray-900">Anlagendaten</h3>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="text-base font-medium text-gray-700 md:col-span-2">Bezeichnung<input required value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} className="form-input mt-1 w-full" placeholder="z. B. Laptop Arbeitsplatz" /></label>
              <label className="text-base font-medium text-gray-700">Kategorie<input required list="fixed-asset-categories" value={draft.category} onChange={event => setDraft(current => ({ ...current, category: event.target.value }))} className="form-input mt-1 w-full" placeholder="Auswählen oder eingeben" /><datalist id="fixed-asset-categories">{FIXED_ASSET_CATEGORY_SUGGESTIONS.map(category => <option key={category} value={category} />)}</datalist></label>
              <label className="text-base font-medium text-gray-700">Anschaffungsdatum<input required type="date" value={draft.acquisitionDate} onChange={event => setDraft(current => ({ ...current, acquisitionDate: event.target.value }))} className="form-input mt-1 w-full" /></label>
              <label className="text-base font-medium text-gray-700">Anschaffungskosten (netto, bei Kleinunternehmern brutto)<span className="sr-only"> ({getCurrencySymbol(locale, company?.numberFormat, company?.currency)})</span><span className="relative mt-1 block"><LocalizedNumberInput minimumFractionDigits={2} required min="0" step="0.01" placeholder="0,00" value={draft.acquisitionCost} locale={locale} numberFormat={company?.numberFormat} onValueChange={value => setDraft(current => ({ ...current, acquisitionCost: value === '' ? '' : String(value) }))} className="form-input w-full pr-16" /><span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-gray-500">{getCurrencySymbol(locale, company?.numberFormat, company?.currency)}</span></span></label>
              <label className="text-base font-medium text-gray-700 md:col-span-2">Abschreibungsart<select value={draft.depreciationMethod} onChange={event => setDraft(current => ({ ...current, depreciationMethod: event.target.value as DepreciationMethod }))} className="form-input mt-1 w-full">{DEPRECIATION_METHOD_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select><span className="mt-1 block text-sm font-normal text-gray-500">{DEPRECIATION_METHOD_OPTIONS.find(option => option.value === draft.depreciationMethod)?.hint}</span></label>
              <label className="text-base font-medium text-gray-700">Nutzungsdauer in Jahren<LocalizedNumberInput required min="0.1" step="0.1" value={draft.usefulLifeYears} locale={locale} numberFormat={company?.numberFormat} onValueChange={value => setDraft(current => ({ ...current, usefulLifeYears: value === '' ? '' : String(value) }))} className="form-input mt-1 w-full" /></label>
              <label className="text-base font-medium text-gray-700">Status<select value={draft.status} onChange={event => setDraft(current => ({ ...current, status: event.target.value as FixedAssetStatus }))} className="form-input mt-1 w-full"><option value="active">Aktiv</option><option value="disposed">Abgegangen</option></select></label>
              <label className="text-base font-medium text-gray-700">Abgangsdatum (optional)<LocalizedDateInput value={draft.disposalDate} onChange={disposalDate => setDraft(current => ({ ...current, disposalDate }))} locale={locale} dateFormat={company?.dateFormat} aria-label="Abgangsdatum" className="mt-1 w-full" /></label>
            </div>
            <p className="mt-4 text-sm text-gray-600">Die AfA fließt automatisch in den EÜR-Überschuss. Ist der Kauf schon als Ausgabe gebucht, hier verknüpfen; dann zählt er nur über die AfA, die Vorsteuer bleibt abziehbar.</p>
            {purchaseSection}
          </section>
          <section className="rounded-xl border border-gray-200 bg-white p-5 sm:p-6" aria-labelledby="fixed-asset-notes-title">
            <h3 id="fixed-asset-notes-title" className="mb-4 text-xl font-semibold text-gray-900">Notizen</h3>
            <label className="text-base font-medium text-gray-700">Notiz<textarea value={draft.notes} onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))} className="form-input mt-1 w-full" rows={3} placeholder="Optional: Belegnummer, Standort oder Erläuterung" /></label>
          </section>
        </div>
      </DialogShell>
    )}
  </div>;
}
