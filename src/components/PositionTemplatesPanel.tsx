import { useState } from 'react';
import { Boxes, Briefcase, Clock, Edit2, Package, Plus, Save, Trash2, Upload } from 'lucide-react';
import logger from '../utils/logger';
import { useCompany } from '../context/CompanyContext';
import { useCustomers } from '../context/CustomerContext';
import { useFeedback } from '../context/FeedbackContext';
import { getTerminology } from '../utils/terminology';
import { formatCurrency, getCurrencySymbol } from '../utils/formatters';
import { apiService } from '../services/api';
import { LocalizedNumberInput } from './LocalizedNumberInput';
import { DialogShell } from './DialogShell';
import { DialogActions } from './DialogActions';
import { UnitField } from './UnitInput';
import { unitPaddingClass } from '../utils/unitPaddingClass';
import { FormSectionHeader, OptionalFieldToggle } from './FormSectionHeader';
import { EmptyState } from './EmptyState';
import { ImportWizard } from './ImportWizard';
import { ThemeTabBar } from './ThemeTabBar';
import { PageHeader } from './PageHeader';
import { ActionMenu, ActionMenuItem } from './ActionMenu';
import { SwitchTrack } from './ToggleSwitch';
import type { HourlyRate, ImportResource, MaterialTemplate, NumberFormat, PositionCategory } from '../types';

type PositionTab = PositionCategory;

/**
 * Arten von Positionsvorlagen. Dienstleistungen enthalten zusätzlich die
 * Stundensätze; alles andere liegt in derselben Tabelle und unterscheidet sich
 * nur durch die Kategorie. Neue Arten brauchen daher nur einen Eintrag hier
 * und im CHECK der Migration.
 */
const CATEGORY_META: Record<PositionCategory, {
  tabLabel: string;
  listTitle: string;
  singular: string;
  addLabel: string;
  emptyText: string;
  placeholder: string;
  defaultUnit: string;
  hint: string;
}> = {
  service: {
    tabLabel: 'Dienstleistungen',
    listTitle: 'Leistungen zum Festpreis',
    singular: 'Dienstleistung',
    addLabel: 'Dienstleistung hinzufügen',
    emptyText: 'Noch keine Festpreis-Dienstleistungen angelegt.',
    placeholder: 'z.B. Shop-Einrichtung',
    defaultUnit: 'Pauschale',
    hint: 'Leistungen, die Sie pauschal oder je Einheit anbieten, etwa einen Onlineshop, einen Dunkelmodus, Excel-Vorlagen, Statistiken oder ein Logo.',
  },
  product: {
    tabLabel: 'Produkte',
    listTitle: 'Produkte und Artikel',
    singular: 'Produkt',
    addLabel: 'Produkt hinzufügen',
    emptyText: 'Noch keine Produkte angelegt.',
    placeholder: 'z.B. Lizenz oder Zusatzpaket',
    defaultUnit: 'Stück',
    hint: 'Waren, Lizenzen und Pakete, die Sie verkaufen und mit Stückpreis anbieten.',
  },
  material: {
    tabLabel: 'Material',
    listTitle: 'Materialvorlagen',
    singular: 'Material',
    addLabel: 'Material hinzufügen',
    emptyText: 'Noch keine Materialvorlagen angelegt.',
    placeholder: 'z.B. Schrauben M8',
    defaultUnit: 'Stück',
    hint: 'Verbrauchsmaterial und Auslagen, die Sie weiterberechnen.',
  },
};
const CATEGORY_ORDER: PositionCategory[] = ['service', 'product', 'material'];
const categoryOf = (template: MaterialTemplate): PositionCategory => template.category ?? 'material';

/**
 * Positionsvorlagen: Stundensätze und Materialien.
 *
 * Bis hierhin lag die Pflege in den Einstellungen unter „Rechnungen“, während
 * die Vorlagen nur eine Zusammenfassung mit Verweis dorthin zeigten – zwei
 * Orte für eine Sache. Jetzt liegt alles hier: Listen, Anlegen, Bearbeiten,
 * Löschen, Import und die Anzeigeoption für die Auswahlfelder.
 *
 * Die Anzeigeoption wird sofort gespeichert. Sie war zuvor Teil des großen
 * Einstellungsformulars und brauchte dessen Speichern-Knopf; als einzelner
 * Schalter ohne Formular drumherum wäre das nur noch verwirrend.
 */
export function PositionTemplatesPanel() {
  const { notify } = useFeedback();
  const {
    company,
    updateCompany,
    hourlyRates,
    setHourlyRates,
    materialTemplates,
    setMaterialTemplates,
    addHourlyRate,
    updateHourlyRate,
    deleteHourlyRate,
    addMaterialTemplate,
    updateMaterialTemplate,
    deleteMaterialTemplate,
  } = useCompany();
  const { customers } = useCustomers();
  const terminology = getTerminology(company.terminologyProfile);
  const locale = company.locale || 'de-DE';
  const currencySymbol = getCurrencySymbol(locale, company.numberFormat, company.currency);
  const money = (value: number) => formatCurrency(value, locale, company.numberFormat, company.currency);

  // Kundenspezifische Stundensätze liegen am Kunden und erscheinen hier nur,
  // wenn die Anzeigeoption aktiv ist – wie der Hinweis darunter verspricht.
  const specificRateItems = company.showCombinedDropdowns === true
    ? customers.flatMap(customer => (customer.hourlyRates ?? []).map(rate => ({
      id: `${customer.id}-${rate.id}`,
      name: rate.name,
      description: customer.name,
      value: `${money(rate.rate)} / h`,
    })))
    : [];
  const specificLabel = terminology.entity.specificLabel;

  const templatesFor = (category: PositionCategory) => materialTemplates.filter(template => categoryOf(template) === category);

  const [editingRate, setEditingRate] = useState<HourlyRate | null>(null);
  const [isAddingRate, setIsAddingRate] = useState(false);
  const [editingMaterial, setEditingMaterial] = useState<MaterialTemplate | null>(null);
  const [isAddingMaterial, setIsAddingMaterial] = useState(false);
  const [activeTab, setActiveTab] = useState<PositionTab>('service');
  const [importResource, setImportResource] = useState<ImportResource | null>(null);
  // Art, mit der importierte Materialvorlagen angelegt werden: die des geöffneten Tabs.
  const [importCategory, setImportCategory] = useState<PositionCategory>('material');
  const openMaterialImport = () => {
    setImportCategory(activeTab);
    setImportResource('materials');
  };

  const handleSaveRate = async (rate: Omit<HourlyRate, 'id'>) => {
    try {
      if (editingRate) {
        await updateHourlyRate(editingRate.id, rate);
      } else {
        await addHourlyRate(rate);
      }
      setEditingRate(null);
      setIsAddingRate(false);
      notify({ variant: 'success', message: 'Stundensatz wurde gespeichert.' });
    } catch (error) {
      logger.error('Error saving hourly rate:', { error: error instanceof Error ? error.message : String(error) });
      notify({ variant: 'error', message: 'Der Stundensatz konnte nicht gespeichert werden.' });
    }
  };

  const handleDeleteRate = async (id: string) => {
    try {
      await deleteHourlyRate(id);
      notify({ variant: 'success', message: 'Stundensatz wurde gelöscht.' });
    } catch (error) {
      logger.error('Error deleting hourly rate:', { error: error instanceof Error ? error.message : String(error) });
      notify({ variant: 'error', message: 'Der Stundensatz konnte nicht gelöscht werden.' });
    }
  };

  const handleSaveMaterial = async (material: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>) => {
    try {
      if (editingMaterial) {
        await updateMaterialTemplate(editingMaterial.id, material);
      } else {
        await addMaterialTemplate(material);
      }
      setEditingMaterial(null);
      setIsAddingMaterial(false);
      setActiveTab(material.category ?? 'material');
      notify({ variant: 'success', message: 'Die Position wurde gespeichert.' });
    } catch (error) {
      logger.error('Error saving material template:', { error: error instanceof Error ? error.message : String(error) });
      notify({ variant: 'error', message: 'Die Position konnte nicht gespeichert werden.' });
    }
  };

  const handleDeleteMaterial = async (id: string) => {
    try {
      await deleteMaterialTemplate(id);
      notify({ variant: 'success', message: 'Die Position wurde gelöscht.' });
    } catch (error) {
      logger.error('Error deleting material template:', { error: error instanceof Error ? error.message : String(error) });
      notify({ variant: 'error', message: 'Die Position konnte nicht gelöscht werden.' });
    }
  };

  const handleCombinedDropdownsChange = async (checked: boolean) => {
    try {
      await updateCompany({ showCombinedDropdowns: checked });
    } catch (error) {
      logger.error('Error saving dropdown preference:', { error: error instanceof Error ? error.message : String(error) });
      notify({ variant: 'error', message: 'Die Anzeigeoption konnte nicht gespeichert werden.' });
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader icon={Package} title="Positionen" subtitle="Dienstleistungen, Produkte und Material zentral verwalten">
        {/* Ein Import je Seite, wie auf den Rechnungsseiten. Unter Dienstleistungen gibt es zwei Ziele. */}
        {activeTab === 'service' ? (
          <ActionMenu ariaLabel="Importieren" title="Importieren" icon={<Upload className="h-4 w-4" />} triggerClassName="action-icon-button action-icon-blue">
            <div className="flex flex-col gap-0.5">
              <ActionMenuItem icon={<Clock className="h-4 w-4" />} tone="blue" onClick={() => setImportResource('hourlyRates')}>Stundensätze importieren</ActionMenuItem>
              <ActionMenuItem icon={<Briefcase className="h-4 w-4" />} tone="blue" onClick={openMaterialImport}>Dienstleistungen importieren</ActionMenuItem>
            </div>
          </ActionMenu>
        ) : (
          <button
            type="button"
            onClick={openMaterialImport}
            className="action-icon-button action-icon-blue"
            aria-label={`${CATEGORY_META[activeTab].tabLabel} importieren`}
            title={`${CATEGORY_META[activeTab].tabLabel} importieren`}
          >
            <Upload className="h-4 w-4" />
          </button>
        )}
      </PageHeader>

      <div className="theme-tab-group">
        <ThemeTabBar
          className="theme-tab-bar-attached w-full"
          ariaLabel="Positionsarten"
          activeTab={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'service', label: CATEGORY_META.service.tabLabel, icon: Briefcase, count: hourlyRates.length + templatesFor('service').length },
            { id: 'product', label: CATEGORY_META.product.tabLabel, icon: Boxes, count: templatesFor('product').length },
            { id: 'material', label: CATEGORY_META.material.tabLabel, icon: Package, count: templatesFor('material').length },
          ]}
        />

        <div className="theme-tab-panel space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <p className="text-sm text-gray-500">{CATEGORY_META[activeTab].hint}</p>
            {/* Wirkt auf die Auswahlfelder in Angeboten und Rechnungen; die Änderung wird sofort gespeichert. */}
            <button
              type="button"
              role="switch"
              aria-checked={company.showCombinedDropdowns === true}
              onClick={() => { void handleCombinedDropdownsChange(company.showCombinedDropdowns !== true); }}
              className="inline-flex shrink-0 items-center gap-2 text-sm text-gray-700"
              title={`Zeigt in den Auswahlfeldern von Angeboten und Rechnungen zusätzlich die ${terminology.entity.specificLabel} Einträge des gewählten Kunden. Wird sofort gespeichert.`}
            >
              <SwitchTrack checked={company.showCombinedDropdowns === true} />
              Auch {specificLabel} Einträge anzeigen
            </button>
          </div>

          {activeTab === 'service' && (
            <>
              <PositionList
                title="Stundensätze"
                icon={<Clock className="h-4 w-4 text-primary-custom" aria-hidden="true" />}
                emptyText="Noch keine Stundensätze angelegt."
                addLabel="Stundensatz hinzufügen"
                onAdd={() => setIsAddingRate(true)}
                items={hourlyRates.map((rate) => ({
                  id: rate.id,
                  name: rate.name,
                  description: rate.description,
                  isDefault: rate.isDefault,
                  value: `${money(rate.rate)} / h`,
                  onEdit: () => setEditingRate(rate),
                  onDelete: () => { void handleDeleteRate(rate.id); },
                }))}
              />

              {company.showCombinedDropdowns === true && (
                <PositionList
                  title={`${specificLabel.charAt(0).toUpperCase()}${specificLabel.slice(1)} Stundensätze`}
                  icon={<Clock className="h-4 w-4 text-primary-custom" aria-hidden="true" />}
                  emptyText={`Noch keine ${specificLabel} Stundensätze angelegt.`}
                  items={specificRateItems}
                />
              )}
            </>
          )}

          <PositionList
            title={CATEGORY_META[activeTab].listTitle}
            icon={activeTab === 'service'
              ? <Briefcase className="h-4 w-4 text-primary-custom" aria-hidden="true" />
              : activeTab === 'product'
                ? <Boxes className="h-4 w-4 text-primary-custom" aria-hidden="true" />
                : <Package className="h-4 w-4 text-primary-custom" aria-hidden="true" />}
            emptyText={CATEGORY_META[activeTab].emptyText}
            addLabel={CATEGORY_META[activeTab].addLabel}
            onAdd={() => setIsAddingMaterial(true)}
            items={templatesFor(activeTab).map((template) => ({
              id: template.id,
              name: template.name,
              description: template.description,
              isDefault: template.isDefault,
              value: `${money(template.unitPrice)} / ${template.unit}`,
              onEdit: () => setEditingMaterial(template),
              onDelete: () => { void handleDeleteMaterial(template.id); },
            }))}
          />
        </div>
      </div>

      {importResource && (
        <ImportWizard
          resource={importResource}
          initialConstants={importResource === 'materials' ? { category: importCategory } : undefined}
          isOpen={true}
          onClose={() => setImportResource(null)}
          onImported={async () => {
            if (importResource === 'hourlyRates') setHourlyRates(await apiService.getHourlyRates());
            if (importResource === 'materials') setMaterialTemplates(await apiService.getMaterialTemplates());
          }}
        />
      )}

      {(isAddingRate || editingRate) && (
        <HourlyRateModal
          rate={editingRate}
          currencySymbol={currencySymbol}
          locale={locale}
          numberFormat={company.numberFormat}
          onSave={handleSaveRate}
          onClose={() => {
            setIsAddingRate(false);
            setEditingRate(null);
          }}
        />
      )}

      {(isAddingMaterial || editingMaterial) && (
        <MaterialTemplateModal
          template={editingMaterial}
          initialCategory={activeTab}
          currencySymbol={currencySymbol}
          locale={locale}
          numberFormat={company.numberFormat}
          onSave={handleSaveMaterial}
          onClose={() => {
            setIsAddingMaterial(false);
            setEditingMaterial(null);
          }}
        />
      )}
    </div>
  );
}

interface PositionListItem {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  value: string;
  /** Ohne Bearbeiten/Löschen ist der Eintrag nur zur Ansicht hier. */
  onEdit?: () => void;
  onDelete?: () => void;
}

interface PositionListProps {
  title: string;
  icon: React.ReactNode;
  emptyText: string;
  addLabel?: string;
  items: PositionListItem[];
  onAdd?: () => void;
}

/**
 * Liste einer Vorlagenart. Beide Arten teilen sich den Aufbau; die
 * Unterschiede liegen nur in Beschriftung und Wertformat.
 */
function PositionList({ title, icon, emptyText, addLabel, items, onAdd }: PositionListProps) {
  return (
    <section className="overflow-hidden rounded-xl border border-gray-200 bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-4 py-3 lg:px-6">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h3 className="truncate text-sm font-semibold text-gray-900">{title}</h3>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 tabular-nums">{items.length}</span>
        </div>
        {onAdd && (
          <div className="flex shrink-0 items-center gap-2">
            {onAdd && (
              <button
                type="button"
                onClick={onAdd}
                className="btn-primary inline-flex h-8 w-8 items-center justify-center rounded-lg"
                aria-label={addLabel}
                title={addLabel}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {/* Nur das Plus; der Name steht als Tooltip und für Screenreader am Knopf. */}
              </button>
            )}
          </div>
        )}
      </div>

      {items.length > 0 ? (
        <ul className="divide-y divide-gray-100">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-3 px-4 py-2.5 lg:px-6">
              <span className="min-w-0 flex-1">
                {/* Namen brechen um statt zu kürzen; das Badge rückt bei Platzmangel
                    in die nächste Zeile, statt den Namen auf „Sta…“ zu verkürzen. */}
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="min-w-0 break-words text-sm font-medium text-gray-900">{item.name}</span>
                  {item.isDefault && (
                    <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">Standard</span>
                  )}
                </span>
                {item.description && <span className="mt-0.5 block truncate text-xs text-gray-500" title={item.description}>{item.description}</span>}
              </span>
              <span className="shrink-0 text-sm text-gray-900 tabular-nums">{item.value}</span>
              {item.onEdit && item.onDelete && (
                <span className="flex shrink-0 items-center gap-2">
                  <button type="button" onClick={item.onEdit} className="action-icon-button action-icon-blue" aria-label={`${item.name} bearbeiten`} title="Bearbeiten">
                    <Edit2 className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={item.onDelete} className="action-icon-button action-icon-red" aria-label={`${item.name} löschen`} title="Löschen">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact variant="metric" title={emptyText} />
      )}
    </section>
  );
}

// Hourly Rate Modal Component
interface HourlyRateModalProps {
  rate: HourlyRate | null;
  currencySymbol: string;
  locale: string;
  numberFormat?: NumberFormat;
  onSave: (rate: Omit<HourlyRate, 'id'>) => void;
  onClose: () => void;
}

export function HourlyRateModal({ rate, currencySymbol, locale, numberFormat, onSave, onClose }: HourlyRateModalProps) {
  const [formData, setFormData] = useState({
    name: rate?.name || '',
    description: rate?.description || '',
    rate: rate?.rate || 0,
    taxRate: rate?.taxRate ?? 19,
    isDefault: rate?.isDefault || false,
  });
  const [descriptionEnabled, setDescriptionEnabled] = useState(Boolean(rate?.description));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.name && formData.rate > 0) {
      onSave(formData);
    }
  };

  return (
    <DialogShell unsavedChangesGuard
      titleId="hourly-rate-dialog-title"
      icon={Clock}
      title={rate ? 'Stundensatz bearbeiten' : 'Neuer Stundensatz'}
      description="Pflegen Sie Bezeichnung, Preis und Steuer für Angebote und Rechnungen."
      onClose={onClose}
      onSubmit={handleSubmit}
      size="md"
      fitContent
      footer={<DialogActions onCancel={onClose} primaryLabel={rate ? 'Speichern' : 'Erstellen'} primaryIcon={rate ? Save : Plus} />}
    >
        <div className="space-y-4 pb-0">
          <label className="block min-w-0 text-sm font-medium text-gray-700">
            Name *
            <input
              type="text"
              required
              value={formData.name}
              onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
              className="form-input form-input-compact mt-1 w-full"
              placeholder="z.B. Standard-Stundensatz"
            />
          </label>

          <section className="border-t border-gray-200 pt-3">
            <FormSectionHeader
              title="Preis"
              aside={<OptionalFieldToggle checked={formData.isDefault} onChange={checked => setFormData(prev => ({ ...prev, isDefault: checked }))} label="Als Standard festlegen" />}
            />
            <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-4">
              <label className="block min-w-0 text-sm font-medium text-gray-700">
                Stundensatz *
                <UnitField unit={`${currencySymbol} / h`} className="mt-1">
                  <LocalizedNumberInput minimumFractionDigits={2}
                    required
                    min="0"
                    step="0.01"
                    value={formData.rate}
                    locale={locale}
                    numberFormat={numberFormat}
                    onValueChange={(value) => setFormData(prev => ({ ...prev, rate: value === '' ? 0 : value }))}
                    className={`form-input form-input-compact w-full text-right tabular-nums ${unitPaddingClass(`${currencySymbol} / h`)}`}
                    placeholder="0,00"
                  />
                </UnitField>
              </label>
              <label className="block min-w-0 text-sm font-medium text-gray-700">
                MwSt.-Satz
                <select
                  value={formData.taxRate}
                  onChange={(e) => setFormData(prev => ({ ...prev, taxRate: parseFloat(e.target.value) }))}
                  className="form-input form-input-compact mt-1 w-full"
                >
                  <option value={0}>0 %</option>
                  <option value={7}>7 %</option>
                  <option value={19}>19 %</option>
                </select>
              </label>
            </div>
          </section>

          <section className="border-t border-gray-200 pt-3">
            <FormSectionHeader title="Beschreibung" aside={<OptionalFieldToggle checked={descriptionEnabled} onChange={checked => { setDescriptionEnabled(checked); if (!checked) setFormData(prev => ({ ...prev, description: '' })); }} label="Beschreibung hinzufügen" />} />
            {descriptionEnabled && (
              <textarea
                aria-label="Beschreibung"
                value={formData.description}
                onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                className="form-input mt-3 w-full"
                placeholder="Optionale Beschreibung"
                rows={2}
              />
            )}
          </section>
        </div>
    </DialogShell>
  );
}

// Material Template Modal Component
interface MaterialTemplateModalProps {
  template: MaterialTemplate | null;
  /** Vorbelegung beim Anlegen: der gerade geöffnete Tab. */
  initialCategory: PositionCategory;
  currencySymbol: string;
  locale: string;
  numberFormat?: NumberFormat;
  onSave: (template: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onClose: () => void;
}

export function MaterialTemplateModal({ template, initialCategory, currencySymbol, locale, numberFormat, onSave, onClose }: MaterialTemplateModalProps) {
  const [formData, setFormData] = useState({
    name: template?.name || '',
    description: template?.description || '',
    unitPrice: template?.unitPrice || 0,
    unit: template?.unit || CATEGORY_META[initialCategory].defaultUnit,
    category: template ? categoryOf(template) : initialCategory,
    taxRate: template?.taxRate ?? 19,
    isDefault: template?.isDefault || false,
  });
  const [descriptionEnabled, setDescriptionEnabled] = useState(Boolean(template?.description));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.name && formData.unitPrice > 0) {
      onSave(formData);
    }
  };

  return (
    <DialogShell unsavedChangesGuard
      titleId="material-template-dialog-title"
      icon={Package}
      title={template ? 'Position bearbeiten' : `Neue Position: ${CATEGORY_META[formData.category].singular}`}
      description="Pflegen Sie Bezeichnung, Preis, Einheit und Steuer für Angebote und Rechnungen."
      onClose={onClose}
      onSubmit={handleSubmit}
      size="md"
      fitContent
      footer={<DialogActions onCancel={onClose} primaryLabel={template ? 'Speichern' : 'Erstellen'} primaryIcon={template ? Save : Plus} />}
    >
        <div className="space-y-4 pb-0">
          <div className="grid gap-3 sm:grid-cols-5 sm:gap-4">
            <label className="block min-w-0 text-sm font-medium text-gray-700 sm:col-span-3">
              Name *
              <input
                type="text"
                required
                value={formData.name}
                onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                className="form-input form-input-compact mt-1 w-full"
                placeholder={CATEGORY_META[formData.category].placeholder}
              />
            </label>
            <label className="block min-w-0 text-sm font-medium text-gray-700 sm:col-span-2">
              Art
              <select
                value={formData.category}
                onChange={(e) => setFormData(prev => ({ ...prev, category: e.target.value as PositionCategory }))}
                className="form-input form-input-compact mt-1 w-full"
              >
                {CATEGORY_ORDER.map(category => (
                  <option key={category} value={category}>{CATEGORY_META[category].singular}</option>
                ))}
              </select>
            </label>
          </div>

          <section className="border-t border-gray-200 pt-3">
            <FormSectionHeader
              title="Preis"
              aside={<OptionalFieldToggle checked={formData.isDefault} onChange={checked => setFormData(prev => ({ ...prev, isDefault: checked }))} label="Als Standard festlegen" />}
            />
            <div className="mt-3 grid grid-cols-6 gap-3 sm:gap-4">
              <label className="col-span-3 block min-w-0 text-sm font-medium text-gray-700 sm:col-span-2">
                Preis *
                <UnitField unit={currencySymbol} className="mt-1">
                  <LocalizedNumberInput minimumFractionDigits={2}
                    required
                    min="0"
                    step="0.01"
                    value={formData.unitPrice}
                    locale={locale}
                    numberFormat={numberFormat}
                    onValueChange={(value) => setFormData(prev => ({ ...prev, unitPrice: value === '' ? 0 : value }))}
                    className={`form-input form-input-compact w-full text-right tabular-nums ${unitPaddingClass(currencySymbol)}`}
                    placeholder="0,00"
                  />
                </UnitField>
              </label>
              <label className="col-span-3 block min-w-0 text-sm font-medium text-gray-700 sm:col-span-2">
                Einheit
                <input
                  type="text"
                  value={formData.unit}
                  onChange={(e) => setFormData(prev => ({ ...prev, unit: e.target.value }))}
                  className="form-input form-input-compact mt-1 w-full"
                  placeholder="Stück"
                />
              </label>
              <label className="col-span-6 block min-w-0 text-sm font-medium text-gray-700 sm:col-span-2">
                MwSt.
                <select
                  value={formData.taxRate}
                  onChange={(e) => setFormData(prev => ({ ...prev, taxRate: parseFloat(e.target.value) }))}
                  className="form-input form-input-compact mt-1 w-full"
                >
                  <option value={0}>0 %</option>
                  <option value={7}>7 %</option>
                  <option value={19}>19 %</option>
                </select>
              </label>
            </div>
          </section>

          <section className="border-t border-gray-200 pt-3">
            <FormSectionHeader title="Beschreibung" aside={<OptionalFieldToggle checked={descriptionEnabled} onChange={checked => { setDescriptionEnabled(checked); if (!checked) setFormData(prev => ({ ...prev, description: '' })); }} label="Beschreibung hinzufügen" />} />
            {descriptionEnabled && (
              <textarea
                aria-label="Beschreibung"
                value={formData.description}
                onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                className="form-input mt-3 w-full"
                placeholder="Optionale Beschreibung"
                rows={2}
              />
            )}
          </section>
        </div>
    </DialogShell>
  );
}
