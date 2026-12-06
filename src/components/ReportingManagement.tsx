import { useState, useCallback, useMemo } from 'react';
import logger from '../utils/logger';
import {
  BarChart3,
  Download,
  FileText,
  TrendingUp,
  Users,
  DollarSign,
  RefreshCw,
  Filter,
  X,
  AlertCircle,
  ChevronDown,
  PieChart,
  Table2,
  Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { PageHeader } from './PageHeader';
import { IncomeExpenseChart } from './IncomeExpenseChart';
import { CategoryBreakdownList } from './CategoryBreakdownList';
import { breakdownByCategory } from '../utils/dashboardTimeSeries';
import { euerCategoryLabels } from '../utils/euerCategories';
import { summarizeIncomeExpense } from '../utils/dashboardMetrics';
import { SkeletonBlock, TableSkeleton } from './TableSkeleton';
import { useCustomers } from '../context/CustomerContext';
import { useCompany } from '../context/CompanyContext';
import { useAuth } from '../context/AuthContext';
import { useReportingQuery } from '../hooks/useReportingQuery';
import { changeReportingYear, yearStart, yearEnd } from '../utils/reportingRequests';
import { apiService } from '../services/api';
import {
  InvoiceJournalResponse,
  ReportingStatistics,
  InvoiceJournalEntry,
  CustomerStats,
  EuerEntry,
} from '../types';
import { formatCurrency, formatDate } from '../utils/formatters';
import { getTerminology } from '../utils/terminology';
import { csvFileName, downloadCsv } from '../utils/csvExport';
import type { CsvColumn } from '../utils/csvExport';
import { statusLabel, statusTone } from '../utils/statusDisplay';

const EMPTY_EUER_ENTRIES: EuerEntry[] = [];

/** Kennzahl-Kachel der Auswertungen; Farbe nur bei Vorzeichen, sonst neutral. */
function ReportKpi({ icon: Icon, label, value, note, tone }: { icon: LucideIcon; label: string; value: string; note?: string; tone?: 'positive' | 'negative' }) {
  return (
    <div className="min-w-0 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2 text-sm font-medium text-gray-500">
        <Icon className="h-4 w-4 shrink-0 text-primary-custom" aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </div>
      <p className={`mt-2 truncate text-xl font-semibold tabular-nums ${tone === 'negative' ? 'text-red-600' : tone === 'positive' ? 'text-green-600' : 'text-gray-900'}`} title={value}>{value}</p>
      {note && <p className="mt-1 text-xs leading-4 text-gray-500">{note}</p>}
    </div>
  );
}

interface ReportingManagementProps {
  onNavigate?: (page: string) => void;
}

export function ReportingManagement({ onNavigate }: ReportingManagementProps) {
  const { customers } = useCustomers();
  const { company } = useCompany();
  const { workspace, user } = useAuth();
  const workspaceKey = JSON.stringify([user?.id, workspace?.id]);
  const terminology = getTerminology(company?.terminologyProfile);
  const formatAmount = (amount: number) => formatCurrency(amount, company?.locale || 'de-DE', company?.numberFormat, company?.currency);
  const csvDate = (value: Date | string) => {
    if (value instanceof Date) return new Date(value.getFullYear(), value.getMonth(), value.getDate());
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return new Date(value);
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };

  /**
   * Die Ausgaben sind bewusst roh: Beträge ohne Währungssymbol und Datum als
   * Datum, damit die Zieltabelle damit rechnen kann. Formatiert wird erst in
   * der Tabellenkalkulation.
   */
  const journalCsvColumns: CsvColumn<InvoiceJournalEntry>[] = [
    { header: 'Rechnungsnummer', value: entry => entry.invoiceNumber },
    { header: 'Rechnungsdatum', value: entry => csvDate(entry.issueDate) },
    { header: 'Fällig am', value: entry => csvDate(entry.dueDate) },
    { header: terminology.entity.numberLabel, value: entry => entry.customerNumber || '' },
    { header: terminology.entity.singular, value: entry => entry.customerName },
    { header: 'Status', value: entry => getStatusText(entry.status) },
    { header: 'Nettobetrag', value: entry => entry.subtotal, decimals: 2 },
    { header: 'Steuerbetrag', value: entry => entry.taxAmount, decimals: 2 },
    { header: 'Bruttobetrag', value: entry => entry.total, decimals: 2 },
    { header: 'Bisher bezahlt', value: entry => entry.paidAmount, decimals: 2 },
    { header: 'Offen', value: entry => entry.outstandingAmount, decimals: 2 },
  ];

  const handleExportJournalCsv = () => {
    if (!journalData?.invoices.length) return;
    downloadCsv(csvFileName('Rechnungsjournal'), journalData.invoices, journalCsvColumns);
  };

  const handleExportStatisticsCsv = () => {
    if (!statistics) return;
    downloadCsv(csvFileName(`Zahlungseingaenge-${statistics.year}`), statistics.monthlyRevenue, [
      { header: 'Monat', value: row => row.month },
      { header: 'Ausgestellte Rechnungen', value: row => row.invoiceCount },
      { header: 'Nettobetrag', value: row => row.subtotalSum, decimals: 2 },
      { header: 'Steuerbetrag', value: row => row.taxSum, decimals: 2 },
      { header: 'Rechnungsvolumen brutto', value: row => row.totalSum, decimals: 2 },
      { header: 'Zahlungseingang aus Rechnungen', value: row => row.paidSum, decimals: 2 },
      { header: 'Überfällig', value: row => row.overdueSum, decimals: 2 },
      { header: 'Einnahmen ohne Rechnung', value: row => row.otherIncomeSum || 0, decimals: 2 },
    ]);
  };

  const handleExportCustomersCsv = () => {
    if (!statistics?.topCustomers.length) return;
    downloadCsv(csvFileName(`${terminology.entity.plural}-Rechnungsvolumen-${statistics.year}`), statistics.topCustomers, [
      { header: terminology.entity.singular, value: row => row.customerName },
      { header: 'Rechnungen', value: row => row.invoiceCount },
      { header: 'Rechnungsvolumen', value: row => row.totalRevenue, decimals: 2 },
      { header: 'Durchschnitt je Rechnung', value: row => row.avgInvoiceAmount, decimals: 2 },
      { header: 'Einnahmen ohne Rechnung', value: row => row.otherIncome || 0, decimals: 2 },
    ]);
  };

  const [filters, setFilters] = useState(() => ({
    selectedYear: new Date().getFullYear(),
    startDate: yearStart(new Date().getFullYear()),
    endDate: yearEnd(new Date().getFullYear()),
    selectedCustomer: '',
  }));
  const { selectedYear, startDate, endDate, selectedCustomer } = filters;
  const setStartDate = (value: string) => setFilters(current => ({ ...current, startDate: value }));
  const setEndDate = (value: string) => setFilters(current => ({ ...current, endDate: value }));
  const setSelectedCustomer = (value: string) => setFilters(current => ({ ...current, selectedCustomer: value }));
  const setSelectedYear = (year: number) => setFilters(current => changeReportingYear(current, year));
  const [generatingPDF, setGeneratingPDF] = useState(false);
  const [pdfError, setError] = useState('');
  const [dismissedError, setDismissedError] = useState<unknown>(null);

  const requestJournal = useCallback(() => apiService.getInvoiceJournal({
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    customerId: selectedCustomer || undefined,
  }), [endDate, selectedCustomer, startDate]);
  const requestStatistics = useCallback(() => apiService.getReportingStatistics(selectedYear), [selectedYear]);
  const requestEuer = useCallback(() => apiService.getEuerEntries(selectedYear), [selectedYear]);
  const journal = useReportingQuery<InvoiceJournalResponse>(JSON.stringify([workspaceKey, startDate, endDate, selectedCustomer]), requestJournal);
  const statisticsQuery = useReportingQuery<ReportingStatistics>(JSON.stringify([workspaceKey, selectedYear]), requestStatistics);
  const euer = useReportingQuery<EuerEntry[]>(JSON.stringify([workspaceKey, selectedYear]), requestEuer);
  const journalData = journal.data;
  const journalLoading = journal.loading;
  const statistics = statisticsQuery.data;
  const statisticsLoading = statisticsQuery.loading;
  const euerEntries = euer.data || EMPTY_EUER_ENTRIES;
  const loadJournalData = journal.reload;
  const loadStatistics = statisticsQuery.reload;
  const queryError = journal.error || statisticsQuery.error || euer.error;
  const error = pdfError || (queryError && queryError !== dismissedError
    ? journal.error ? 'Fehler beim Laden des Rechnungsjournals'
      : statisticsQuery.error ? 'Fehler beim Laden der Statistiken'
        : 'Fehler beim Laden der EÜR-Auswertung'
    : '');

  const handleGeneratePDF = async () => {
    setGeneratingPDF(true);
    try {
      let title = 'Rechnungsjournal';
      if (startDate && endDate) {
        title += ` vom ${formatDate(startDate, company?.locale || 'de-DE', company?.dateFormat)} bis ${formatDate(endDate, company?.locale || 'de-DE', company?.dateFormat)}`;
      } else if (startDate) {
        title += ` ab ${formatDate(startDate, company?.locale || 'de-DE', company?.dateFormat)}`;
      } else if (endDate) {
        title += ` bis ${formatDate(endDate, company?.locale || 'de-DE', company?.dateFormat)}`;
      }

      await apiService.generateInvoiceJournalPDF({
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        customerId: selectedCustomer || undefined,
        title
      });
    } catch (err) {
      logger.error('Error generating PDF:', err);
      setError('Fehler beim Erstellen des PDFs');
    } finally {
      setGeneratingPDF(false);
    }
  };

  const handleFilterChange = () => {
    loadJournalData();
  };

  const clearFilters = () => {
    setStartDate(yearStart(selectedYear));
    setEndDate(yearEnd(selectedYear));
    setSelectedCustomer('');
  };

  const setTimePreset = (preset: string) => {
    const today = new Date();
    let start: Date, end: Date;

    switch (preset) {
      case 'thisMonth':
        // Erster Tag des aktuellen Monats
        start = new Date(today.getFullYear(), today.getMonth(), 1);
        // Letzter Tag des aktuellen Monats
        end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        break;
      case 'lastMonth':
        // Erster Tag des letzten Monats
        start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        // Letzter Tag des letzten Monats
        end = new Date(today.getFullYear(), today.getMonth(), 0);
        break;
      case 'thisQuarter':
        {
          const currentQuarter = Math.floor(today.getMonth() / 3);
          // Erster Tag des aktuellen Quartals
          start = new Date(today.getFullYear(), currentQuarter * 3, 1);
          // Letzter Tag des aktuellen Quartals
          end = new Date(today.getFullYear(), (currentQuarter + 1) * 3, 0);
          break;
        }
      case 'thisYear':
        // 1. Januar des aktuellen Jahres
        start = new Date(today.getFullYear(), 0, 1);
        // 31. Dezember des aktuellen Jahres
        end = new Date(today.getFullYear(), 11, 31);
        break;
      case 'lastYear':
        // 1. Januar des letzten Jahres
        start = new Date(today.getFullYear() - 1, 0, 1);
        // 31. Dezember des letzten Jahres
        end = new Date(today.getFullYear() - 1, 11, 31);
        break;
      case 'last30days':
        // 30 Tage rückwirkend von heute
        start = new Date(today);
        start.setDate(today.getDate() - 30);
        end = new Date(today);
        break;
      default:
        return;
    }

    // Formatiere Datum zu YYYY-MM-DD für input[type="date"]
    const formatDate = (date: Date) => {
      return date.getFullYear() + '-' +
             String(date.getMonth() + 1).padStart(2, '0') + '-' +
             String(date.getDate()).padStart(2, '0');
    };

    setStartDate(formatDate(start));
    setEndDate(formatDate(end));

    // Automatisch filtern nach Preset-Auswahl

  };

  const getStatusColor = (status: string) => {
    switch (statusTone('invoice', status)) {
      case 'success': return 'text-green-600 bg-green-50';
      case 'danger':
      case 'dangerStrong': return 'text-red-600 bg-red-50';
      case 'warning':
      case 'warningStrong': return 'text-orange-600 bg-orange-50';
      case 'primary': return 'text-gray-500 bg-blue-50';
      default: return 'text-gray-600 bg-gray-50';
    }
  };

  const getStatusText = (status: string) => statusLabel('invoice', status);

  const incomeExpense = useMemo(() => summarizeIncomeExpense({ invoices: [], euerEntries, year: selectedYear }), [euerEntries, selectedYear]);
  const incomeCategories = useMemo(() => breakdownByCategory(euerEntries, {
    entryType: 'income', year: selectedYear, labels: euerCategoryLabels, fallbackLabel: 'Sonstige Einnahmen',
  }), [euerEntries, selectedYear]);
  const expenseCategories = useMemo(() => breakdownByCategory(euerEntries, {
    entryType: 'expense', year: selectedYear, labels: euerCategoryLabels, fallbackLabel: 'Sonstige Betriebsausgaben',
  }), [euerEntries, selectedYear]);
  const hasEuerData = incomeCategories.count > 0 || expenseCategories.count > 0;

  const handleExportMonthlyCsv = () => {
    if (!hasEuerData) return;
    downloadCsv(csvFileName(`Einnahmen-Ausgaben-${selectedYear}`), incomeExpense.points, [
      { header: 'Monat', value: row => row.label },
      { header: 'Einnahmen', value: row => row.income, decimals: 2 },
      { header: 'Ausgaben', value: row => row.expenses, decimals: 2 },
      { header: 'Überschuss', value: row => Math.round((row.income - row.expenses) * 100) / 100, decimals: 2 },
    ]);
  };

  const handleExportCategoriesCsv = () => {
    if (!hasEuerData) return;
    const rows = [
      ...incomeCategories.rows.map(row => ({ type: 'Einnahmen', ...row })),
      ...expenseCategories.rows.map(row => ({ type: 'Ausgaben', ...row })),
    ];
    downloadCsv(csvFileName(`Kategorien-${selectedYear}`), rows, [
      { header: 'Art', value: row => row.type },
      { header: 'Kategorie', value: row => row.label },
      { header: 'Betrag', value: row => row.amount, decimals: 2 },
      { header: 'Anteil in Prozent', value: row => Math.round(row.share * 1000) / 10, decimals: 1 },
      { header: 'Buchungen', value: row => row.count },
    ]);
  };

  return (
    <div className="page-root dashboard-metrics space-y-6">
      {/* Header */}
      <div className="page-header-slot">
        <PageHeader
          icon={BarChart3}
          title="Auswertungen"
          subtitle="Rechnungsjournale, Statistiken und Auswertungen"
        />
      </div>

      {/* Error Message */}
      {error && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg flex items-center">
          <AlertCircle className="h-5 w-5 text-red-500 mr-2" />
          <span className="text-red-700">{error}</span>
          <button
            onClick={() => { setError(''); setDismissedError(queryError); }}
            className="ml-auto text-red-500 hover:text-red-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Zeitraum und Aktionen: Das Jahr gilt für Kennzahlen, Diagramm, Kategorien und Kunden. Das Rechnungsjournal hat zusätzlich einen eigenen Datumsfilter. */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="reporting-year" className="block text-xs font-medium text-gray-600">Jahr</label>
            <select
              id="reporting-year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(parseInt(e.target.value))}
              className="form-input form-input-compact mt-1 h-9 w-28 rounded-lg text-sm"
            >
              {/* Zehn Jahre, damit auch übernommene Altdaten auswertbar sind. */}
              {Array.from({ length: 10 }, (_, i) => {
                const year = new Date().getFullYear() - i;
                return <option key={year} value={year}>{year}</option>;
              })}
            </select>
          </div>
          <p className="max-w-md pb-1.5 text-xs leading-5 text-gray-500">
            Kennzahlen, Diagramm, Kategorien und {terminology.entity.plural} gelten für das gewählte Jahr. Das Rechnungsjournal unten hat einen eigenen Datumsfilter.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportStatisticsCsv}
            disabled={statisticsLoading || !statistics?.monthlyRevenue.length}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Rechnungsvolumen und Zahlungseingänge je Monat als CSV (Semikolon getrennt, für Excel und Steuerberatung)"
          >
            <Table2 className="h-4 w-4" />
            <span>Rechnungen je Monat (CSV)</span>
          </button>
          <button
            type="button"
            onClick={() => { loadStatistics(); euer.reload(); }}
            disabled={statisticsLoading || euer.loading}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-gray-300 bg-white text-gray-600 transition-colors hover:bg-gray-50 disabled:opacity-50"
            aria-label="Auswertung neu laden"
            title="Auswertung neu laden"
          >
            <RefreshCw className={`h-4 w-4 ${statisticsLoading || euer.loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Kennzahlen */}
      <section aria-label={`Kennzahlen ${selectedYear}`} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {statisticsLoading && !statistics ? Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm" aria-hidden="true">
            <SkeletonBlock className="h-4 w-24" />
            <SkeletonBlock className="mt-3 h-7 w-32" />
          </div>
        )) : <>
          <ReportKpi icon={FileText} label={`Rechnungen ${selectedYear}`} value={formatAmount(statistics?.yearOverview?.totalAmount || 0)}
            note={`${statistics?.yearOverview?.totalInvoices || 0} ausgestellt, offene Beträge eingeschlossen`} />
          <ReportKpi icon={TrendingUp} label="Zahlungseingänge" value={formatAmount(incomeExpense.income)} tone="positive"
            note="Alle Einnahmen der EÜR nach Zahlungsdatum" />
          <ReportKpi icon={Wallet} label="Ausgaben" value={formatAmount(incomeExpense.expenses)}
            note="Alle Ausgaben der EÜR nach Zahlungsdatum" />
          <ReportKpi icon={DollarSign} label="Überschuss" value={formatAmount(incomeExpense.result)} tone={incomeExpense.result < 0 ? 'negative' : 'positive'}
            note="Einnahmen minus Ausgaben, ohne AfA" />
          <ReportKpi icon={AlertCircle} label="Überfällig" value={formatAmount(statistics?.yearOverview?.overdueAmount || 0)}
            tone={(statistics?.yearOverview?.overdueAmount || 0) > 0 ? 'negative' : undefined} note="Offene Rechnungen nach Fälligkeit" />
        </>}
      </section>

      {/* Einnahmen und Ausgaben je Monat */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm lg:p-6" aria-labelledby="reporting-chart-title">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-primary-custom" />
            <div className="min-w-0">
              <h2 id="reporting-chart-title" className="text-lg font-semibold text-gray-900">Einnahmen und Ausgaben pro Monat {selectedYear}</h2>
              <p className="mt-1 text-xs text-gray-500">Erfasste Zahlungen aus der EÜR (brutto). Die Monate folgen dem tatsächlichen Zahlungsdatum, Teilzahlungen zählen einzeln.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleExportMonthlyCsv}
            disabled={!hasEuerData}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Als CSV herunterladen (Semikolon getrennt, für Excel und Steuerberatung)"
          >
            <Table2 className="h-4 w-4" />
            <span>CSV</span>
          </button>
        </div>
        {(statistics?.yearOverview?.incompletePaidInvoiceCount || 0) > 0 && <p role="note" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
          Bei {statistics?.yearOverview?.incompletePaidInvoiceCount} als bezahlt {statistics?.yearOverview?.incompletePaidInvoiceCount === 1 ? 'markierter Rechnung fehlen' : 'markierten Rechnungen fehlen'} vollständige Zahlungseinträge. Bereits erfasste Zahlungen zählen, der Rest erscheint erst nach der Buchung.
        </p>}
        {euer.loading && !euer.data ? (
          <div role="status" aria-live="polite" className="space-y-2">
            <span className="sr-only">Auswertung wird geladen …</span>
            <SkeletonBlock className="h-44 w-full" />
          </div>
        ) : hasEuerData ? (
          <>
            <IncomeExpenseChart points={incomeExpense.points} formatValue={formatAmount}
              ariaLabel={`Einnahmen und Ausgaben ${selectedYear}: Einnahmen ${formatAmount(incomeExpense.income)}, Ausgaben ${formatAmount(incomeExpense.expenses)}`} />
            <details className="group mt-4 border-t border-gray-200 pt-3">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-gray-700 [&::-webkit-details-marker]:hidden">
                Monatswerte als Tabelle
                <ChevronDown className="h-4 w-4 shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="mt-3 hidden overflow-x-auto tablet:block">
                <table className="w-full min-w-[520px]">
                  <thead className="bg-gray-50">
                    <tr>
                      <th scope="col" className="table-head px-4 py-2.5 text-left text-gray-500">Monat</th>
                      <th scope="col" className="table-head px-4 py-2.5 text-right text-gray-500">Einnahmen</th>
                      <th scope="col" className="table-head px-4 py-2.5 text-right text-gray-500">Ausgaben</th>
                      <th scope="col" className="table-head px-4 py-2.5 text-right text-gray-500">Überschuss</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {incomeExpense.points.map(point => (
                      <tr key={point.key}>
                        <th scope="row" className="px-4 py-2 text-left text-sm font-normal text-gray-700">{point.label}</th>
                        <td className="px-4 py-2 text-right text-sm tabular-nums text-gray-900">{formatAmount(point.income)}</td>
                        <td className="px-4 py-2 text-right text-sm tabular-nums text-gray-900">{formatAmount(point.expenses)}</td>
                        <td className={`px-4 py-2 text-right text-sm font-medium tabular-nums ${point.income - point.expenses < 0 ? 'text-red-600' : 'text-gray-900'}`}>{formatAmount(point.income - point.expenses)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 divide-y divide-gray-100 tablet:hidden">
                {incomeExpense.points.map(point => (
                  <div key={point.key} className="flex items-start justify-between gap-3 py-2.5">
                    <span className="text-sm text-gray-700">{point.label}</span>
                    <span className="text-right text-xs tabular-nums text-gray-600">
                      <span className="block">Einnahmen {formatAmount(point.income)}</span>
                      <span className="block">Ausgaben {formatAmount(point.expenses)}</span>
                    </span>
                  </div>
                ))}
              </div>
            </details>
          </>
        ) : (
          <div className="py-6 text-center text-gray-500">
            <BarChart3 className="mx-auto mb-2 h-12 w-12 opacity-50" />
            <p>Noch keine Buchungen in {selectedYear}</p>
            {onNavigate && <button type="button" onClick={() => onNavigate('euer')} className="action-button mx-auto mt-3">EÜR öffnen</button>}
          </div>
        )}
        <p className="mt-4 text-xs text-gray-500">Die EÜR ist eine vorbereitende Arbeitsunterlage. Zahlungseingänge und Teilzahlungen sollten geprüft werden.</p>
      </section>

      {/* Kategorien */}
      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm lg:p-6" aria-labelledby="reporting-categories-title">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <PieChart className="mt-0.5 h-5 w-5 shrink-0 text-primary-custom" />
            <div className="min-w-0">
              <h2 id="reporting-categories-title" className="text-lg font-semibold text-gray-900">Kategorien {selectedYear}</h2>
              <p className="mt-1 text-xs text-gray-500">Einnahmen und Ausgaben nach EÜR-Kategorie mit Anteil am Gesamtbetrag. Zahlungen auf Rechnungen zählen als Betriebseinnahmen.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleExportCategoriesCsv}
            disabled={!hasEuerData}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Als CSV herunterladen (Semikolon getrennt, für Excel und Steuerberatung)"
          >
            <Table2 className="h-4 w-4" />
            <span>CSV</span>
          </button>
        </div>
        {hasEuerData ? (
          <div className="grid gap-8 lg:grid-cols-2">
            <div>
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold text-gray-900">Einnahmen</h3>
                <span className="text-sm font-medium tabular-nums text-gray-900">{formatAmount(incomeCategories.total)}</span>
              </div>
              {incomeCategories.rows.length
                ? <CategoryBreakdownList rows={incomeCategories.rows} formatValue={formatAmount} tone="income" ariaLabel={`Einnahmen ${selectedYear} nach Kategorie`} />
                : <p className="text-sm text-gray-500">Keine Einnahmen in {selectedYear}.</p>}
            </div>
            <div>
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold text-gray-900">Ausgaben</h3>
                <span className="text-sm font-medium tabular-nums text-gray-900">{formatAmount(expenseCategories.total)}</span>
              </div>
              {expenseCategories.rows.length
                ? <CategoryBreakdownList rows={expenseCategories.rows} formatValue={formatAmount} tone="expense" ariaLabel={`Ausgaben ${selectedYear} nach Kategorie`} />
                : <p className="text-sm text-gray-500">Keine Ausgaben in {selectedYear}.</p>}
            </div>
          </div>
        ) : (
          <div className="py-6 text-center text-gray-500">
            <PieChart className="mx-auto mb-2 h-12 w-12 opacity-50" />
            <p>Noch keine Buchungen in {selectedYear}</p>
          </div>
        )}
      </section>

      {/* Top Customers */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 lg:p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center">
            <Users className="h-5 w-5 text-primary-custom mr-2 shrink-0" />
            <h2 className="min-w-0 truncate text-lg font-semibold text-gray-900" title={`Top ${terminology.entity.plural} nach Rechnungsvolumen ${selectedYear}`}>Top {terminology.entity.plural} nach Rechnungsvolumen {selectedYear}</h2>
          </div>
          <button
            type="button"
            onClick={handleExportCustomersCsv}
            disabled={!statistics?.topCustomers.length}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Als CSV herunterladen (Semikolon getrennt, für Excel und Steuerberatung)"
          >
            <Table2 className="h-4 w-4" />
            <span>CSV</span>
          </button>
        </div>

        {statistics?.topCustomers.length ? (
          <div className="space-y-3">
            {statistics.topCustomers.slice(0, 5).map((customer: CustomerStats, index) => (
              <div key={customer.customerId} className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div className="flex items-center justify-center w-6 h-6 bg-primary-custom text-white rounded-full text-xs font-semibold tabular-nums">
                    {index + 1}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-900">{customer.customerName}</p>
                    <p className="text-xs text-gray-500">
                      {customer.invoiceCount > 0 && `${customer.invoiceCount} Rechnung${customer.invoiceCount !== 1 ? 'en' : ''}`}
                      {customer.invoiceCount > 0 && (customer.otherIncome || 0) > 0 && ' · '}
                      {(customer.otherIncome || 0) > 0 && `${formatAmount(customer.otherIncome || 0)} ohne Rechnung`}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-medium text-gray-900">
                    {formatAmount(customer.totalRevenue)}
                  </p>
                  {customer.invoiceCount > 0 && (
                    <p className="text-xs text-gray-500">
                      Ø {formatAmount(customer.avgInvoiceAmount)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-8 text-gray-500">
            <Users className="h-12 w-12 mx-auto mb-2 opacity-50" />
            <p>Keine {terminology.entity.dataLabel} verfügbar</p>
          </div>
        )}
      </div>

      {/* Invoice Journal Section */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200">
        <div className="p-4 lg:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center">
              <FileText className="h-5 w-5 shrink-0 text-primary-custom mr-2" />
              <h2 className="min-w-0 truncate text-lg font-semibold text-gray-900">Rechnungsjournal</h2>
            </div>
            <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleExportJournalCsv}
              disabled={journalLoading || !journalData?.invoices.length}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              title="Als CSV herunterladen (Semikolon getrennt, für Excel und Steuerberatung)"
            >
              <Table2 className="h-4 w-4" />
              <span>CSV</span>
            </button>
            <button
              onClick={handleGeneratePDF}
              disabled={generatingPDF || journalLoading || !journalData}
              className="btn-primary inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-sm text-white transition-colors hover:brightness-90 disabled:opacity-50"
            >
              {generatingPDF ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>{generatingPDF ? 'Erstelle PDF...' : 'PDF Export'}</span>
            </button>
            </div>
          </div>

          {/* Filter Section */}
          <div className="mb-6 p-4 bg-gray-50 rounded-lg">
            <h3 className="text-sm font-medium text-gray-700 mb-3 flex items-center">
              <Filter className="h-4 w-4 mr-1" />
              Filter
            </h3>

            {/* Preset Filter Buttons */}
            <div className="mb-4">
              <label className="block text-xs font-medium text-gray-700 mb-2">
                Schnellfilter
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setTimePreset('thisMonth')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Dieser Mona
                </button>
                <button
                  onClick={() => setTimePreset('lastMonth')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Letzter Mona
                </button>
                <button
                  onClick={() => setTimePreset('thisQuarter')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Dieses Quartal
                </button>
                <button
                  onClick={() => setTimePreset('thisYear')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Dieses Jahr
                </button>
                <button
                  onClick={() => setTimePreset('lastYear')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Letztes Jahr
                </button>
                <button
                  onClick={() => setTimePreset('last30days')}
                  className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                >
                  Letzte 30 Tage
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Von Datum
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="form-input form-input-compact text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Bis Datum
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="form-input form-input-compact text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  {terminology.entity.singular}
                </label>
                <select
                  value={selectedCustomer}
                  onChange={(e) => setSelectedCustomer(e.target.value)}
                  className="form-input form-input-compact text-sm"
                >
                  <option value="">Alle {terminology.entity.plural}</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex space-x-2">
              <button
                onClick={handleFilterChange}
                disabled={journalLoading}
                className="btn-secondary h-9 text-gray-700 px-3 py-2 rounded-lg hover:bg-gray-200 transition-colors flex items-center space-x-2"
              >
                {journalLoading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Filter className="h-4 w-4" />
                )}
                <span>Filter anwenden</span>
              </button>
              <button
                onClick={clearFilters}
                className="h-9 rounded-lg text-gray-500 hover:text-gray-700 px-2 py-2 text-sm"
              >
                Filter zurücksetzen
              </button>
            </div>
          </div>

          {/* Summary */}
          {journalData?.summary && (
            <div className="mb-4 p-4 bg-gray-50 rounded-lg">
              <h3 className="text-sm font-medium text-gray-900 mb-2">Zusammenfassung</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                <div className="text-center">
                  <div className="text-2xl font-semibold tabular-nums text-gray-900">{journalData.summary.totalInvoices}</div>
                  <div className="text-gray-500">Rechnungen</div>
                </div>
                <div className="text-center">
                  <div className="text-2xl font-semibold tabular-nums text-gray-900">
                    {formatAmount(journalData.summary.subtotalSum)}
                  </div>
                  <div className="text-gray-500">Nettosumme</div>
                </div>
                <div className="text-center">
                  <div className="text-2xl font-semibold tabular-nums text-gray-900">
                    {formatAmount(journalData.summary.totalAmount)}
                  </div>
                  <div className="text-gray-500">Bruttosumme</div>
                </div>
              </div>
              {journalData.dateRange.startDate && journalData.dateRange.endDate && (
                <div className="mt-3 text-center text-xs text-gray-500">
                  Zeitraum: {formatDate(journalData.dateRange.startDate, company?.locale || 'de-DE', company?.dateFormat)} - {formatDate(journalData.dateRange.endDate, company?.locale || 'de-DE', company?.dateFormat)}
                </div>
              )}
            </div>
          )}

          {/* Journal Table */}
          {journalLoading ? (
            <TableSkeleton rows={6} columns={4} label="Rechnungsjournal wird geladen …" />
          ) : journalData?.invoices.length ? (
            <>
            {/* Datum steht unter der Rechnungsnummer: Die Karte ist oft schmal,
                die Tabelle soll trotzdem ohne Querscrollen auskommen. */}
            <div className="hidden w-full min-w-0 max-w-full overflow-hidden tablet:block">
              <table className="w-full table-fixed">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="w-32 whitespace-nowrap py-3 px-2 text-left font-medium text-gray-700">Rechnung</th>
                    <th className="whitespace-nowrap py-3 px-2 text-left font-medium text-gray-700">{terminology.entity.singular}</th>
                    <th className="w-28 whitespace-nowrap py-3 px-2 text-right font-medium text-gray-700">Betrag</th>
                    <th className="w-24 whitespace-nowrap py-3 px-2 text-center font-medium text-gray-700">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {journalData.invoices.map((invoice: InvoiceJournalEntry) => (
                    <tr key={invoice.id} className="group hover:bg-gray-50">
                      <td className="py-3 px-2 text-xs">
                        <span className="block truncate font-mono" title={invoice.invoiceNumber}>{invoice.invoiceNumber || 'N/A'}</span>
                        <span className="block text-gray-500">
                          {invoice.issueDate ? formatDate(invoice.issueDate, company?.locale || 'de-DE', company?.dateFormat) : 'N/A'}
                        </span>
                      </td>
                      <td className="max-w-0 py-3 px-2 text-xs">
                        <span className="block truncate" title={invoice.customerName}>{invoice.customerName || 'N/A'}</span>
                      </td>
                      <td className="whitespace-nowrap py-3 px-2 text-xs text-right font-medium">
                        {formatAmount(invoice.total || 0)}
                      </td>
                      <td className="py-3 px-2 text-center">
                        <span className={`inline-block max-w-full truncate px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(invoice.status)}`}>
                          {getStatusText(invoice.status)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="divide-y divide-gray-100 tablet:hidden">
              {journalData.invoices.map((invoice: InvoiceJournalEntry) => (
                <div key={invoice.id} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-sm text-gray-900">{invoice.invoiceNumber || 'N/A'}</p>
                      <p className="truncate text-sm text-gray-600">{invoice.customerName || 'N/A'}</p>
                    </div>
                    <span className="shrink-0 text-sm font-semibold text-gray-900">
                      {formatAmount(invoice.total || 0)}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3 text-xs text-gray-500">
                    <span>{invoice.issueDate ? formatDate(invoice.issueDate, company?.locale || 'de-DE', company?.dateFormat) : 'N/A'}</span>
                    <span className={`inline-block rounded-full px-2 py-1 font-medium ${getStatusColor(invoice.status)}`}>
                      {getStatusText(invoice.status)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            </>
          ) : (
            <div className="text-center py-8 text-gray-500">
              <FileText className="h-12 w-12 mx-auto mb-2 opacity-50" />
              <p>Keine Rechnungen für den ausgewählten Zeitraum</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
