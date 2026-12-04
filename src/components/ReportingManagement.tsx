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
  Table2
} from 'lucide-react';
import { PageHeader } from './PageHeader';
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
      case 'primary': return 'text-blue-600 bg-blue-50';
      default: return 'text-gray-600 bg-gray-50';
    }
  };

  const getStatusText = (status: string) => statusLabel('invoice', status);

  const monthNames = [
    'Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun',
    'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'
  ];

  const euerRows = useMemo(() => {
    const manual = euerEntries.filter(entry => entry.status !== 'voided'
      && Number(entry.euerYear ?? String(entry.entryDate).slice(0, 4)) === selectedYear).map(entry => ({
      entryType: entry.entryType,
      date: String(entry.entryDate).slice(0, 10),
      description: entry.description,
      amount: Number(entry.amount || 0),
    }));
    return manual;
  }, [euerEntries, selectedYear]);

  const euerSummary = useMemo(() => {
    const income = euerRows.filter(row => row.entryType === 'income').reduce((sum, row) => sum + row.amount, 0);
    const expenses = euerRows.filter(row => row.entryType === 'expense').reduce((sum, row) => sum + row.amount, 0);
    return { income, expenses, profit: income - expenses };
  }, [euerRows]);

  const euerMonthly = useMemo(() => Array.from({ length: 12 }, (_, month) => {
    const rows = euerRows.filter(row => new Date(`${row.date}T00:00:00`).getMonth() === month);
    const income = rows.filter(row => row.entryType === 'income').reduce((sum, row) => sum + row.amount, 0);
    const expenses = rows.filter(row => row.entryType === 'expense').reduce((sum, row) => sum + row.amount, 0);
    return { month, income, expenses, profit: income - expenses };
  }), [euerRows]);

  return (
    <div className="page-root space-y-8">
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

      {/* Statistics Cards */}
      {statistics && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex items-center">
              <div className="flex items-center justify-center w-10 h-10 bg-blue-100 rounded-lg">
                <FileText className="h-5 w-5 text-blue-600" />
              </div>
              <div className="ml-3">
                <p className="text-sm font-medium text-gray-500">Rechnungen {selectedYear}</p>
                <p className="text-2xl font-semibold tabular-nums text-gray-900">
                  {statistics.yearOverview?.totalInvoices || 0}
                </p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex items-center">
              <div className="flex items-center justify-center w-10 h-10 bg-green-100 rounded-lg">
                <DollarSign className="h-5 w-5 text-green-600" />
              </div>
              <div className="ml-3">
                <p className="text-sm font-medium text-gray-500">Rechnungsvolumen</p>
                <p className="text-2xl font-semibold tabular-nums text-gray-900">
                  {formatAmount(statistics.yearOverview?.totalAmount || 0)}
                </p>
                <p className="text-xs text-gray-500">Ausgestellte Rechnungen, offene Beträge eingeschlossen</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex items-center">
              <div className="flex items-center justify-center w-10 h-10 bg-green-100 rounded-lg">
                <TrendingUp className="h-5 w-5 text-green-600" />
              </div>
              <div className="ml-3">
                <p className="text-sm font-medium text-gray-500">Zahlungseingänge</p>
                <p className="text-2xl font-semibold tabular-nums text-green-600">
                  {formatAmount((statistics.yearOverview?.paidAmount || 0) + (statistics.yearOverview?.otherIncome || 0))}
                </p>
                <p className="text-xs text-gray-500">Rechnungen: {formatAmount(statistics.yearOverview?.paidAmount || 0)}</p>
                <p className="text-xs text-gray-500">Ohne Rechnung: {formatAmount(statistics.yearOverview?.otherIncome || 0)}</p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex items-center">
              <div className="flex items-center justify-center w-10 h-10 bg-red-100 rounded-lg">
                <AlertCircle className="h-5 w-5 text-red-600" />
              </div>
              <div className="ml-3">
                <p className="text-sm font-medium text-gray-500">Überfällig</p>
                <p className="text-2xl font-semibold tabular-nums text-red-600">
                  {formatAmount(statistics.yearOverview?.overdueAmount || 0)}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Two Column Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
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
                    Dieser Monat
                  </button>
                  <button
                    onClick={() => setTimePreset('lastMonth')}
                    className="px-3 py-1 text-xs bg-white border border-gray-300 rounded-full hover:bg-gray-50 transition-colors"
                  >
                    Letzter Monat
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
              <div className="mb-4 p-4 bg-blue-50 rounded-lg">
                <h3 className="text-sm font-medium text-blue-900 mb-2">Zusammenfassung</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                  <div className="text-center">
                    <div className="text-2xl font-semibold tabular-nums text-blue-700">{journalData.summary.totalInvoices}</div>
                    <div className="text-blue-600">Rechnungen</div>
                  </div>
                  <div className="text-center">
                    <div className="text-2xl font-semibold tabular-nums text-blue-700">
                      {formatAmount(journalData.summary.subtotalSum)}
                    </div>
                    <div className="text-blue-600">Nettosumme</div>
                  </div>
                  <div className="text-center">
                    <div className="text-2xl font-semibold tabular-nums text-blue-700">
                      {formatAmount(journalData.summary.totalAmount)}
                    </div>
                    <div className="text-blue-600">Bruttosumme</div>
                  </div>
                </div>
                {journalData.dateRange.startDate && journalData.dateRange.endDate && (
                  <div className="mt-3 text-center text-xs text-blue-600">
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

        {/* Statistics Section */}
        <div className="space-y-6">
          {/* Year Selector & Monthly Revenue Chart */}
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 lg:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex min-w-0 items-center">
                <BarChart3 className="h-5 w-5 text-primary-custom mr-2" />
                <div>
                  <h2 className="text-lg font-semibold text-gray-900">Zahlungseingänge pro Monat</h2>
                  <p className="mt-1 text-xs text-gray-500">Erfasste Zahlungen nach EÜR-Jahr; die Monate folgen dem tatsächlichen Zahlungsdatum.</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <select
                  value={selectedYear}
                  onChange={(e) => {
                    setSelectedYear(parseInt(e.target.value));
                  }}
                  className="form-input form-input-compact h-9 rounded-lg text-sm"
                >
                  {/* Zehn Jahre, damit auch übernommene Altdaten auswertbar sind. */}
                  {Array.from({ length: 10 }, (_, i) => {
                    const year = new Date().getFullYear() - i;
                    return (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    );
                  })}
                </select>
                <button
                type="button"
                onClick={handleExportStatisticsCsv}
                disabled={statisticsLoading || !statistics?.monthlyRevenue.length}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                title="Als CSV herunterladen (Semikolon getrennt, für Excel und Steuerberatung)"
              >
                <Table2 className="h-4 w-4" />
                <span>CSV</span>
              </button>
                <button
                  onClick={loadStatistics}
                  disabled={statisticsLoading}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-primary-custom hover:text-primary-custom/80"
                  aria-label="Statistik neu laden"
                  title="Statistik neu laden"
                >
                  <RefreshCw className={`h-4 w-4 ${statisticsLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {statisticsLoading ? (
              <div role="status" aria-live="polite" className="space-y-2">
                <span className="sr-only">Statistik wird geladen …</span>
                {Array.from({ length: 12 }, (_, index) => (
                  <div key={index} aria-hidden="true" className="flex items-center space-x-2">
                    <SkeletonBlock className="h-3 w-8" />
                    <SkeletonBlock className="h-4 flex-1 rounded-full" />
                  </div>
                ))}
              </div>
            ) : statistics?.monthlyRevenue ? (
              <div>
                {(statistics.yearOverview?.incompletePaidInvoiceCount || 0) > 0 && <p role="note" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                  Bei {statistics.yearOverview?.incompletePaidInvoiceCount} als bezahlt {statistics.yearOverview?.incompletePaidInvoiceCount === 1 ? 'markierter Rechnung fehlen' : 'markierten Rechnungen fehlen'} vollständige Zahlungseinträge. Bereits erfasste Teilzahlungen sind enthalten. <button type="button" onClick={() => onNavigate?.('euer')} className="font-semibold underline underline-offset-2">Fehlenden Zahlungseingang nachtragen</button>.
                </p>}
                {/* Simple bar chart visualization */}
                <div className="space-y-2">
                  {Array.from({ length: 12 }, (_, i) => {
                    const monthData = statistics.monthlyRevenue.find(m => m.month === i + 1);
                    const monthTotal = (item?: typeof monthData) => (item?.paidSum || 0) + (item?.otherIncomeSum || 0);
                    const maxValue = Math.max(...statistics.monthlyRevenue.map(m => monthTotal(m)));
                    const percentage = maxValue > 0 ? (monthTotal(monthData) / maxValue) * 100 : 0;
                    
                    return (
                      <div key={i} className="flex items-center space-x-2">
                        <div className="w-8 text-xs text-gray-600">
                          {monthNames[i]}
                        </div>
                        <div className="flex-1 bg-gray-200 rounded-full h-4 relative">
                          <div
                            className="chart-bar-grow h-4 rounded-full bg-[var(--primary-color)] transition-colors duration-500"
                            style={{ ['--chart-index' as string]: i, width: `${percentage}%` }}
                          ></div>
                          {monthData && (
                            <span className="absolute right-2 top-0 h-4 flex items-center text-xs text-white font-medium">
                              {formatAmount(monthTotal(monthData))}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="text-center py-8 text-gray-500">
                <BarChart3 className="h-12 w-12 mx-auto mb-2 opacity-50" />
                <p>Keine Daten für {selectedYear} verfügbar</p>
              </div>
            )}
          </div>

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
        </div>
      </div>

      <section className="rounded-xl border border-gray-100 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-lg font-semibold text-gray-900">EÜR-Auswertung {selectedYear}</h2><p className="mt-1 text-sm text-gray-500">Einnahmen, Ausgaben und Überschuss aus dem EÜR-Journal an einem Ort.</p></div>
          <button type="button" onClick={() => onNavigate?.('euer')} className="action-button flex items-center gap-2">EÜR öffnen <TrendingUp className="h-4 w-4" /></button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-emerald-50 p-3"><p className="text-xs text-emerald-700">Einnahmen</p><p className="mt-1 font-semibold text-emerald-900">{formatAmount(euerSummary.income)}</p></div><div className="rounded-lg bg-rose-50 p-3"><p className="text-xs text-rose-700">Ausgaben</p><p className="mt-1 font-semibold text-rose-900">{formatAmount(euerSummary.expenses)}</p></div><div className="rounded-lg bg-blue-50 p-3"><p className="text-xs text-blue-700">Überschuss</p><p className="mt-1 font-semibold text-blue-900">{formatAmount(euerSummary.profit)}</p></div></div>
        <div className="mt-5 hidden overflow-x-auto tablet:block"><table className="w-full min-w-[680px]"><thead className="bg-gray-50"><tr><th className="px-4 py-3 text-left table-head text-gray-500">Monat</th><th className="px-4 py-3 text-right table-head text-gray-500">Einnahmen</th><th className="px-4 py-3 text-right table-head text-gray-500">Ausgaben</th><th className="px-4 py-3 text-right table-head text-gray-500">Überschuss</th></tr></thead><tbody className="divide-y divide-gray-200 bg-white">{euerMonthly.map(item => <tr key={item.month} className="hover:bg-gray-50"><td className="px-4 py-3 font-medium text-gray-900">{monthNames[item.month]}</td><td className="px-4 py-3 text-right text-emerald-700">{formatAmount(item.income)}</td><td className="px-4 py-3 text-right text-rose-700">{formatAmount(item.expenses)}</td><td className="px-4 py-3 text-right font-medium text-gray-900">{formatAmount(item.profit)}</td></tr>)}</tbody></table></div>
        <div className="divide-y divide-gray-100 tablet:hidden">{euerMonthly.map(item => <article key={item.month} className="py-4 first:pt-0 last:pb-0"><div className="flex items-center justify-between gap-3"><span className="font-medium text-gray-900">{monthNames[item.month]}</span><span className="font-semibold text-gray-900">{formatAmount(item.profit)}</span></div><div className="mt-3 grid grid-cols-2 gap-3 text-sm"><div><p className="text-xs text-gray-500">Einnahmen</p><p className="mt-1 text-emerald-700">{formatAmount(item.income)}</p></div><div><p className="text-xs text-gray-500">Ausgaben</p><p className="mt-1 text-rose-700">{formatAmount(item.expenses)}</p></div></div></article>)}</div>
        <p className="mt-4 text-xs text-gray-500">Die EÜR-Auswertung ist eine vorbereitende Arbeitsunterlage. Zahlungseingangsdaten und Teilzahlungen sollten geprüft werden.</p>
      </section>
    </div>
  );
}
