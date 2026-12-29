// ============================================================================
// Base Types
// ============================================================================

export type UUID = string;
export type { InvoiceVatTreatment } from '../../backend/shared/vat/treatment.js';
import type { InvoiceVatTreatment } from '../../backend/shared/vat/treatment.js';
export type ISODateString = string;
export type TerminologyProfile = 'customers' | 'mandants' | 'patients' | 'students' | 'clients';
export type TerminologyColorSource = 'appearance' | 'profile';

export interface Timestamps {
  createdAt: Date;
  updatedAt?: Date;
}

// ============================================================================
// Customer Types
// ============================================================================

export interface CustomerEmail {
  id: UUID;
  email: string;
  label?: string;
  isActive: boolean;
}

export type CustomerType = 'person' | 'organization';

export interface Customer extends Timestamps {
  id: UUID;
  customerNumber: string;
  name: string;
  customerType?: CustomerType;
  email: string;
  address: string;
  addressSupplement?: string;
  city: string;
  postalCode: string;
  country: string;
  taxId?: string;
  leitwegId?: string;
  phone?: string;
  notes?: string;
  isActive?: boolean;
  /** Von der Shop-Anbindung angelegt; bleibt bei von Hand angelegten Kunden leer. */
  origin?: 'shop';
  additionalEmails?: CustomerEmail[];
  hourlyRates?: HourlyRate[];
  materials?: MaterialTemplate[];
}

// ============================================================================
// Invoice Types
// ============================================================================

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'reminded_1x' | 'reminded_2x' | 'reminded_3x';

export type DiscountType = 'percentage' | 'fixed';

export interface Discount {
  discountType?: DiscountType;
  discountValue?: number;
  discountAmount?: number;
}

export interface InvoiceItem extends Discount {
  id: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  jobNumber?: string;
  externalJobNumber?: string;
  order: number;
}

export interface InvoiceJobSource {
  id: UUID;
  jobId: UUID;
  jobNumber: string;
  externalJobNumber?: string;
  title: string;
  jobDate: Date;
  recurrenceIndex?: number;
}

export type InvoiceItemPayload = Omit<InvoiceItem, 'id' | 'total'> & Partial<Pick<InvoiceItem, 'id' | 'total'>>;

export interface InvoiceAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface GlobalDiscount {
  globalDiscountType?: DiscountType;
  globalDiscountValue?: number;
  globalDiscountAmount?: number;
}

export interface Invoice extends Timestamps, GlobalDiscount {
  /** Gespeicherte Dokumentdaten; Bestandsrechnungen können ohne Snapshot vorliegen. */
  documentSnapshot?: { version: 1; capturedAt: string; company: Company; customer: Customer };
  id: UUID;
  invoiceNumber: string;
  customerId: UUID;
  customerName: string;
  issueDate: Date;
  dueDate: Date;
  /** Leistungsdatum (§ 14 Abs. 4 Nr. 6 UStG); leer/null → entspricht Rechnungsdatum. */
  serviceDate?: Date | null;
  /** Steuerliche Behandlung einer 0-%-Rechnung (SO-104); null = aus dem Kundenland vorgeschlagen. */
  vatTreatment?: InvoiceVatTreatment | null;
  /** Vereinbarter Endpreis (brutto) aus dem Beitragslauf; gleicht höchstens einen Cent aus. */
  agreedTotal?: number | null;
  /** Eigener Nummernkreis; null = Standardkreis. */
  numberSeriesId?: UUID | null;
  /** Im Shop bereits bezahlt (Kalendertag). Der Beleg fordert dann nichts mehr ein. */
  prepaidOn?: string | null;
  items: InvoiceItem[];
  subtotal: number;
  taxAmount: number;
  total: number;
  /** Summe aller aktiven Zahlungseingänge zur Rechnung. */
  paidAmount?: number;
  /** Noch offener Rechnungsbetrag nach aktiven Zahlungseingängen. */
  outstandingAmount?: number;
  /** Letztes aktives Zahlungsdatum; leer, wenn noch kein Zahlungseingang vorliegt. */
  paymentReceivedAt?: Date | string | null;
  status: InvoiceStatus;
  notes?: string;
  attachments?: InvoiceAttachment[];
  sourceJobs?: InvoiceJobSource[];
  // Reminder fields
  lastReminderDate?: Date;
  lastReminderSentAt?: Date;
  maxReminderStage?: number;
  /** Shared document metadata used by credit notes and recurring invoices. */
  documentType?: 'invoice' | 'credit_note';
  referenceInvoiceId?: UUID | null;
  referenceInvoiceNumber?: string;
  sourceQuoteId?: UUID | null;
  sourceQuoteNumber?: string;
  creditNoteReason?: string;
  recurringInvoiceId?: UUID;
  /** `imported`: aus einem anderen Programm übernommen; SoloOffice erzeugt dafür kein eigenes Dokument. */
  origin?: 'solooffice' | 'imported';
  /** Für übernommene Rechnungen ist das Originaldokument hinterlegt. */
  hasOriginalDocument?: boolean;
  /** Original darf bis zum Abschluss des Umzugs ersetzt oder entfernt werden. */
  canReplaceOriginal?: boolean;
}

export type CreditNote = Invoice & { documentType: 'credit_note' };

// ============================================================================
// Recurring Invoice Types
// ============================================================================

export type RecurringInvoiceFrequency = 'monthly' | 'quarterly' | 'semiannual' | 'annual' | 'custom';
export type RecurringInvoiceIntervalUnit = 'day' | 'week' | 'month' | 'year';
export type RecurringInvoiceStatus = 'active' | 'paused' | 'ended';
export type RecurringInvoiceRunStatus = 'success' | 'failure';
export type DirectDebitItemStatus = 'submitted' | 'paid' | 'returned' | 'cancelled';

export interface RecurringInvoice extends Timestamps, GlobalDiscount {
  id: UUID;
  name: string;
  customerId: UUID;
  customerName: string;
  items: InvoiceItem[];
  frequency: RecurringInvoiceFrequency;
  intervalValue: number;
  intervalUnit: RecurringInvoiceIntervalUnit;
  startDate: Date;
  endDate?: Date;
  nextRunDate: Date;
  lastRunDate?: Date;
  dueDays: number;
  notes?: string;
  status: RecurringInvoiceStatus;
}

export interface RecurringInvoiceRun {
  id: UUID;
  recurringInvoiceId: UUID;
  invoiceId?: UUID;
  invoiceNumber?: string;
  scheduledDate: Date;
  status: RecurringInvoiceRunStatus;
  errorMessage?: string;
  createdAt: Date;
}

export interface RecurringInvoicePayload {
  name: string;
  customerId: UUID;
  items: InvoiceItemPayload[];
  frequency: RecurringInvoiceFrequency;
  intervalValue?: number;
  intervalUnit?: RecurringInvoiceIntervalUnit;
  startDate: Date | string;
  endDate?: Date | string | null;
  nextRunDate?: Date | string;
  dueDays?: number;
  notes?: string;
  status?: RecurringInvoiceStatus;
  globalDiscountType?: DiscountType;
  globalDiscountValue?: number;
  globalDiscountAmount?: number;
}

export interface CreditNotePayload {
  customerId: UUID;
  referenceInvoiceId?: UUID | null;
  creditNoteReason: string;
  issueDate: Date | string;
  dueDate?: Date | string;
  serviceDate?: Date | string | null;
  vatTreatment?: InvoiceVatTreatment | null;
  items: InvoiceItemPayload[];
  notes?: string;
  status?: InvoiceStatus;
}

// ============================================================================
// Quote Types
// ============================================================================

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'billed';

export interface QuoteItem extends Discount {
  id: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  order: number;
}

export interface QuoteAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface Quote extends Timestamps, GlobalDiscount {
  id: UUID;
  quoteNumber: string;
  customerId: UUID;
  customerName: string;
  issueDate: Date;
  validUntil: Date;
  items: QuoteItem[];
  subtotal: number;
  taxAmount: number;
  total: number;
  status: QuoteStatus;
  notes?: string;
  attachments?: QuoteAttachment[];
  convertedToInvoiceId?: UUID;
  /** Auftrag, der aus diesem Angebot entstanden ist (höchstens einer). */
  convertedToJobId?: UUID;
  convertedToJobNumber?: string;
}

// ============================================================================
// Job Types
// ============================================================================

export type JobStatus = 'draft' | 'in-progress' | 'completed' | 'invoiced';
export type JobPriority = 'low' | 'medium' | 'high';

/**
 * A schedule for a series of concrete job/course units.
 * Weekdays use ISO values: Monday = 1 ... Sunday = 7.
 */
export interface JobRecurrenceRule {
  intervalUnit: 'week' | 'month' | 'year';
  interval: number;
  weekdays?: number[];
  startDate: string;
  duration?: number;
  /** Legacy field used by already stored weekly rules. */
  durationWeeks?: number;
}

export interface JobRecurrence extends JobRecurrenceRule {
  id?: UUID;
  occurrenceIndex?: number;
  totalOccurrences?: number;
}

export interface JobAttachment {
  id: UUID;
  name: string;
  content: string; // Base64 encoded
  contentType: string;
  size: number;
  uploadedAt: Date;
}

export interface JobSignature {
  id: UUID;
  customerName: string;
  signatureData: string; // Base64 encoded signature image
  signedAt: Date;
  ipAddress?: string;
}

export interface JobMaterial extends Discount {
  id: UUID;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  total: number;
  unit?: string;
  templateId?: UUID;
}

export interface JobTimeEntry extends Discount {
  id: UUID;
  description: string;
  startTime?: string;
  endTime?: string;
  hoursWorked: number;
  hourlyRate: number;
  hourlyRateId?: UUID;
  taxRate: number;
  total: number;
}

export interface JobEntry extends Timestamps {
  id: UUID;
  jobNumber: string;
  externalJobNumber?: string;
  customerId: UUID;
  customerName: string;
  customerAddress?: string;
  title: string;
  description: string;
  date: Date;
  startTime?: string;
  endTime?: string;
  hoursWorked: number;
  hourlyRate: number;
  hourlyRateId?: UUID;
  timeEntries?: JobTimeEntry[];
  materials?: JobMaterial[];
  status: JobStatus;
  invoiceId?: UUID | null;
  notes?: string;
  attachments?: JobAttachment[];
  signature?: JobSignature;
  tags?: string[];
  priority?: JobPriority;
  estimatedHours?: number;
  actualHours?: number;
  location?: string;
  alternateLocation?: string;
  timeZone?: string;
  recurrence?: JobRecurrence | null;
  /** Herkunft: Angebot, aus dem der Auftrag umgewandelt wurde. */
  sourceQuoteId?: UUID;
  sourceQuoteNumber?: string;
}

/** `course` sind Termine der Erweiterung „Kurse & Unterricht“; sie werden nur angezeigt. */
export type CalendarEventType = 'vacation' | 'course';

export interface CalendarEvent extends Timestamps {
  id: UUID;
  eventType: CalendarEventType;
  title: string;
  startDate: string;
  endDate: string;
  notes?: string;
  allDay?: boolean;
  startTime?: string;
}

/** Ein selbst geprüfter Arbeitsort-Merkmal pro Person und Kalendertag. */
export type WorkLocationDayType = 'home_majority' | 'home_no_other_workspace';

export interface WorkLocationDay {
  date: ISODateString;
  dayType: WorkLocationDayType;
  reviewedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface JobInvoiceGeneration {
  type: 'single' | 'daily' | 'weekly' | 'monthly';
  jobIds: UUID[];
  date?: Date;
  customerId: UUID;
}

// ============================================================================
// Company Types
// ============================================================================

export type Locale = 'de-DE' | 'en-US' | 'fr-FR' | 'es-ES';
export type NumberFormat = 'european' | 'american';
export type DateFormat = 'DD.MM.YYYY' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';
export type TimeFormat = '24h' | '12h';
export type ThemeMode = 'system' | 'light' | 'dark';
export type PaymentInformationMode = 'separate' | 'company';
export type TaxBusinessType = 'freelance' | 'commercial' | 'agriculture' | 'nonprofit' | 'other';
export type LegalForm = 'sole_proprietorship' | 'partnership' | 'gbr' | 'ug' | 'gmbh' | 'ag' | 'eg' | 'nonprofit' | 'other';

/** Gesellschafter einer GbR oder Personengesellschaft (SO-107). */
export interface Partner {
  id: string;
  name: string;
  /** Gewinnanteil in Prozent, höchstens zwei Nachkommastellen. */
  sharePercent: number | null;
  /** Gesellschafter, für den die persönliche Steuer- und Sozialschätzung gilt. */
  isSelf: boolean;
}

export interface PaymentInformation {
  accountHolder?: string;
  bankAccount?: string; // IBAN
  bic?: string;
  bankName?: string;
  paymentTerms?: string;
  paymentMethods?: string[];
}

export interface ReminderSettings {
  remindersEnabled?: boolean;
  reminderDaysAfterDue?: number;
  reminderDaysBetween?: number;
  reminderFeeStage1?: number;
  reminderFeeStage2?: number;
  reminderFeeStage3?: number;
  /** Verzugszinsen nach § 288 BGB auf Mahnungen berechnen (Standard: aus). */
  reminderInterestEnabled?: boolean;
  /** Basiszinssatz der Bundesbank in Prozent, vom Nutzer zu pflegen. */
  reminderBaseInterestRate?: number;
  reminderTextStage1?: string;
  reminderTextStage2?: string;
  reminderTextStage3?: string;
}

export interface CompanyHeader {
  companyHeaderTwoLine?: boolean;
  companyHeaderLine1?: string;
  companyHeaderLine2?: string;
}

export interface Company extends ReminderSettings, CompanyHeader {
  name: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string;
  email: string;
  website?: string;
  taxId: string; // USt-IdNr.
  taxIdentificationNumber?: string; // Steuernummer
  taxBusinessType?: TaxBusinessType;
  legalForm?: LegalForm;
  /** Nur bei GbR und Personengesellschaft; leer bei anderen Rechtsformen. */
  partners?: Partner[];
  logo?: string | null;
  icon?: string | null;
  terminologyProfile?: TerminologyProfile;
  terminologyColorSource?: TerminologyColorSource;
  /** Custom label for the receipt/document area in navigation and copy. */
  receiptLabel?: string;
  locale?: Locale;
  numberFormat?: NumberFormat;
  currency?: string;
  dateFormat?: DateFormat;
  timeFormat?: TimeFormat;
  timeZone?: string;
  primaryColor?: string;
  secondaryColor?: string;
  themeMode?: ThemeMode;
  // Feature flags
  jobTrackingEnabled?: boolean;
  reportingEnabled?: boolean;
  quotesEnabled?: boolean;
  discountsEnabled?: boolean;
  showCombinedDropdowns?: boolean;
  isSmallBusiness?: boolean;
  // Payment settings
  defaultPaymentDays?: number;
  immediatePaymentClause?: string;
  invoiceStartNumber?: number;
  /** Platzhalter: {YYYY}, {YY}, {MM} und genau ein Zähler wie {NNN}. */
  invoiceNumberPattern?: string;
  creditNoteNumberPattern?: string;
  paymentInformation?: PaymentInformation;
  paymentInformationMode?: PaymentInformationMode;
  // Invoice position templates
  invoiceTemplates?: InvoiceTemplate[];
  // Document templates for invoices, quotes and reminders
  documentTemplates?: DocumentTemplate[];
  // Shared text templates used as defaults by document templates
  documentTextTemplates?: DocumentTextTemplate[];
  // Legacy fields (deprecated)
  bankAccount?: string;
  bic?: string;
}

export type WorkspaceMigrationChoice = 'undecided' | 'takeover' | 'no_legacy_data';

export interface WorkspaceSetup {
  currentStep: number;
  completedAt: string | null;
  migrationChoice: WorkspaceMigrationChoice;
  /** Bestands-Workspaces erhalten eine nachholbare Prüfung ohne Startzwang. */
  setupRequired: boolean;
  createdAt: string;
  updatedAt: string;
}

export type MigrationSessionStatus = 'open' | 'completed';

export interface MigrationSession {
  id: string;
  status: MigrationSessionStatus;
  startedBy: string | null;
  startedAt: string;
  completedBy: string | null;
  completedAt: string | null;
  progressRevision: number;
  /** Altbestand wurde vor Einführung der Sitzungen erkannt; kein Abschlussnachweis. */
  legacyBackfill: boolean;
}

export interface TakeoverStatus {
  takeoverUsed: boolean;
  session: MigrationSession | null;
  /** Demo-Status wird ausschließlich im Browser simuliert. */
  demoMode?: true;
}

export interface TakeoverScanPayload {
  fileName: string;
  format: 'csv' | 'tsv' | 'json' | 'xlsx';
  fileSize: number;
  hash: string;
  headers: string[];
  rows: Array<Record<string, string | number>>;
  rowNumbers?: number[];
  warnings: string[];
  sheets?: string[];
  sheet?: string;
}

export interface TakeoverScanResult {
  accepted: true;
  fileName: string;
  format: TakeoverScanPayload['format'];
  fileSize: number;
  hash: string;
  sheet: string | null;
  headerCount: number;
  rowCount: number;
  warnings: string[];
  demoMode?: true;
}

// ============================================================================
// Template Types
// ============================================================================

export interface HourlyRate {
  id: UUID;
  name: string;
  description?: string;
  rate: number;
  taxRate?: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Art einer Positionsvorlage; Stundensätze sind ein eigener Typ und zählen zu den Dienstleistungen. */
export type PositionCategory = 'service' | 'product' | 'material';

export interface MaterialTemplate {
  id: UUID;
  category?: PositionCategory;
  name: string;
  description?: string;
  unitPrice: number;
  unit: string;
  taxRate?: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface InvoiceTemplate {
  id: UUID;
  name: string;
  description?: string;
  unitPrice: number;
  unit: string;
  taxRate: number;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type DocumentTemplateType = 'invoice' | 'quote' | 'reminder' | 'orderConfirmation';
/** Die fünf PDF-Designs, die für alle Dokumentarten gemeinsam gelten. */
export type DocumentDesignId = 'classic' | 'modern' | 'minimal' | 'elegant' | 'bold';
/** Ältere Layoutwerte bleiben lesbar und werden auf ein Design abgebildet. */
export type LegacyDocumentLayout = 'editorial' | 'compact' | 'split' | 'air' | 'frame';
export type DocumentLayout = DocumentDesignId | LegacyDocumentLayout;
/** Standardschriften, die jsPDF ohne eingebettete Schriftdatei unterstützt. */
export type DocumentFontFamily = 'helvetica' | 'times' | 'courier';
export type DocumentLogoMode = 'company' | 'none';
export type DocumentHeaderAlignment = 'left' | 'center' | 'split';
export type DocumentTableStyle = 'light' | 'dark' | 'accent';
export type DocumentTemplateTextMode = 'global' | 'custom';

export interface ReminderTemplateTexts {
  stage1?: string;
  stage2?: string;
  stage3?: string;
}

export interface DocumentTextTemplate {
  id: UUID;
  documentType: DocumentTemplateType;
  name: string;
  subject?: string;
  introText?: string;
  closingText?: string;
  paymentTerms?: string;
  reminderTexts?: ReminderTemplateTexts;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface DocumentTemplate {
  id: UUID;
  documentType: DocumentTemplateType;
  name: string;
  description?: string;
  subject?: string;
  introText?: string;
  closingText?: string;
  paymentTerms?: string;
  /** Whether this PDF layout uses the shared text template or its own texts. */
  textMode?: DocumentTemplateTextMode;
  /** Visual PDF layout profile. Older templates without these fields use a safe default. */
  layout?: DocumentLayout;
  accentColor?: string;
  fontFamily?: DocumentFontFamily;
  logoMode?: DocumentLogoMode;
  headerAlignment?: DocumentHeaderAlignment;
  tableStyle?: DocumentTableStyle;
  showPaymentInformation?: boolean;
  showFooter?: boolean;
  reminderTexts?: ReminderTemplateTexts;
  reminderStage?: 1 | 2 | 3;
  isDefault?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface YearlyInvoiceStartNumber {
  id: number;
  year: number;
  start_number: number;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// Export Types
// ============================================================================

export type ExportFormat = 'zugferd' | 'xrechnung';

// ============================================================================
// Import Types
// ============================================================================

export type ImportResource = 'customers' | 'jobs' | 'quotes' | 'positions' | 'hourlyRates' | 'materials' | 'euerEntries' | 'invoicePayments' | 'invoices';
export type ImportDuplicateMode = 'skip' | 'update';
export type ImportRowStatus = 'valid' | 'update' | 'duplicate' | 'warning' | 'error' | 'imported';

export interface ImportRowResult {
  rowNumber: number;
  status: ImportRowStatus;
  message: string;
  values?: Record<string, string | number | boolean>;
  conflict?: { kind: 'file' | 'existing'; rowNumber?: number; label: string };
}

export interface ImportSummary {
  total: number;
  valid: number;
  updated: number;
  duplicates: number;
  warnings: number;
  errors: number;
  imported: number;
  skipped: number;
  /** Anzahl anzulegender bzw. geänderter Datensätze (mehrzeilige Dokumente zählen einmal). */
  records?: number;
  newCustomers?: number;
}

export interface ImportMonthTotal {
  month: string;
  income: number;
  expense: number;
  invoicePayments: number;
  invoiced: number;
  count: number;
}

/** Summenkontrolle für Einnahmen, Ausgaben, Zahlungen und übernommene Rechnungen. */
export interface ImportTotals {
  income: number;
  expense: number;
  invoicePayments: number;
  invoiced: number;
  openAmount: number;
  byMonth: ImportMonthTotal[];
}

export interface ImportResponse {
  resource: ImportResource;
  dryRun: boolean;
  runId?: UUID | null;
  summary: ImportSummary;
  rows: ImportRowResult[];
  totals?: ImportTotals | null;
  newCustomers?: Array<{ name: string; rowNumbers: number[] }>;
  truncated?: boolean;
  categoryId?: UUID;
  previewDigest?: string;
  courseSummary?: { created: number; assigned: number } | null;
  idempotentReplay?: boolean;
  demoMode?: true;
}

export interface ImportedInvoiceCoursesResponse {
  dryRun: boolean;
  runId?: UUID | null;
  summary: { invoices: number; created: number; assigned: number; imported?: number };
  preview: Array<{ invoiceId: UUID; invoiceNumber: string; customerName: string; actions: Array<{ action: 'create' | 'assign'; title: string; date: string; hoursWorked: number; hourlyRate: number; jobId?: UUID | null }> }>;
  demoMode?: true;
}

export interface ImportOptions {
  dryRun?: boolean;
  duplicateMode?: ImportDuplicateMode;
  createMissingCustomers?: boolean;
  matchOpenInvoices?: boolean;
  createInvoiceCourses?: boolean;
  file?: { name: string; hash?: string | null; headers: string[] };
  settings?: ImportRunSettings;
  takeover?: {
    sessionId: UUID;
    phase: 'preview' | 'execute';
    categoryId?: UUID;
    previewDigest?: string;
    idempotencyKey?: UUID;
  };
}

/** Zuordnung eines Imports; wird am Importlauf gespeichert und beim nächsten Import mit gleichen Spalten angeboten. */
export interface ImportRunSettings {
  mapping?: Record<string, string>;
  constants?: Record<string, string>;
  valueMappings?: Record<string, Record<string, string>>;
  selectedRows?: number[];
  sheet?: string;
  options?: Record<string, unknown>;
}

export type ImportRunStatus = 'pending' | 'confirmed' | 'reverted';

export interface ImportRun {
  id: UUID;
  resource: ImportResource | 'invoiceCourses';
  resourceLabel: string;
  fileName: string;
  fileHash?: string | null;
  sourceHeaders: string[];
  settings: ImportRunSettings;
  summary: Partial<ImportSummary>;
  status: ImportRunStatus;
  createdAt: string;
  confirmedAt?: string | null;
  revertedAt?: string | null;
  createdByName?: string | null;
  report?: ImportRowResult[];
  migrationSessionId?: UUID | null;
  migrationCategoryId?: UUID | null;
}

export interface ImportCenterSettings {
  cutoverDate: string | null;
  pendingRuns: number;
}

export interface InvoiceOriginalDocument {
  name: string;
  content: string;
  contentType: string;
  size: number;
  sha256?: string;
  uploadedAt?: string;
}

// ============================================================================
// Identity and workspace types
// ============================================================================

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface AuthUser {
  id: UUID;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  createdAt?: string;
}

/**
 * Umfang eines Workspace-Resets. Fachdaten werden immer entfernt; Firmendaten
 * und der Zustand der Datenübernahme sind wählbar.
 */
export interface WorkspaceResetOptions {
  /** Betriebsdaten, Logo, Vorlagen, Nummernkreise und E-Mail-Versand. */
  companyProfile: boolean;
  /** Einmaliger Umzug-Start, Kategoriefortschritt und Stichtag. */
  takeover: boolean;
}

export interface WorkspaceSummary {
  id: UUID;
  name: string;
  slug: string;
  role: WorkspaceRole;
  permissions?: Record<string, boolean>;
  createdAt?: string;
  /** Vom Control Plane gesperrt (AP-4.4): Lesen und Export bleiben, Schreiben wird abgewiesen. */
  suspended?: boolean;
  suspendedAt?: string | null;
}

export interface WorkspaceCapacity {
  /** null im gehosteten Betrieb: Instanzzahlen werden dort nicht ausgegeben. */
  used: number | null;
  /** null bedeutet: Auf dieser Instanz ist kein Workspace-Limit gesetzt. */
  limit: number | null;
  remaining: number | null;
  /** false: Workspaces entstehen nur über Tarif & Abrechnung (gehosteter Betrieb). */
  selfService?: boolean;
}

export interface AuthResponse {
  user: AuthUser;
  workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
}

export interface RegistrationPayload {
  email: string;
  password: string;
  termsAccepted: boolean;
  firstName?: string;
  lastName?: string;
  workspaceName?: string;
}

export interface RegistrationResponse {
  user?: AuthUser;
  workspace?: WorkspaceSummary;
  workspaces?: WorkspaceSummary[];
  verificationRequired?: boolean;
  message?: string;
}

export interface WorkspaceMember {
  id: UUID;
  email: string;
  firstName: string;
  lastName: string;
  role: WorkspaceRole;
  permissions?: Record<string, boolean>;
  joinedAt?: string;
}

export interface WorkspaceInvitation {
  id: UUID;
  email: string;
  role: Exclude<WorkspaceRole, 'owner'>;
  expiresAt: string;
  acceptedAt?: string;
  createdAt?: string;
  inviteToken?: string;
  inviteLink?: string;
}

// ============================================================================
// Reporting Types
// ============================================================================

export interface InvoiceJournalEntry {
  id: UUID;
  invoiceNumber: string;
  customerName: string;
  customerNumber?: string;
  issueDate: Date;
  dueDate: Date;
  subtotal: number;
  taxAmount: number;
  total: number;
  status: 'draft' | 'sent' | 'paid' | 'overdue';
  paidAmount: number;
  overdueAmount: number;
  outstandingAmount: number;
  createdAt: Date;
}

export interface InvoiceJournalSummary {
  totalInvoices: number;
  totalAmount: number;
  paidAmount: number;
  overdueAmount: number;
  outstandingAmount: number;
  subtotalSum: number;
  taxSum: number;
}

export interface InvoiceJournalResponse {
  invoices: InvoiceJournalEntry[];
  summary: InvoiceJournalSummary;
  dateRange: {
    startDate: string | null;
    endDate: string | null;
  };
}

export interface MonthlyRevenueStats {
  month: number;
  invoiceCount: number;
  subtotalSum: number;
  taxSum: number;
  totalSum: number;
  paidSum: number;
  overdueSum: number;
  /** Einnahmen ohne Rechnung (Buchungsdatum im Monat). */
  otherIncomeSum?: number;
  otherIncomeCount?: number;
}

export interface CustomerStats {
  customerId: UUID;
  customerName: string;
  invoiceCount: number;
  totalRevenue: number;
  avgInvoiceAmount: number;
  /** Anteil aus Einnahmen ohne Rechnung am Umsatz. */
  otherIncome?: number;
}

export interface StatusDistribution {
  status: 'draft' | 'sent' | 'paid' | 'overdue';
  count: number;
  totalAmount: number;
}

export interface YearOverview {
  totalInvoices: number;
  totalSubtotal: number;
  totalTax: number;
  totalAmount: number;
  paidAmount: number;
  overdueAmount: number;
  avgInvoiceAmount: number;
  otherIncome?: number;
  otherIncomeCount?: number;
  /** Als bezahlt markierte Rechnungen des Rechnungsjahrs mit fehlenden oder zu niedrigen aktiven Zahlungsbuchungen. */
  incompletePaidInvoiceCount?: number;
}

export interface ReportingStatistics {
  year: number;
  monthlyRevenue: MonthlyRevenueStats[];
  topCustomers: CustomerStats[];
  statusDistribution: StatusDistribution[];
  yearOverview: YearOverview | null;
}

// ============================================================================
// EÜR Types
// ============================================================================

export type EuerEntryType = 'income' | 'expense';

export type EuerEntryCategory =
  /** Zahlungen auf eigene Rechnungen („Betriebseinnahmen (Rechnungen)“). */
  | 'operating_income'
  | 'other_income'
  | 'materials'
  | 'office'
  | 'software'
  | 'telecommunications'
  | 'travel'
  | 'vehicle'
  | 'marketing'
  | 'professional_services'
  | 'insurance'
  | 'bank_fees'
  | 'rent'
  | 'memberships'
  /** Nutzerseitig erfasste steuerliche Pauschalbeträge; Anspruch und Höhe werden nicht geprüft. */
  | 'allowance'
  | 'other_expense'
  /** Nur systemseitig über USt-Zahlungen: an das Finanzamt gezahlte Umsatzsteuer. */
  | 'vat_payment'
  /** Nur systemseitig über USt-Zahlungen: vom Finanzamt erstattete Umsatzsteuer. */
  | 'vat_refund';

/** USt-Behandlung einer EÜR-Buchung; null = USt-Angaben unvollständig (Altbestand). */
export type EuerVatTreatment = 'taxable' | 'exempt' | 'no_vat' | 'reverse_charge_eu' | 'reverse_charge_domestic';

/** Optionale USt-Angaben einer EÜR-Buchung (Phase 3). */
export interface EuerVatFields {
  /** Rechnungs-/Belegdatum, falls abweichend vom Zahlungsdatum (`entryDate`). */
  documentDate?: string | null;
  vatTreatment?: EuerVatTreatment | null;
  netAmount?: number | null;
  vatAmount?: number | null;
  /** Nur Ausgaben: Vorsteuer abziehbar. */
  inputTaxDeductible?: boolean | null;
}

export interface EuerEntry extends Timestamps, EuerVatFields {
  id: UUID;
  entryType: EuerEntryType;
  entryDate: Date;
  description: string;
  category: EuerEntryCategory;
  amount: number;
  taxRate: number;
  notes?: string;
  sourceType?: EuerEntrySourceType;
  sourceId?: UUID;
  externalReference?: string;
  /** Kundenbezug einer Einnahme ohne Rechnung. */
  customerId?: UUID;
  status?: 'active' | 'voided';
  correctionReason?: string;
  /** EÜR-Jahr nach § 11 EStG, falls abweichend vom Zahlungsjahr (nur USt-Zahlungen). */
  euerYear?: number | null;
  /** Art und Rechenweg eines Pauschalpostens (Kategorie „allowance“); ältere Posten haben keine Angaben. */
  allowanceKind?: EuerAllowanceKind | null;
  allowanceMethod?: EuerAllowanceMethod | null;
  /** Monatsanteil einer zeitanteiligen Pauschale. */
  allowanceSeriesId?: UUID | null;
  allowanceDetails?: EuerAllowanceDetails | null;
  /** Einkommensquelle einer Einnahme (SO-82); leer bei Ausgaben und älteren Posten. */
  incomeSourceId?: UUID | null;
}

/** Vom Nutzer gepflegte Einkommensquelle, z. B. „Website-Verkauf“. */
export interface IncomeSource {
  id: UUID;
  name: string;
  createdAt?: string;
  updatedAt?: string;
}

export type EuerAllowanceKind = 'home_office_day' | 'work_room_flat' | 'commute' | 'business_trip_km' | 'meals' | 'custom';
export type EuerAllowanceMethod = 'time_proportional' | 'per_unit' | 'one_time';
/** Gespeicherte Berechnungsgrundlage; alle Werte vom Nutzer eingetragen. */
export interface EuerAllowanceDetails {
  version: 1;
  /** Zuordnung: ganzes Jahr (31.12.), ein Monat (Monatsende) oder ein Datum. */
  period?: 'year' | 'month' | 'date';
  year?: number;
  month?: number;
  from?: string;
  to?: string;
  lines?: { key: string; label: string; quantity: number; multiplier?: number | null; rate: number }[];
  units?: number;
  countedUnits?: number;
  capUnits?: number | null;
  capAmount?: number | null;
  rawAmount?: number;
  annualAmount?: number;
  fromMonth?: number;
  toMonth?: number;
  monthAmount?: number;
  source?: string;
}

export type EuerEntrySourceType = 'manual' | 'invoice_payment' | 'receipt' | 'correction' | 'recurring_expense' | 'vat_payment';

/**
 * Fortgeschriebener Änderungsverlauf einer Rechnung. Die Einträge werden von
 * Datenbank-Triggern erzeugt und sind selbst nicht änderbar.
 */
export interface InvoiceHistoryEntry {
  id: UUID;
  invoiceId: UUID;
  invoiceNumber?: string;
  recordType: 'invoice' | 'item';
  action: 'created' | 'updated' | 'deleted';
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
  changedAt: Date;
  changedBy?: UUID | null;
}

export interface EuerEntryHistory {
  id: UUID;
  euerEntryId?: UUID;
  action: 'created' | 'updated' | 'voided';
  reason?: string;
  oldData?: Record<string, unknown>;
  newData?: Record<string, unknown>;
  changedAt: Date;
}

export interface EuerEntryPayload extends EuerVatFields {
  entryType: EuerEntryType;
  entryDate: Date | string;
  description: string;
  category: EuerEntryCategory;
  amount: number;
  taxRate?: number;
  notes?: string;
  sourceType?: EuerEntrySourceType;
  sourceId?: UUID;
  externalReference?: string;
  correctionReason?: string;
  customerId?: UUID | null;
  allowanceKind?: EuerAllowanceKind | null;
  allowanceMethod?: EuerAllowanceMethod | null;
  allowanceDetails?: EuerAllowanceDetails | null;
  incomeSourceId?: UUID | null;
}

export interface InvoicePaymentPayload {
  amount: number;
  entryDate: Date | string;
  notes?: string;
}

export interface InvoicePaymentResult {
  payment: EuerEntry;
  invoice: Invoice;
}

export interface InvoiceBulkPayment {
  invoiceId: UUID;
  amount: number;
  entryDate: Date | string;
  notes?: string;
}

export interface InvoiceBulkPaymentResult {
  processed: number;
  totalAmount: number;
  invoiceIds: UUID[];
}

// ============================================================================
// Fixed asset register types
// ============================================================================

export type FixedAssetStatus = 'active' | 'disposed';
export type DepreciationMethod = 'linear' | 'gwg' | 'pool' | 'digital';

export interface FixedAsset extends Timestamps {
  id: UUID;
  name: string;
  category: string;
  acquisitionDate: string;
  acquisitionCost: number;
  usefulLifeYears: number;
  depreciationMethod?: DepreciationMethod;
  /** Verknüpfte EÜR-Ausgabe des Kaufs; sie zählt dann nur über die AfA (Vorsteuer bleibt abziehbar). */
  purchaseEuerEntryId?: UUID | null;
  status: FixedAssetStatus;
  disposalDate?: string;
  notes?: string;
}

export interface FixedAssetPayload {
  name: string;
  category: string;
  acquisitionDate: string;
  acquisitionCost: number;
  usefulLifeYears: number;
  depreciationMethod?: DepreciationMethod;
  /** null löst die Verknüpfung. */
  purchaseEuerEntryId?: UUID | null;
  status?: FixedAssetStatus;
  disposalDate?: string;
  notes?: string;
}

// ============================================================================
// Receipt and local OCR Types
// ============================================================================

export type ReceiptOcrStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface ReceiptExtractedData {
  vendorName?: string;
  documentDate?: string;
  documentNumber?: string;
  netAmount?: number;
  taxAmount?: number;
  grossAmount?: number;
  taxRate?: number;
  currency?: string;
  suggestedCategory?: EuerEntryCategory;
  /** Ergebnis der Betragsprüfung der Erkennung: stimmig, nur Brutto oder kein Betrag. */
  amountCheck?: 'consistent' | 'partial' | 'missing';
  /** Hinweise der Erkennung, z. B. warum Netto/Steuer leer geblieben sind. */
  warnings?: string[];
}

export interface Receipt extends Timestamps {
  id: UUID;
  name: string;
  contentType: string;
  size: number;
  ocrStatus: ReceiptOcrStatus;
  ocrText?: string;
  ocrConfidence?: number;
  ocrError?: string;
  extractedData: ReceiptExtractedData;
  /** Original values produced by the latest OCR run, before manual corrections. */
  ocrExtractedData?: ReceiptExtractedData;
  linkedEuerEntryId?: UUID | null;
  /** Summe der aktiven EÜR-Zahlungen zu diesem Beleg (Teilzahlungen). */
  paidAmount?: number;
  /** Anzahl der aktiven EÜR-Zahlungen zu diesem Beleg. */
  paymentCount?: number;
  billedInvoiceId?: UUID | null;
  /** Only present when a receipt detail is requested. */
  content?: string;
}

export interface ReceiptPayload {
  name: string;
  content: string;
  contentType: string;
  size: number;
}

export interface ReceiptUpdatePayload {
  extractedData?: ReceiptExtractedData;
  ocrText?: string;
  linkedEuerEntryId?: UUID | null;
}

export interface ReceiptInvoicePayload {
  customerId: UUID;
  description: string;
  quantity?: number;
  unitPrice: number;
  taxRate: number;
  notes?: string;
}

export type IncomingEInvoiceFormat = 'XRechnung' | 'ZUGFeRD';
export type IncomingEInvoiceValidationStatus = 'validated' | 'rejected';

export interface IncomingEInvoice {
  id: UUID;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  format: IncomingEInvoiceFormat;
  validationStatus: IncomingEInvoiceValidationStatus;
  validationError?: string;
  invoiceNumber?: string;
  issueDate?: string;
  currency?: string;
  supplierName?: string;
  supplierTaxId?: string;
  buyerReference?: string;
  grossAmount?: number;
  extractedData: Record<string, unknown>;
  linkedCustomerId?: UUID;
  receivedAt: string;
  updatedAt: string;
  content?: string;
}

// ============================================================================
// Reminder Types
// ============================================================================

export type ReminderStage = 1 | 2 | 3;

export interface ReminderEligibility {
  invoiceId: UUID;
  invoiceNumber: string;
  customerId: UUID;
  customerName: string;
  dueDate: Date;
  total: number;
  paidAmount?: number;
  outstandingAmount?: number;
  currentStatus: InvoiceStatus;
  nextStage: ReminderStage;
  daysSinceDue: number;
  daysSinceLastReminder?: number;
  isEligible: boolean;
  nextEligibleDate?: Date;
}

// ============================================================================
// Support-Tickets (Control Plane) und E-Mail-Benachrichtigungen
// ============================================================================

export type SupportTicketStatus = 'open' | 'pending' | 'resolved' | 'closed';
export type SupportTicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type SupportTicketCategory = 'question' | 'bug' | 'billing' | 'feature' | 'other';

export interface SupportTicket {
  id: UUID;
  ticketNumber: number;
  reference: string;
  subject: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  category: SupportTicketCategory;
  source: 'customer_area' | 'fachapp' | 'admin';
  workspaceId: string | null;
  workspaceName: string | null;
  requesterEmail: string | null;
  requesterName: string | null;
  messageCount?: number;
  lastMessagePreview: string | null;
  lastCustomerMessageAt: string | null;
  lastAdminMessageAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupportMessage {
  id: UUID;
  ticketId: UUID;
  authorType: 'customer' | 'admin';
  authorName: string | null;
  authorEmail: string | null;
  body: string;
  createdAt: string;
}

export interface SupportTicketDetail {
  ticket: SupportTicket;
  messages: SupportMessage[];
  mail?: { sent: boolean; skipped?: boolean; error?: string | null } | null;
}

export interface SupportStatus {
  available: boolean;
  reason?: string;
}

/** Tarif und Abrechnung (Control Plane über die Fachapp), nur Workspace-Eigentümer. */
export interface AccountStatus {
  available: boolean;
  /** Nur der Eigentümer darf Tarif und Abrechnung verwalten. */
  canManage: boolean;
  /**
   * Workspace wurde in der Fachapp selbst angelegt (ohne Konto im Control
   * Plane): Tarif und Zahlung folgen später, bis dahin gibt es nichts zu verwalten.
   */
  billingPending?: boolean;
  reason?: string;
}

export interface AccountBillingProfile {
  legalName: string;
  contactName: string;
  billingEmail: string;
  vatId: string;
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
  countryCode: string;
  purchaseOrderRef: string;
}

export interface AccountSubscription {
  planId: string | null;
  planName: string | null;
  /** Stripe-Status, z. B. active, trialing, past_due, canceled. */
  status: string;
  /** Zugriffszustand des Control Plane, z. B. active, grace, suspended. */
  access: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  graceUntil: string | null;
  hasStripeCustomer: boolean;
  /** Kostenlose Zeit ohne Abo (Beta oder Testphase); `freeUntil` fehlt, solange die Beta läuft. */
  free?: boolean;
  freeUntil?: string | null;
  freeKind?: 'beta' | 'trial' | 'operator';
  /** Vorgemerkter Wechsel in einen kleineren Tarif (AGB 4.4): gilt ab `scheduledPlanAt`, bis dahin `planId`. */
  scheduledPlanId?: string | null;
  scheduledPlanName?: string | null;
  scheduledPlanAt?: string | null;
}

export interface AccountOverview {
  account: { email: string | null; name: string | null; status: string };
  subscription: AccountSubscription | null;
  limits: { maxWorkspaces: number | null; maxMembers: number | null } | null;
  entitlements: Record<string, boolean>;
  billingProfile: AccountBillingProfile | null;
  stripeConfigured: boolean;
  /** Tarifwechsel in der App gerade möglich (Abrechnung in der Fachapp, SO-92). Fehlt der Wert, wechselt man im Kundenportal. */
  planChange?: boolean;
  /** Stripe läuft im Testmodus, es wird nichts abgebucht. */
  testMode?: boolean;
  /** Vom Betreiber eingeräumter Rabatt in Prozent, 0 ohne. */
  ownDiscountPercent?: number;
  /** Beta-Teilnahme: dauerhaft discountPercent Rabatt. */
  beta?: { eligible: boolean; discountPercent: number };
  /** SO-53: Empfehlungslinks verfügbar. */
  referrals?: { available: boolean };
}

export interface AccountPlan {
  id: string;
  name: string;
  description: string;
  priceCents: number | null;
  currency: string;
  interval: string;
  maxWorkspaces: number | null;
  maxMembers: number | null;
  checkoutAvailable: boolean;
  /** Preis versteht sich zuzüglich Umsatzsteuer. */
  netPrice?: boolean;
}

export interface AccountPayment {
  id: string;
  planName: string | null;
  amountCents: number | null;
  currency: string;
  status: string;
  paidAt: string | null;
  invoiceUrl: string | null;
  invoicePdfUrl: string | null;
}

export interface NotificationSettings {
  jobsCompleted: boolean;
  invoiceDrafts: boolean;
  invoiceDraftDays: number;
  invoicesOverdue: boolean;
  digestHour: number;
  lastDigestAt: string | null;
  lastDigestError: string | null;
}

export interface NotificationSettingsPayload {
  jobsCompleted: boolean;
  invoiceDrafts: boolean;
  invoiceDraftDays: number;
  invoicesOverdue: boolean;
  digestHour: number;
}

export interface NotificationPreview {
  total: number;
  sections: Array<{ key: string; title: string; count: number; items: Array<{ title: string; subtitle?: string; meta?: string }> }>;
}

// ============================================================================
// Utility Types
// ============================================================================

/**
 * Make some properties optional
 */
export type PartialBy<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/**
 * Make some properties required
 */
export type RequiredBy<T, K extends keyof T> = Omit<T, K> & Required<Pick<T, K>>;

/**
 * Create input type for new entities (without id and timestamps)
 */
export type CreateInput<T> = Omit<T, 'id' | 'createdAt' | 'updatedAt'>;

/**
 * Create update input type (all fields optional except id)
 */
export type UpdateInput<T> = Partial<Omit<T, 'id'>> & { id: UUID };

// Öffentliche Registrierung (Control Plane)
export interface AuthConfig { signupAvailable: boolean }
export interface SignupPlan { id: string; name: string; description: string; priceCents: number | null; currency: string; interval: string }
export interface SignupConfig { registrationMode: string; inviteRequired: boolean; stripeConfigured: boolean; betaSignupEnabled?: boolean; betaSignupAvailable?: boolean; plans: SignupPlan[] }
export interface SignupStartPayload { email: string; name: string; planId?: string; inviteToken?: string; referralToken?: string; acceptTerms: boolean; acceptPrivacy: boolean }
export type SignupServerState = 'awaiting_payment' | 'creating_workspace' | 'invitation_sent' | 'failed'
export interface SignupVerifyResult { verified: boolean; next: 'checkout' | 'workspace' | 'awaiting_access' | 'setup' | 'login'; setupLink?: string; url?: string; statusToken?: string; statusTokenExpiresInSeconds?: number }
export interface SignupStatusResult { state: SignupServerState; setupLink?: string; url?: string; checkoutError?: boolean }
