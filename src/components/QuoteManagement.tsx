import { useState, useEffect, useMemo } from 'react';
import logger from '../utils/logger';
import { Plus, Edit, Trash2, Download, FileText, Send, Check, Eye, FileCheck, X, CheckCircle, Upload, Briefcase } from 'lucide-react';
import { useCustomers } from '../context/CustomerContext';
import { useInvoices } from '../context/InvoiceContext';
import { useJobs } from '../context/JobContext';
import { useCompany } from '../context/CompanyContext';
import { Quote } from '../types';
import { ConfirmationModal } from './ConfirmationModal';
import { EmailSendModal } from './EmailSendModal';
import { apiService } from '../services/api';
import { formatCurrency, formatDate } from '../utils/formatters';
import { generateQuotePDF, downloadBlob } from '../utils/pdfLazy';
import { DocumentPreview } from './DocumentPreview';
import { createQuoteAttachmentPreviewDocuments } from '../utils/previewDocuments';
import type { PreviewDocument } from '../utils/previewDocuments';
import { processAttachments, AttachmentFile } from '../utils/fileUtils';
import { PageHeader } from './PageHeader';
import { FilterSelect, ResponsiveFilterBar } from './ResponsiveFilterBar';
import { usePageSearch } from '../context/PageSearchContext';
import { ActionMenu, ActionMenuItem } from './ActionMenu';
import { BulkSelectionHeader } from './BulkSelectionHeader';
import { formatCountLabel, getTerminology } from '../utils/terminology';
import { ImportWizard } from './ImportWizard';
import { useElementWidth } from '../hooks/useElementWidth';
import { ACTION_MENU_COLUMN_WIDTH, listTableLayout } from '../utils/tableLayout';
import { useFeedback } from '../context/FeedbackContext';
import { actionErrorMessage } from '../utils/actionError';
import { useAuth } from '../context/AuthContext';
import { getActiveEmailRecipients } from '../utils/bulkEmailRecipients';
import { EmptyState } from './EmptyState';
import { SortableTableHeader } from './SortableTableHeader';
import { compareTableValues, sortByTableState, type SortState } from '../utils/tableSort';
import { TableSkeleton } from './TableSkeleton';
import { statusBadgeClass, statusDotClass, statusLabel } from '../utils/statusDisplay';
import { canTransition, manualTargetsForSelection } from '../../backend/shared/stateMachines.js';
import { calendarToday } from '../../backend/shared/calendarToday.js';
import { toDateInputValue } from '../utils/invoicePeriod';

interface QuoteManagementProps {
  onNavigate?: (page: string, filter?: string, searchTerm?: string) => void;
}

/**
 * Spaltenmaße der Angebotstabelle: Auswahl 48, Datum 96, Angebotsnr. 160,
 * Gültig bis 112 und Betrag 112 Pixel. Wie bei den Rechnungen hat die Tabelle
 * keine Mindestbreite: Status und Aktionen verdichten sich, statt zu scrollen. Eine Zeile zeigt höchstens sechs
 * Icon-Aktionen (Entwurf: versenden, als versendet markieren, bearbeiten,
 * Vorschau, herunterladen, löschen).
 */
/** Feste Anzahl Aktions-Slots je Zeile; fehlende Aktionen werden als Platzhalter belegt. */
const QUOTE_MAX_INLINE_ACTIONS = 7;

// Unterhalb dieser Breite bleibt auch der Kundenname mit Menü und Statuspunkt lesbar.
const QUOTE_TABLE_MIN_WIDTH = 48 + 96 + 160 + 176 + 112 + 112 + 32 + ACTION_MENU_COLUMN_WIDTH;

const QUOTE_TABLE_LAYOUT = listTableLayout({
  baseColumnsWidth: 48 + 96 + 160 + 112 + 112,
  flexibleColumnMinWidth: 176,
  maxActions: QUOTE_MAX_INLINE_ACTIONS,
  statusLabelWidth: 128,
  statusDotWidth: 32,
});

const canInvoiceDirectly = (quote: Quote) =>
  quote.status === 'accepted' && !quote.convertedToInvoiceId && !quote.convertedToJobId;

/** Icon-Aktionen einer Zeile: Bearbeiten, Vorschau, Herunterladen, Löschen sowie Statusaktionen. */
const countQuoteInlineActions = (quote: Quote, hasJobAction: boolean) => {
  const statusActions = quote.status === 'draft' || quote.status === 'sent'
    ? 2
    : canInvoiceDirectly(quote)
      ? 1
      : 0;
  return 4 + statusActions + (hasJobAction ? 1 : 0);
};

export function QuoteManagement({ onNavigate }: QuoteManagementProps = {}) {
  const { notify } = useFeedback();
  const { can } = useAuth();
  const canWrite = can('data.write');
  const { customers } = useCustomers();
  const { refreshInvoices } = useInvoices();
  const { refreshJobEntries } = useJobs();
  const { company } = useCompany();
  const terminology = getTerminology(company.terminologyProfile);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [isLoadingQuotes, setIsLoadingQuotes] = useState(true);
  const [quoteLoadError, setQuoteLoadError] = useState<string | null>(null);
  const { query: searchTerm } = usePageSearch({ placeholder: 'Angebote suchen …' });
  const [filterStatus, setFilterStatus] = useState('all');
  const [sortState, setSortState] = useState<SortState>({ key: 'date', direction: 'desc' });
  const [selectedQuoteIds, setSelectedQuoteIds] = useState<string[]>([]);
  const [isBulkOperation, setIsBulkOperation] = useState(false);
  const [emailModal, setEmailModal] = useState<{
    isOpen: boolean;
    quote: Quote | null;
    customer: { email: string; additionalEmails?: { id: string; email: string; label?: string; isActive: boolean }[] } | null;
    isBulkMode?: boolean;
    bulkQuotes?: Quote[];
  }>({
    isOpen: false,
    quote: null,
    customer: null,
    isBulkMode: false,
    bulkQuotes: []
  });
  const [isEmailSending, setIsEmailSending] = useState(false);
  const [isExporting, setIsExporting] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [previewDocuments, setPreviewDocuments] = useState<PreviewDocument[]>([]);
  const { ref: tableRef, width: tableWidth } = useElementWidth<HTMLDivElement>();
  const showTable = tableWidth >= QUOTE_TABLE_MIN_WIDTH;
  const showInlineActions = tableWidth >= QUOTE_TABLE_LAYOUT.inlineActionsMinWidth;
  const showStatusLabel = tableWidth >= QUOTE_TABLE_LAYOUT.statusLabelMinWidth
    || (!showInlineActions && tableWidth >= QUOTE_TABLE_LAYOUT.statusLabelWithMenuMinWidth);

  // Get locale from company settings, default to 'de-DE'
  const locale = company?.locale || 'de-DE';
  
  // Modal states
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    isDestructive?: boolean;
    isGoBDWarning?: boolean;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {},
  });

  // Load quotes
  const loadQuotes = async () => {
    setIsLoadingQuotes(true);
    try {
      const loadedQuotes = await apiService.getQuotes();
      setQuotes(loadedQuotes);
      setQuoteLoadError(null);
    } catch (error) {
      logger.error('Error loading quotes:', error);
      setQuoteLoadError('Die Angebote konnten nicht geladen werden.');
    } finally {
      setIsLoadingQuotes(false);
    }
  };

  useEffect(() => {
    loadQuotes();
  }, []);

  // Check for expired quotes automatically
  useEffect(() => {
    const checkExpiredQuotes = async () => {
      if (quotes.length === 0 || !canWrite) return;
      
      const today = calendarToday(company.timeZone);
      const expiredUpdates = quotes
        .filter(quote => {
          if (quote.status !== 'sent') return false;
          const validUntil = toDateInputValue(quote.validUntil);
          return validUntil && validUntil < today;
        })
        .map(quote => quote.id);

      let updated = false;
      for (const quoteId of expiredUpdates) {
        try {
          await apiService.updateQuote(quoteId, { status: 'expired' });
          updated = true;
        } catch (error) {
          logger.error('Error updating quote to expired:', error);
        }
      }
      
      if (updated) {
        await loadQuotes();
      }
    };

    if (quotes.length > 0) {
      checkExpiredQuotes();
    }
  }, [quotes, canWrite, company.timeZone]);

  const handleSort = (key: string) => {
    setSortState(previous => previous.key === key
      ? { key, direction: previous.direction === 'asc' ? 'desc' : 'asc' }
      : { key, direction: 'asc' });
  };

  const filteredQuotes = useMemo(() => {
    const filtered = quotes.filter(quote => {
      const quoteNumber = quote.quoteNumber || '';
      const customerName = quote.customerName || '';
      const searchTermLower = searchTerm.toLowerCase();
      const matchesSearch = quoteNumber.toLowerCase().includes(searchTermLower) || customerName.toLowerCase().includes(searchTermLower);
      const matchesStatus = filterStatus === 'all' || quote.status === filterStatus;
      return matchesSearch && matchesStatus;
    });
    return sortByTableState(filtered, sortState, (quote, key) => {
      if (key === 'date') return quote.issueDate;
      if (key === 'validUntil') return quote.validUntil;
      if (key === 'amount') return quote.total;
      if (key === 'customer') return quote.customerName;
      if (key === 'status') return quote.status;
      return quote.quoteNumber;
    }, locale, (left, right) => compareTableValues(right.quoteNumber, left.quoteNumber, locale)
      || compareTableValues(right.createdAt, left.createdAt, locale));
  }, [filterStatus, locale, quotes, searchTerm, sortState]);

  const handleOpenEditor = (quote?: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    // Check if quote is accepted or billed and warn user
    if (quote && (quote.status === 'accepted' || quote.status === 'billed')) {
      const statusText = quote.status === 'billed' ? 'abgerechnet' : 'akzeptiert';
      setConfirmModal({
        isOpen: true,
        title: 'Angebot bearbeiten',
        message: `Dieses Angebot wurde bereits ${statusText}. Änderungen an ${statusText}en Angeboten sollten nur in Ausnahmefällen vorgenommen werden, da sie die GoBD-Konformität beeinträchtigen können. Möchten Sie trotzdem fortfahren?`,
        onConfirm: () => {
          if (onNavigate) {
            onNavigate('quote-editor', quote?.id);
          }
        },
        isGoBDWarning: true
      });
    } else {
      if (onNavigate) {
        onNavigate('quote-editor', quote?.id);
      }
    }
  };

  const handleDelete = async (quote: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    if (quote.status !== 'draft' || Boolean(quote.convertedToInvoiceId)) {
      setConfirmModal({
        isOpen: true,
        title: 'Angebot kann nicht gelöscht werden',
        message: 'Nur unabhängige Angebotsentwürfe können gelöscht werden. Versendete, angenommene oder bereits abgerechnete Angebote bleiben als Nachweis erhalten.',
        onConfirm: () => setConfirmModal(prev => ({ ...prev, isOpen: false })),
      });
      return;
    }
    setConfirmModal({
      isOpen: true,
      title: 'Angebot löschen',
      message: `Möchten Sie das Angebot ${quote.quoteNumber} wirklich löschen? Diese Aktion kann nicht rückgängig gemacht werden.`,
      onConfirm: async () => {
        try {
          await apiService.deleteQuote(quote.id);
          await loadQuotes();
          notify({ variant: 'success', message: `Angebot ${quote.quoteNumber} wurde gelöscht.` });
        } catch (error) {
          logger.error('Error deleting quote:', error);
          notify({ variant: 'error', message: actionErrorMessage('Das Angebot konnte nicht gelöscht werden.', error) });
        }
      },
      isDestructive: true,
    });
  };

  const handleMarkAsSent = async (quote: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }
    if (quote.status !== 'draft') return;

    try {
      await apiService.updateQuote(quote.id, { status: 'sent' });
      await loadQuotes();
      notify({ variant: 'success', message: 'Angebot wurde als versendet markiert.' });
    } catch (error) {
      logger.error('Error marking quote as sent:', error);
      notify({ variant: 'error', message: 'Das Angebot konnte nicht als versendet markiert werden.' });
    }
  };

  const handleStatusChange = async (id: string, newStatus: Quote['status']) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    try {
      await apiService.updateQuote(id, { status: newStatus });
      await loadQuotes();
      notify({ variant: 'success', message: 'Der Angebotsstatus wurde aktualisiert.' });
    } catch (error) {
      logger.error('Error updating quote status:', error);
      notify({ variant: 'error', message: actionErrorMessage('Der Angebotsstatus konnte nicht geändert werden.', error) });
    }
  };

  const jobsEnabled = Boolean(company.jobTrackingEnabled);
  const canConvertToJob = (quote: Quote) => jobsEnabled
    && (quote.status === 'sent' || quote.status === 'accepted')
    && !quote.convertedToInvoiceId && !quote.convertedToJobId;
  const canOpenJob = (quote: Quote) => jobsEnabled && Boolean(quote.convertedToJobId);
  const openJobOfQuote = (quote: Quote) => onNavigate?.('jobs', 'open', quote.convertedToJobNumber);

  const handleConvertToJob = (quote: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }
    const work = terminology.work.singular;
    setConfirmModal({
      isOpen: true,
      title: `Angebot in ${work} umwandeln`,
      message: `Möchten Sie das Angebot ${quote.quoteNumber} in „${work}“ umwandeln? Kunde und Positionen werden übernommen. Das Angebot bleibt erhalten${quote.status === 'sent' ? ' und gilt danach als akzeptiert' : ''}.`,
      onConfirm: async () => {
        try {
          const { job } = await apiService.convertQuoteToJob(quote.id);
          await loadQuotes();
          // Der Auftragskontext kennt den neuen Auftrag noch nicht; ohne Neuladen zeigt die Liste „Keine Aufträge gefunden“.
          try {
            await refreshJobEntries();
          } catch (refreshError) {
            logger.error('Error refreshing jobs after quote conversion:', refreshError);
          }
          notify({ variant: 'success', message: `${work} ${job.jobNumber} wurde aus Angebot ${quote.quoteNumber} erstellt.` });
          onNavigate?.('jobs', 'open', job.jobNumber);
        } catch (error) {
          logger.error('Error converting quote to job:', error);
          await loadQuotes();
          notify({ variant: 'error', message: actionErrorMessage(`Das Angebot konnte nicht in „${work}“ umgewandelt werden.`, error) });
        }
      },
    });
  };

  const handleConvertToInvoice = async (quote: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    if (quote.status !== 'accepted') {
      notify({ variant: 'warning', message: 'Nur akzeptierte Angebote können in Rechnungen umgewandelt werden.' });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Angebot in Rechnung umwandeln',
      message: `Möchten Sie das Angebot ${quote.quoteNumber} in eine Rechnung umwandeln?`,
      onConfirm: async () => {
        try {
          await apiService.convertQuoteToInvoice(quote.id);
          await loadQuotes();
          await refreshInvoices(); // Refresh invoices list
          notify({ variant: 'success', message: 'Angebot wurde erfolgreich in eine Rechnung umgewandelt.' });
          if (onNavigate) {
            onNavigate('invoices');
          }
        } catch (error) {
          logger.error('Error converting quote to invoice:', error);
          await loadQuotes();
          notify({ variant: 'error', message: actionErrorMessage('Das Angebot konnte nicht in eine Rechnung umgewandelt werden.', error) });
        }
      },
    });
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedQuoteIds(filteredQuotes.map(quote => quote.id));
    } else {
      setSelectedQuoteIds([]);
    }
  };

  const handleQuoteSelection = (quoteId: string, checked: boolean) => {
    if (checked) {
      setSelectedQuoteIds(prev => [...prev, quoteId]);
    } else {
      setSelectedQuoteIds(prev => prev.filter(id => id !== quoteId));
    }
  };

  // Bulk operations functions
  const handleBulkStatusChange = async (newStatus: Quote['status']) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    if (selectedQuoteIds.length === 0) return;
    
    // Angebote, für die der Wechsel nicht möglich ist (abgerechnet) oder die
    // den Status schon haben, bleiben unverändert und brechen den Lauf nicht ab.
    const eligibleIds = selectedQuoteIds.filter(quoteId => {
      const quote = quotes.find(item => item.id === quoteId);
      return quote && quote.status !== newStatus && canTransition('quote', quote.status, newStatus, ['manual']);
    });
    const skippedCount = selectedQuoteIds.length - eligibleIds.length;

    setIsBulkOperation(true);
    try {
      for (const quoteId of eligibleIds) {
        await apiService.updateQuote(quoteId, { status: newStatus });
      }
      await loadQuotes();
      setSelectedQuoteIds([]);
      notify({
        variant: skippedCount > 0 ? 'warning' : 'success',
        message: skippedCount > 0
          ? `${formatCountLabel(eligibleIds.length, 'Angebot', 'Angebote')} aktualisiert; ${formatCountLabel(skippedCount, 'Angebot', 'Angebote')} unverändert (abgerechnet oder bereits in diesem Status).`
          : `${formatCountLabel(eligibleIds.length, 'Angebot', 'Angebote')} erfolgreich aktualisiert.`,
      });
    } catch (error) {
      logger.error('Error updating quote statuses:', error);
      notify({ variant: 'error', message: 'Fehler beim Aktualisieren der Angebote.' });
    } finally {
      setIsBulkOperation(false);
    }
  };

  const handleBulkEmail = async () => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    if (selectedQuoteIds.length === 0) return;
    
    const selectedQuotes = quotes.filter(quote => selectedQuoteIds.includes(quote.id));
    
    // Open email modal in bulk mode for all selected quotes
    setEmailModal({
      isOpen: true,
      quote: selectedQuotes[0], // Use first quote as template
      customer: null, // Will be handled per quote
      isBulkMode: true,
      bulkQuotes: selectedQuotes
    });
  };

  const handleBulkDownload = async () => {
    if (selectedQuoteIds.length === 0) return;
    
    setIsExporting('bulk');
    try {
      for (const quoteId of selectedQuoteIds) {
        const quote = quotes.find(q => q.id === quoteId);
        if (quote) {
          const customer = customers.find(c => c.id === quote.customerId);
          if (customer) {
            const pdfBlob = await generateQuotePDF(quote, { company, customer });
            downloadBlob(pdfBlob, `${quote.quoteNumber}.pdf`);
          }
        }
      }
      notify({ variant: 'success', message: `${formatCountLabel(selectedQuoteIds.length, 'Angebot', 'Angebote')} erfolgreich heruntergeladen.` });
    } catch (error) {
      logger.error('Error downloading quotes:', error);
      notify({ variant: 'error', message: 'Fehler beim Herunterladen der Angebote.' });
    } finally {
      setIsExporting(null);
    }
  };

  const getStatusLabel = (status: string) => statusLabel('quote', status);
  const getStatusColor = (status: string) => statusBadgeClass('quote', status);
  const getStatusDotColor = (status: string) => statusDotClass('quote', status);

  // Die Statusauswahl bietet nur an, was das gemeinsame Register für
  // mindestens eines der ausgewählten Angebote als direkten Wechsel erlaubt.
  const bulkStatusTargets = manualTargetsForSelection(
    'quote',
    quotes.filter(quote => selectedQuoteIds.includes(quote.id)).map(quote => quote.status),
  ) as Quote['status'][];

  const handlePreview = (quote: Quote) => {
    // Create preview documents for the quote
    const documents = createQuoteAttachmentPreviewDocuments(quote);
    
    setPreviewDocuments(documents);
    setShowPreview(true);
  };

  const handleClosePreview = () => {
    setShowPreview(false);
    setPreviewDocuments([]);
  };

  const handlePreviewEdit = (document: PreviewDocument) => {
    if (!document.quote) return;
    handleClosePreview();
    handleOpenEditor(document.quote);
  };

  const handlePreviewReject = async (document: PreviewDocument) => {
    const quote = document.quote;
    if (!quote || quote.status !== 'sent') return;
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    try {
      await apiService.updateQuote(quote.id, { status: 'rejected' });
      await loadQuotes();
      handleClosePreview();
      notify({ variant: 'success', message: 'Angebot wurde als abgelehnt markiert.' });
    } catch (error) {
      logger.error('Error rejecting quote from preview:', error);
      notify({ variant: 'error', message: 'Das Angebot konnte nicht als abgelehnt markiert werden.' });
      throw error;
    }
  };

  const handleDownloadPDF = async (quote: Quote) => {
    setIsExporting(quote.id);
    try {
      const customer = customers.find(c => c.id === quote.customerId);
      if (!customer) {
        notify({ variant: 'error', message: `${terminology.entity.singular} nicht gefunden.` });
        setIsExporting(null);
        return;
      }

      if (!company) {
        notify({ variant: 'error', message: `${terminology.organization.dataLabel} nicht geladen.` });
        setIsExporting(null);
        return;
      }

      const pdfBlob = await generateQuotePDF(quote, {
        company,
        customer,
      });

      const filename = `${quote.quoteNumber.replace(/\//g, '-')}_${customer.name.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
      downloadBlob(pdfBlob, filename);
      
      logger.info('Quote PDF downloaded', { quoteId: quote.id, quoteNumber: quote.quoteNumber });
    } catch (error) {
      logger.error('Error generating quote PDF:', error);
      notify({ variant: 'error', message: actionErrorMessage('Fehler beim Erstellen des PDFs. Bitte versuchen Sie es erneut.', error) });
    } finally {
      setIsExporting(null);
    }
  };

  const handleSendEmail = async (quote: Quote) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    const customer = customers.find(c => c.id === quote.customerId);
    if (!customer) {
      notify({ variant: 'error', message: `${terminology.entity.singular} nicht gefunden.` });
      return;
    }

    if (getActiveEmailRecipients(customer).length === 0) {
      notify({ variant: 'warning', message: terminology.entity.emailMissingMessage });
      return;
    }

    setEmailModal({
      isOpen: true,
      quote,
      customer: {
        email: customer.email,
        additionalEmails: customer.additionalEmails
      }
    });
  };

  const handleEmailSend = async (
    _formats: ('zugferd' | 'xrechnung')[],
    customText?: string, 
    attachments?: AttachmentFile[], 
    selectedQuoteAttachmentIds?: string[], 
    selectedEmails?: string[], 
    manualEmails?: string[]
  ) => {
    if (!canWrite) {
      notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
      return;
    }

    const activeQuote = emailModal.quote;
    if (!activeQuote) return;
    if (!emailModal.isBulkMode && !emailModal.customer) return;

    setIsEmailSending(true);
    
    // Handle bulk mode
    if (emailModal.isBulkMode && emailModal.bulkQuotes) {
      setIsBulkOperation(true);
      
      try {
        let successCount = 0;
        let simulatedCount = 0;
        const deliveryWarnings: string[] = [];
        let errorCount = 0;
        let missingRecipientCount = 0;
        
        for (const quote of emailModal.bulkQuotes) {
          try {
            const customer = customers.find(c => c.id === quote.customerId);
            const emailAddresses = getActiveEmailRecipients(customer);
            if (!customer || emailAddresses.length === 0) {
              logger.warn(`No email for customer of quote ${quote.quoteNumber}`);
              missingRecipientCount++;
              continue;
            }

            // Process attachments for this quote
            const processedAttachments = attachments && attachments.length > 0 
              ? await processAttachments(attachments)
              : [];

            // Generate PDF for this quote
            const pdfBlob = await generateQuotePDF(quote, {
              company,
              customer,
            });

            const arrayBuffer = await pdfBlob.arrayBuffer();
            const uint8Array = new Uint8Array(arrayBuffer);
            const binaryString = Array.from(uint8Array, byte => String.fromCharCode(byte)).join('');
            const pdfBase64 = btoa(binaryString);

            // Send email for this quote
            const result = await apiService.sendQuoteEmail(
              quote.id,
              emailAddresses,
              customText,
              processedAttachments,
              pdfBase64
            );
            if (!result.success) {
              throw new Error(result.message || 'Der E-Mail-Versand wurde abgelehnt.');
            }

            if (result.warning) deliveryWarnings.push(`${quote.quoteNumber}: ${result.warning}`);
            if (result.simulated) simulatedCount++;
            successCount++;

            // Update quote status if it's draft
            if (quote.status === 'draft') {
              try {
                await apiService.updateQuote(quote.id, { status: 'sent' });
              } catch (error) {
                const delivery = result.simulated ? 'Der Demo-Versand wurde simuliert' : 'Die E-Mail wurde übergeben';
                deliveryWarnings.push(`${quote.quoteNumber}: ${delivery}, aber der Angebotsstatus konnte nicht auf „versendet“ gesetzt werden. Bitte vor einem erneuten Versand den Status prüfen.`);
                logger.error(`Quote ${quote.quoteNumber} was sent but its status could not be updated:`, error);
              }
            }
          } catch (error) {
            logger.error(`Error sending email for quote ${quote.quoteNumber}:`, error);
            errorCount++;
          }
        }

        await loadQuotes();
        if (successCount > 0) setSelectedQuoteIds([]);
        
        const failedCount = errorCount + missingRecipientCount;
        const failureInfo = [
          missingRecipientCount > 0 ? `${missingRecipientCount} ohne E-Mail-Adresse` : '',
          errorCount > 0 ? `${errorCount} mit Fehler` : '',
        ].filter(Boolean).join(', ');
        const deliveryInfo = [
          successCount > simulatedCount ? `${formatCountLabel(successCount - simulatedCount, 'Angebot', 'Angebote')} per E-Mail versendet` : '',
          simulatedCount > 0 ? `Demo-Versand für ${simulatedCount} ${simulatedCount === 1 ? 'Angebot' : 'Angebote'} simuliert; ${simulatedCount === 1 ? 'es wurde keine E-Mail' : 'es wurden keine E-Mails'} verschickt` : '',
        ].filter(Boolean).join('; ');
        if (successCount === 0) {
          notify({ variant: 'error', message: `Keine der ${formatCountLabel(emailModal.bulkQuotes.length, 'Angebot', 'Angebote')} konnte versendet werden${failureInfo ? ` (${failureInfo})` : ''}.` });
        } else if (failedCount > 0 || deliveryWarnings.length > 0) {
          notify({ variant: 'warning', message: [`${deliveryInfo}.${failureInfo ? ` ${failureInfo}.` : ''}`, ...deliveryWarnings].join(' ') });
        } else if (simulatedCount > 0) {
          notify({ variant: 'info', message: `${deliveryInfo}.` });
        } else {
          notify({ variant: 'success', message: `Alle ${formatCountLabel(successCount, 'Angebot', 'Angebote')} erfolgreich per E-Mail versendet.` });
        }
        
        setEmailModal({ isOpen: false, quote: null, customer: null, isBulkMode: false, bulkQuotes: [] });
        return;
      } catch (error) {
        logger.error('Bulk email error:', error);
        notify({ variant: 'error', message: 'Fehler beim Bulk-E-Mail-Versand: ' + (error as Error).message });
        return;
      } finally {
        setIsBulkOperation(false);
        setIsEmailSending(false);
      }
    }

    // Single quote mode (existing logic)
    try {
      // Collect all email addresses
      const allEmails: string[] = [];
      
      // Add selected emails
      if (selectedEmails && selectedEmails.length > 0) {
        allEmails.push(...selectedEmails);
      }
      
      // Add manual emails
      if (manualEmails && manualEmails.length > 0) {
        allEmails.push(...manualEmails.filter(email => email.trim() !== ''));
      }

      // Process additional attachments (uploaded in modal)
      const processedAttachments = attachments && attachments.length > 0
        ? await processAttachments(attachments)
        : [];

      // Add selected quote attachments to the processed attachments
      if (selectedQuoteAttachmentIds && selectedQuoteAttachmentIds.length > 0 && activeQuote.attachments) {
        const selectedQuoteAttachments = activeQuote.attachments.filter(att =>
          selectedQuoteAttachmentIds.includes(att.id)
        );
        
        for (const storedAttachment of selectedQuoteAttachments) {
          processedAttachments.push({
            name: storedAttachment.name,
            content: storedAttachment.content,
            contentType: storedAttachment.contentType
          });
        }
      }

      // Generate PDF using the same function as preview/download
      const customer = customers.find(c => c.id === activeQuote.customerId);
      if (!customer) {
        throw new Error(`${terminology.entity.singular} nicht gefunden`);
      }

      const pdfBlob = await generateQuotePDF(activeQuote, {
        company,
        customer,
      });

      // Convert blob to base64 for backend
      const arrayBuffer = await pdfBlob.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      const binaryString = Array.from(uint8Array, byte => String.fromCharCode(byte)).join('');
      const pdfBase64 = btoa(binaryString);

      const result = await apiService.sendQuoteEmail(
        activeQuote.id,
        allEmails,
        customText,
        processedAttachments,
        pdfBase64
      );
      if (!result.success) {
        throw new Error(result.message || 'Der E-Mail-Versand wurde abgelehnt.');
      }

      // Update quote status to 'sent' if it's currently 'draft'. Die E-Mail ist bereits übergeben;
      // ein Fehler beim Statuswechsel darf nicht als Versandfehler gemeldet werden.
      let statusUpdateFailed = false;
      if (activeQuote.status === 'draft') {
        try {
          await apiService.updateQuote(activeQuote.id, { status: 'sent' });
        } catch (error) {
          statusUpdateFailed = true;
          logger.error(`Quote ${activeQuote.quoteNumber} was sent but its status could not be updated:`, error);
        }
        await loadQuotes();
      }

      const totalAttachments = processedAttachments.length;
      const attachmentInfo = totalAttachments > 0
        ? ` mit ${totalAttachments} Anhang${totalAttachments > 1 ? 'en' : ''}`
        : '';

      if (statusUpdateFailed) {
        notify({ variant: 'warning', message: `Angebot ${activeQuote.quoteNumber} gesendet, Status nicht gesetzt. Der Status konnte nicht auf „versendet“ gesetzt werden. Bitte vor einem erneuten Versand prüfen.` });
      } else {
        const deliveryMessage = result.simulated
          ? result.message || 'Demo: Angebotsversand simuliert. Es wurde keine E-Mail verschickt.'
          : result.warning || `Angebot erfolgreich per E-Mail versendet!${attachmentInfo}`;
        notify({ variant: result.simulated ? 'info' : result.warning ? 'warning' : 'success', message: deliveryMessage });
      }
      setEmailModal({ isOpen: false, quote: null, customer: null });
    } catch (error) {
      logger.error('Error sending quote email:', error);
      notify({ variant: 'error', message: 'Fehler beim E-Mail-Versand: ' + (error as Error).message });
    } finally {
      setIsEmailSending(false);
    }
  };

  const handleEmailModalClose = () => {
    setEmailModal({ isOpen: false, quote: null, customer: null, isBulkMode: false, bulkQuotes: [] });
  };

  return (
    <div className="page-root space-y-8">
      {/* Header */}
      <div className="page-header-slot flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4">
        <PageHeader icon={FileCheck} title="Angebote" subtitle="Verwalten Sie Ihre Angebote">
        <button
          type="button"
          onClick={() => {
            if (!canWrite) {
              notify({ variant: 'warning', message: 'Für diese Aktion fehlt die Schreibberechtigung.' });
              return;
            }
            setShowImport(true);
          }}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-primary-custom px-3 text-primary-custom transition hover:bg-primary-light-custom sm:min-w-0 sm:px-4"
          aria-label="Importieren"
          title="Importieren"
        >
          <Upload className="h-4 w-4" />
          <span className="hidden sm:inline">Importieren</span>
        </button>
        <button
          onClick={() => handleOpenEditor()}
          className="btn-primary inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-white transition-colors duration-300 hover:brightness-90 sm:min-w-0 sm:px-4"
          aria-label="Neues Angebot erstellen"
          title="Neues Angebot erstellen"
        >
          <Plus className="h-5 w-5" />
          <span className="hidden sm:inline">Neues Angebot</span>
        </button>
        </PageHeader>
      </div>

      <ImportWizard
        resource="quotes"
        isOpen={showImport}
        onClose={() => setShowImport(false)}
        onImported={loadQuotes}
      />

      {/* Filters */}
      <ResponsiveFilterBar
        hasActiveFilters={filterStatus !== 'all'}
        filters={(
          <FilterSelect
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="rounded-lg border border-gray-300 px-4 py-2 focus:outline-none focus:ring-2 focus:ring-primary-custom"
          >
            <option value="all">Alle Status</option>
            <option value="draft">Entwurf</option>
            <option value="sent">Versendet</option>
            <option value="accepted">Akzeptiert</option>
            <option value="billed">Abgerechnet</option>
            <option value="rejected">Abgelehnt</option>
            <option value="expired">Abgelaufen</option>
          </FilterSelect>
        )}
      />

      {/* Quote List */}
      <div ref={tableRef} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        {isLoadingQuotes ? (
          <TableSkeleton rows={6} columns={6} label="Angebote werden geladen …" />
        ) : quoteLoadError ? (
          <div className="px-4 py-10 text-center">
            <FileText className="h-12 w-12 text-red-400 mx-auto mb-4" />
            <p className="text-red-700">{quoteLoadError}</p>
            <button
              type="button"
              onClick={loadQuotes}
              className="btn-primary mt-4 rounded-lg px-4 py-2 text-white"
            >
              Erneut versuchen
            </button>
          </div>
        ) : (
        <>
        <BulkSelectionHeader
          itemLabel="Angebot"
          itemLabelPlural="Angebote"
          visibleCount={filteredQuotes.length}
          selectedCount={selectedQuoteIds.length}
          allSelected={filteredQuotes.length > 0 && filteredQuotes.every(quote => selectedQuoteIds.includes(quote.id))}
          onSelectAll={handleSelectAll}
        >
          <div className="flex items-center gap-2">
            <span className="hidden text-xs text-gray-600 sm:inline">Status ändern:</span>
            <select
              onChange={(e) => {
                if (e.target.value) {
                  handleBulkStatusChange(e.target.value as Quote['status']);
                  e.target.value = '';
                }
              }}
              disabled={isBulkOperation || bulkStatusTargets.length === 0}
              title={bulkStatusTargets.length === 0 ? 'Abgerechnete Angebote lassen sich nicht mehr ändern.' : undefined}
              className="h-6 rounded border border-blue-300 bg-white px-2 text-xs focus:ring-2 focus:ring-primary-custom disabled:cursor-not-allowed disabled:opacity-50"
              defaultValue=""
              aria-label="Status ändern"
            >
              <option value="">Wählen...</option>
              {bulkStatusTargets.map(status => (
                <option key={status} value={status}>{getStatusLabel(status)}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={handleBulkEmail}
            disabled={isBulkOperation}
            className="action-icon-button bulk-action-icon-button action-icon-blue disabled:cursor-not-allowed disabled:opacity-50"
            title="Per E-Mail versenden"
            aria-label="Per E-Mail versenden"
          >
            <Send className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleBulkDownload}
            disabled={isBulkOperation || isExporting === 'bulk'}
            className="action-icon-button bulk-action-icon-button action-icon-green disabled:cursor-not-allowed disabled:opacity-50"
            title={isExporting === 'bulk' ? 'Wird heruntergeladen' : 'Herunterladen'}
            aria-label="Herunterladen"
          >
            {isExporting === 'bulk' ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-green-600 border-t-transparent" />
            ) : (
              <Download className="h-4 w-4" />
            )}
          </button>
        </BulkSelectionHeader>
        {/* Desktop/Tablet Table View */}
        <div className={`${showTable ? 'block' : 'hidden'} w-full min-w-0 max-w-full overflow-hidden`}>
            <table className="w-full table-fixed">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-3 py-3 text-left w-12">
                  <span className="sr-only">Auswahl</span>
                </th>
                <SortableTableHeader label="Datum" sortKey="date" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-24 px-3 py-3" />
                <SortableTableHeader label="Angebotsnr." sortKey="quoteNumber" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-40 px-3 py-3" />
                <SortableTableHeader label={terminology.entity.singular} sortKey="customer" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="px-3 py-3" />
                <SortableTableHeader label="Gültig bis" sortKey="validUntil" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3" />
                <SortableTableHeader label="Betrag" sortKey="amount" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} className="w-28 px-3 py-3" />
                <SortableTableHeader label="Status" sortKey="status" activeKey={sortState.key} direction={sortState.direction} onSort={handleSort} labelHidden={!showStatusLabel} className={`py-3 ${showStatusLabel ? 'w-32 px-3' : 'w-8 px-2'}`} />
                <th
                  style={{ width: showInlineActions ? QUOTE_TABLE_LAYOUT.actionsColumnWidth : ACTION_MENU_COLUMN_WIDTH }}
                  className={`sticky right-0 z-20 bg-gray-50 py-3 text-left table-head text-gray-500 ${showInlineActions ? 'px-3' : 'px-2'}`}
                >
                  <span className="sr-only">Aktionen</span>
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {filteredQuotes.map((quote) => (
                <tr
                  key={quote.id}
                  onClick={event => {
                    if ((event.target as HTMLElement).closest('button, a, input, select, label')) return;
                    handlePreview(quote);
                  }}
                  className="group cursor-pointer hover:bg-gray-50"
                  title="Zeile anklicken für die Vorschau"
                >
                  <td className="px-3 py-2.5 w-12">
                    <input
                      type="checkbox"
                      checked={selectedQuoteIds.includes(quote.id)}
                      onChange={(e) => handleQuoteSelection(quote.id, e.target.checked)}
                      className="custom-checkbox"
                      title="Angebot auswählen"
                    />
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-sm text-gray-900">
                    {formatDate(quote.issueDate, locale, company?.dateFormat)}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-sm font-medium text-gray-900">
                    {quote.quoteNumber}
                    {/* Gegenrichtung zur Herkunftsangabe an der Rechnung: Hier ist
                        sichtbar, dass aus dem Angebot bereits eine Rechnung wurde. */}
                    {quote.convertedToInvoiceId && (
                      <span className="mt-0.5 block text-xs font-normal text-gray-500">
                        abgerechnet
                      </span>
                    )}
                    {quote.convertedToJobNumber && (
                      <span className="mt-0.5 block text-xs font-normal text-gray-500">
                        {terminology.work.singular} {quote.convertedToJobNumber}
                      </span>
                    )}
                  </td>
                  <td className="max-w-0 px-3 py-2.5 text-sm text-gray-900">
                    <span className="block truncate">{quote.customerName}</span>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-sm text-gray-900">
                    {formatDate(quote.validUntil, locale, company?.dateFormat)}
                  </td>
                  <td className="w-28 px-3 py-2.5 whitespace-nowrap text-sm text-gray-900">
                    {formatCurrency(quote.total, locale, company?.numberFormat, company?.currency)}
                  </td>
                  <td className={`py-2.5 whitespace-nowrap ${showStatusLabel ? 'w-32 px-3' : 'w-8 px-2'}`}>
                    {showStatusLabel ? (
                      <span className={`status-badge inline-flex px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(quote.status)}`}>
                        {getStatusLabel(quote.status)}
                      </span>
                    ) : (
                      <span
                        className={`inline-flex h-2.5 w-2.5 rounded-full ${getStatusDotColor(quote.status)}`}
                        title={getStatusLabel(quote.status)}
                      >
                        <span className="sr-only">{getStatusLabel(quote.status)}</span>
                      </span>
                    )}
                  </td>
                  <td
                    style={{ width: showInlineActions ? QUOTE_TABLE_LAYOUT.actionsColumnWidth : ACTION_MENU_COLUMN_WIDTH }}
                    className={`sticky right-0 z-10 bg-white py-2.5 whitespace-nowrap text-sm font-medium transition-colors group-hover:bg-gray-50 ${showInlineActions ? 'px-3' : 'px-2'}`}
                  >
                    {showInlineActions ? (
                    <div className="flex flex-nowrap items-center justify-end gap-1">
                      {Array.from({ length: QUOTE_MAX_INLINE_ACTIONS - countQuoteInlineActions(quote, canConvertToJob(quote) || canOpenJob(quote)) }, (_, slot) => (
                        <span key={`placeholder-${slot}`} aria-hidden="true" className="action-icon-button invisible" />
                      ))}
                      {quote.status === 'draft' && (
                        <>
                          <button
                            type="button"
                            className="action-icon-button action-icon-blue"
                            title="Per E-Mail versenden"
                            onClick={() => handleSendEmail(quote)}
                          >
                            <Send className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            className="action-icon-button action-icon-green"
                            title="Als versendet markieren"
                            aria-label="Als versendet markieren"
                            onClick={() => handleMarkAsSent(quote)}
                          >
                            <CheckCircle className="h-4 w-4" />
                          </button>
                        </>
                      )}
                      {quote.status === 'sent' && (
                        <>
                          <button
                            type="button"
                            className="action-icon-button action-icon-green"
                            title="Als akzeptiert markieren"
                            onClick={() => handleStatusChange(quote.id, 'accepted')}
                          >
                            <Check className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            className="action-icon-button action-icon-red"
                            title="Als abgelehnt markieren"
                            onClick={() => handleStatusChange(quote.id, 'rejected')}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </>
                      )}
                      {canConvertToJob(quote) && (
                        <button
                          type="button"
                          className="action-icon-button action-icon-green"
                          title={`In ${terminology.work.singular} umwandeln`}
                          aria-label={`In ${terminology.work.singular} umwandeln`}
                          onClick={() => handleConvertToJob(quote)}
                        >
                          <Briefcase className="h-4 w-4" />
                        </button>
                      )}
                      {canOpenJob(quote) && (
                        <button
                          type="button"
                          className="action-icon-button action-icon-green"
                          title={`${terminology.work.singular} öffnen`}
                          aria-label={`${terminology.work.singular} öffnen`}
                          onClick={() => openJobOfQuote(quote)}
                        >
                          <Briefcase className="h-4 w-4" />
                        </button>
                      )}
                      {canInvoiceDirectly(quote) && (
                        <button
                          type="button"
                          className="action-icon-button action-icon-blue"
                          title="In Rechnung umwandeln"
                          onClick={() => handleConvertToInvoice(quote)}
                        >
                          <FileCheck className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenEditor(quote)}
                        className="action-icon-button action-icon-indigo"
                        title="Bearbeiten"
                      >
                        <Edit className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePreview(quote)}
                        className="action-icon-button action-icon-blue"
                        title="Vorschau anzeigen"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button 
                        type="button"
                        onClick={() => handleDownloadPDF(quote)}
                        disabled={isExporting === quote.id}
                        className="action-icon-button action-icon-green"
                        title="Herunterladen"
                      >
                        {isExporting === quote.id ? (
                          <div className="animate-spin h-4 w-4 border-2 border-green-600 border-t-transparent rounded-full"></div>
                        ) : (
                          <Download className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(quote)}
                        className="action-icon-button action-icon-red"
                        title="Löschen"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    ) : (
                    <ActionMenu triggerClassName="action-icon-button action-icon-blue">
                        {quote.status === 'draft' && <>
                          <ActionMenuItem icon={<Send className="h-4 w-4" />} tone="blue" onClick={() => handleSendEmail(quote)}>Per E-Mail versenden</ActionMenuItem>
                          <ActionMenuItem icon={<CheckCircle className="h-4 w-4" />} tone="green" onClick={() => handleMarkAsSent(quote)}>Als versendet markieren</ActionMenuItem>
                        </>}
                        {quote.status === 'sent' && <>
                          <ActionMenuItem icon={<CheckCircle className="h-4 w-4" />} tone="green" onClick={() => handleStatusChange(quote.id, 'accepted')}>Als akzeptiert markieren</ActionMenuItem>
                          <ActionMenuItem icon={<X className="h-4 w-4" />} tone="orange" onClick={() => handleStatusChange(quote.id, 'rejected')}>Als abgelehnt markieren</ActionMenuItem>
                        </>}
                        {canConvertToJob(quote) && <ActionMenuItem icon={<Briefcase className="h-4 w-4" />} tone="green" onClick={() => handleConvertToJob(quote)}>In {terminology.work.singular} umwandeln</ActionMenuItem>}
                        {canOpenJob(quote) && <ActionMenuItem icon={<Briefcase className="h-4 w-4" />} tone="green" onClick={() => openJobOfQuote(quote)}>{terminology.work.singular} öffnen</ActionMenuItem>}
                        {canInvoiceDirectly(quote) && <ActionMenuItem icon={<FileCheck className="h-4 w-4" />} tone="blue" onClick={() => handleConvertToInvoice(quote)}>In Rechnung umwandeln</ActionMenuItem>}
                        <ActionMenuItem icon={<Edit className="h-4 w-4" />} tone="indigo" onClick={() => handleOpenEditor(quote)}>Bearbeiten</ActionMenuItem>
                        <ActionMenuItem icon={<Eye className="h-4 w-4" />} tone="green" onClick={() => handlePreview(quote)}>Vorschau anzeigen</ActionMenuItem>
                        <ActionMenuItem icon={<Download className="h-4 w-4" />} tone="blue" onClick={() => handleDownloadPDF(quote)} disabled={isExporting === quote.id}>Herunterladen</ActionMenuItem>
                        <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => handleDelete(quote)}>Löschen</ActionMenuItem>
                    </ActionMenu>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            </table>
        </div>

        {/* Mobile Card View */}
        <div className={showTable ? 'hidden' : 'block'}>
          {filteredQuotes.map((quote) => (
            <div key={quote.id} className="p-4 border-b border-gray-200 last:border-b-0">
              <div className="flex items-start gap-3">
                <label className="-m-2 flex shrink-0 cursor-pointer p-2 pt-3">
                  <input
                    type="checkbox"
                    checked={selectedQuoteIds.includes(quote.id)}
                    onChange={(e) => handleQuoteSelection(quote.id, e.target.checked)}
                    className="custom-checkbox"
                    title="Angebot auswählen"
                    aria-label="Angebot auswählen"
                  />
                </label>

                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="min-w-0 truncate text-sm font-medium text-gray-900">{quote.quoteNumber}</h3>
                    <p className="shrink-0 whitespace-nowrap text-sm font-medium text-gray-900">
                      {formatCurrency(quote.total, locale, company?.numberFormat, company?.currency)}
                    </p>
                  </div>
                  <p className="mt-1 truncate text-sm text-gray-600">{quote.customerName}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
                    <span className={`status-badge inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${getStatusColor(quote.status)}`}>
                      {getStatusLabel(quote.status)}
                    </span>
                    <span>{formatDate(quote.issueDate, locale, company?.dateFormat)}</span>
                    <span>Gültig bis: {formatDate(quote.validUntil, locale, company?.dateFormat)}</span>
                  </div>
                </div>

                <ActionMenu containerClassName="shrink-0" triggerClassName="action-icon-button action-icon-blue">
                  <div className="flex flex-col gap-0.5">
                    {quote.status === 'draft' && (
                      <>
                        <ActionMenuItem icon={<Send className="h-4 w-4" />} tone="blue" onClick={() => handleSendEmail(quote)}>Per E-Mail versenden</ActionMenuItem>
                        <ActionMenuItem icon={<CheckCircle className="h-4 w-4" />} tone="green" onClick={() => handleMarkAsSent(quote)}>Als versendet markieren</ActionMenuItem>
                      </>
                    )}
                    {quote.status === 'sent' && (
                      <>
                        <ActionMenuItem icon={<CheckCircle className="h-4 w-4" />} tone="green" onClick={() => handleStatusChange(quote.id, 'accepted')}>Als akzeptiert markieren</ActionMenuItem>
                        <ActionMenuItem icon={<X className="h-4 w-4" />} tone="orange" onClick={() => handleStatusChange(quote.id, 'rejected')}>Als abgelehnt markieren</ActionMenuItem>
                      </>
                    )}
                    {canConvertToJob(quote) && <ActionMenuItem icon={<Briefcase className="h-4 w-4" />} tone="green" onClick={() => handleConvertToJob(quote)}>In {terminology.work.singular} umwandeln</ActionMenuItem>}
                    {canOpenJob(quote) && <ActionMenuItem icon={<Briefcase className="h-4 w-4" />} tone="green" onClick={() => openJobOfQuote(quote)}>{terminology.work.singular} öffnen</ActionMenuItem>}
                    {canInvoiceDirectly(quote) && (
                      <ActionMenuItem icon={<FileCheck className="h-4 w-4" />} tone="blue" onClick={() => handleConvertToInvoice(quote)}>In Rechnung umwandeln</ActionMenuItem>
                    )}

                    <>
                      <ActionMenuItem icon={<Edit className="h-4 w-4" />} tone="indigo" onClick={() => handleOpenEditor(quote)}>Bearbeiten</ActionMenuItem>
                      <ActionMenuItem icon={<Eye className="h-4 w-4" />} tone="green" onClick={() => handlePreview(quote)}>Vorschau anzeigen</ActionMenuItem>
                      <ActionMenuItem icon={<Download className="h-4 w-4" />} tone="blue" onClick={() => handleDownloadPDF(quote)} disabled={isExporting === quote.id}>Herunterladen</ActionMenuItem>
                      <ActionMenuItem icon={<Trash2 className="h-4 w-4" />} tone="red" onClick={() => handleDelete(quote)}>Löschen</ActionMenuItem>
                    </>
                  </div>
                </ActionMenu>
              </div>
            </div>
          ))}
        </div>

        {filteredQuotes.length > 0 && (
          <div className="border-t border-gray-200 bg-gray-50 px-4 py-2 text-right text-xs text-gray-500">
            {filteredQuotes.length} {filteredQuotes.length === 1 ? 'Angebot' : 'Angebote'}
          </div>
        )}

        {filteredQuotes.length === 0 && (
          <EmptyState variant={quotes.length === 0 ? 'quotes' : 'metric'} title={quotes.length === 0 ? 'Noch keine Angebote vorhanden.' : 'Keine Angebote gefunden'} description={quotes.length > 0 ? 'Passen Sie Suche oder Filter an.' : undefined} action={quotes.length === 0 && canWrite ? { label: 'Neues Angebot', onClick: () => handleOpenEditor() } : undefined} />
        )}
        </>
        )}
      </div>
      
      {/* Confirmation Modal */}
      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
        onConfirm={confirmModal.onConfirm}
        title={confirmModal.title}
        message={confirmModal.message}
        isDestructive={confirmModal.isDestructive}
        isGoBDWarning={confirmModal.isGoBDWarning}
      />

      {/* Email Modal */}
      {emailModal.isOpen && emailModal.quote && emailModal.isBulkMode && (
        <EmailSendModal
          isOpen={true}
          onClose={handleEmailModalClose}
          onSend={handleEmailSend}
          document={emailModal.quote}
          documentType="quote"
          isLoading={isEmailSending}
          isBulkMode={true}
          bulkCount={emailModal.bulkQuotes?.length || 0}
        />
      )}
      {emailModal.isOpen && emailModal.quote && !emailModal.isBulkMode && emailModal.customer && (
        <EmailSendModal
          isOpen={true}
          onClose={handleEmailModalClose}
          onSend={handleEmailSend}
          document={emailModal.quote}
          documentType="quote"
          customer={emailModal.customer}
          isLoading={isEmailSending}
          isBulkMode={false}
        />
      )}

      {/* Document Preview Modal */}
      {showPreview && (
        <DocumentPreview
          isOpen={showPreview}
          onClose={handleClosePreview}
          documents={previewDocuments}
          initialIndex={0}
          onEdit={handlePreviewEdit}
          onReject={handlePreviewReject}
        />
      )}
    </div>
  );
}
