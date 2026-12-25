import { normaliseIncomeCategory } from '../utils/euerIncomeCategory';
import { receiptGrossAmount } from '../utils/receiptPayments';
import { sameRecurrenceRule } from '../../backend/utils/jobRecurrenceRule.js';
import { generateUUID } from '../utils/uuid';
import type { JobRecurrence, JobRecurrenceRule, TerminologyProfile, WorkspaceResetOptions } from '../types';
import { getJobRecurrenceDates } from '../utils/jobRecurrence';
import { formatInvoiceNumberPattern, validateInvoiceNumberPattern } from '../utils/invoiceNumberPattern';
import { getTerminology } from '../utils/terminology';
import { calculateDocumentMoney } from '../../backend/utils/documentMoney.js';
import { IMPORT_RESOURCES, MAX_IMPORT_ROWS, isApplicable, planImport, planInvoiceCourses, reportRows, summariseImport } from '../../backend/utils/importPlanner.js';
import type { ImportPlan, PlannerContext, PlannerResource } from '../../backend/utils/importPlanner.js';
import type { MoneyItem } from '../../backend/utils/documentMoney.js';
import { normalizeDashboardPreferences } from '../utils/dashboardPreferences';
import { handleDemoCourses, type DemoCourses } from './demoCourses';
import { handleDemoNumberSeries, handleDemoShop, type DemoShop } from './demoShop';
import type { NumberSeries } from './shopApi';
import { demoDefaultTaxProfile, demoExtensionId, demoExtensionList, demoSeedTaxProfile, demoTaxesEnabled } from './demoFinance';
import { addDays, canAccessDemoFinance, demoExpenseDueDates, demoLevyFromRun, demoRunRecord, validateDemoExpense, validateDemoLevy, validateDemoTaxProfile, validateDemoVatPayment } from '../../backend/shared/financeDemo.js';
import { isRecurringExpenseDue, nextScheduleDate, occurrenceOnOrAfter } from '../../backend/shared/recurrence.js';
import { checkManualTransition } from '../../backend/shared/stateMachines.js';
import { jobBulkDeleteProblem, jobDeleteProblem, jobEditProblem } from '../../backend/shared/jobChangeRules.js';
import { quoteStatusAfterJobConversion, quoteToJobData, quoteToJobProblem } from '../../backend/shared/quoteToJob.js';
import { toJobDayValue } from '../utils/invoicePeriod';
import { calendarToday } from '../../backend/shared/calendarToday.js';
import { invoiceDueDate, quoteValidUntil } from '../../backend/shared/documentDates.js';
import { getExtensionDefinition } from '../../backend/shared/extensions.js';
import type { ForecastResult, LevyPayment, RecurringExpense, RecurringExpenseRun, TaxProfile, WorkspaceExtension } from '../types/finance';
import { buildForecast } from '../../backend/shared/forecast/index.js';
import { euerAttributionYear, paymentDueDate, vatPeriodKeyFor } from '../../backend/shared/vat/periods.js';
import { computeVat } from '../../backend/shared/vat/index.js';
import { normalizeEuerVatFields } from '../../backend/utils/euerVatValidation.js';
import { EUER_ALLOWANCE_KINDS, INCOME_TAX_ITEM_KINDS, dueSeriesMonths, getAllowanceDefinition } from '../../backend/shared/allowances.js';
import { allowanceSeriesMonthEntry, validateAllowanceSeries } from '../../backend/shared/allowanceSeries.js';
import { resolveTaxParams } from '../../backend/shared/taxParams/index.js';
import { validateCompanyFormats, validateCompanyRequiredFields } from '../../backend/shared/companyValidation.js';

type DemoRecord = Record<string, unknown> & { id: string };
class DemoApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string) {
    super(message);
    this.name = 'DemoApiError';
  }
}
type DemoCourseAction = {
  action: 'create' | 'assign';
  jobId: string | null;
  date: string;
  title: string;
  description: string;
  hoursWorked: number;
  hourlyRate: number;
  itemOrder: number;
};

interface DemoState {
  customers: DemoRecord[];
  invoices: DemoRecord[];
  recurringInvoices: DemoRecord[];
  quotes: DemoRecord[];
  jobs: DemoRecord[];
  materialTemplates: DemoRecord[];
  hourlyRates: DemoRecord[];
  yearlyInvoiceStartNumbers: DemoRecord[];
  calendarEvents: DemoRecord[];
  workLocationDays: DemoRecord[];
  euerEntries: DemoRecord[];
  euerForecasts?: DemoRecord[];
  euerAllowanceSeries?: DemoRecord[];
  incomeTaxItems?: DemoRecord[];
  incomeSources: DemoRecord[];
  euerEntryHistory: DemoRecord[];
  invoiceHistory: DemoRecord[];
  fixedAssets: DemoRecord[];
  receipts: DemoRecord[];
  incomingEInvoices: DemoRecord[];
  /** Workspacegebundene Entsprechungen der fünf Finanzmodul-Tabellen. */
  extensions?: WorkspaceExtension[];
  taxProfiles?: TaxProfile[];
  recurringExpenses?: RecurringExpense[];
  recurringExpenseRuns?: (RecurringExpenseRun & { snapshot?: Record<string, unknown> })[];
  levyPayments?: LevyPayment[];
  vatPayments?: DemoRecord[];
  /** „Kurse & Unterricht“; entsteht mit Beispielen beim ersten Öffnen. */
  courses?: DemoCourses;
  /** „Shop-Anbindung“; entsteht mit Beispielen beim ersten Öffnen. */
  shop?: DemoShop;
  numberSeries?: NumberSeries[];
  /** Importläufe mit den angelegten bzw. geänderten Datensätzen (für „Rückgängig“). */
  importRuns?: DemoRecord[];
  /** Originaldokumente übernommener Rechnungen, je Rechnungs-ID. */
  invoiceOriginals?: Record<string, DemoRecord>;
  company: DemoRecord;
  workspaceSetup?: DemoRecord;
  seedProfile?: TerminologyProfile;
  seedVersion?: number;
  /** Zeitpunkt der Erzeugung – Grundlage für die Alterungsprüfung. */
  seededAt?: string;
  /** true, sobald der Besucher selbst etwas geändert hat (siehe saveState). */
  touched?: boolean;
  financeSeedVersion?: number;
}

const STORAGE_KEY = 'solooffice-demo-data-v1';
const ACTIVE_WORKSPACE_STORAGE_KEY = 'solooffice-demo-active-workspace-v1';
const DASHBOARD_PREFERENCES_STORAGE_KEY = 'solooffice-demo-dashboard-preferences-v1';
const DEMO_TAKEOVER_STORAGE_KEY = 'solooffice-demo-takeover-v1';
export const DEMO_DEFAULT_WORKSPACE_ID = 'demo-workspace';

export const isDemoMode = import.meta.env.VITE_DEMO_MODE === 'true';

export function getDemoActiveWorkspaceId(): string {
  if (typeof localStorage === 'undefined') return DEMO_DEFAULT_WORKSPACE_ID;
  return localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY) || DEMO_DEFAULT_WORKSPACE_ID;
}

export function setDemoActiveWorkspaceId(workspaceId: string): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, workspaceId);
}

function getDemoDataStorageKey(): string {
  const workspaceId = getDemoActiveWorkspaceId();
  return workspaceId === DEMO_DEFAULT_WORKSPACE_ID ? STORAGE_KEY : `${STORAGE_KEY}:${workspaceId}`;
}

function demoTakeoverStorageKey(): string {
  return `${DEMO_TAKEOVER_STORAGE_KEY}:${getDemoActiveWorkspaceId()}`;
}

function readDemoTakeover(state: DemoState): DemoRecord | null {
  if (typeof sessionStorage !== 'undefined') {
    const saved = sessionStorage.getItem(demoTakeoverStorageKey());
    if (saved) {
      try { return JSON.parse(saved) as DemoRecord; } catch { sessionStorage.removeItem(demoTakeoverStorageKey()); }
    }
  }
  // Importläufe aus älteren Demo-Versionen sperren den Start ebenfalls.
  if (state.importRuns?.length) {
    return {
      id: `demo-legacy-${getDemoActiveWorkspaceId()}`, status: 'open', startedBy: null,
      startedAt: String(state.importRuns[0].createdAt || isoDate()), completedBy: null,
      completedAt: null, progressRevision: 1, legacyBackfill: true,
    };
  }
  return null;
}

function demoTakeoverCategoriesKey(): string {
  return `${demoTakeoverStorageKey()}:categories`;
}

function readDemoTakeoverCategories(): Record<string, DemoRecord> {
  if (typeof sessionStorage === 'undefined') return {};
  try { return JSON.parse(sessionStorage.getItem(demoTakeoverCategoriesKey()) || '{}') as Record<string, DemoRecord>; }
  catch { sessionStorage.removeItem(demoTakeoverCategoriesKey()); return {}; }
}

function writeDemoTakeoverCategories(categories: Record<string, DemoRecord>): void {
  if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(demoTakeoverCategoriesKey(), JSON.stringify(categories));
}

function stableDemoValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableDemoValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value as DemoRecord).sort().map(key => [key, stableDemoValue((value as DemoRecord)[key])]));
  return value;
}

function demoDigest(value: unknown): string {
  const withoutDisplayValues = value && typeof value === 'object' ? { ...(value as DemoRecord) } : value;
  const plan = withoutDisplayValues && typeof withoutDisplayValues === 'object' ? (withoutDisplayValues as DemoRecord).plan as DemoRecord | undefined : undefined;
  if (plan && Array.isArray(plan.entries)) {
    (withoutDisplayValues as DemoRecord).plan = {
      ...plan,
      entries: plan.entries.map(entry => {
        const executionEntry = { ...(entry as DemoRecord) };
        delete executionEntry.previewValues;
        delete executionEntry.conflict;
        return executionEntry;
      }),
    };
  }
  const source = JSON.stringify(stableDemoValue(withoutDisplayValues));
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < source.length; index += 1) {
    first = Math.imul(first ^ source.charCodeAt(index), 0x01000193) >>> 0;
    second = Math.imul(second ^ source.charCodeAt(index), 0x85ebca6b) >>> 0;
  }
  return `${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`.repeat(4);
}

// Bei Änderungen am Seed erhöhen – gespeicherte Zustände älterer Fassungen
// werden dadurch beim nächsten Laden neu aufgebaut.
const DEMO_SEED_VERSION = 11;

// Betriebsart und Rechtsform gehören zu den Pflichtfeldern der Firmendaten
// (validateCompanyRequiredFields). Fehlen sie, scheitert das Speichern jedes
// Bereichs – also auch der Darstellung – mit einem Hinweis auf die Firmendaten.
const demoCompanyTaxDefaults = {
  taxBusinessType: 'freelance' as const,
  legalForm: 'sole_proprietorship' as const,
};

// Tätigkeitsprofil → Betriebsart, zum Vergleich mit dem Demo-Unternehmen.
const businessKindToTaxBusinessType: Record<string, string> = {
  teacher: 'freelance', freelance: 'freelance', artist: 'freelance',
  commercial: 'commercial', craft_a: 'commercial', craft_b: 'commercial',
};
const DEMO_FINANCE_SEED_VERSION = 4;

/**
 * Nach dieser Zeit gelten die Demodaten als veraltet.
 *
 * Die Daten werden relativ zu „heute" erzeugt, aber im localStorage
 * eingefroren. Ohne Alterungsprüfung sähe ein wiederkehrender Besucher nach
 * Wochen einen leeren Kalender, längst überfällige Rechnungen und eine EÜR
 * ohne aktuelle Buchungen.
 */
const DEMO_MAX_AGE_DAYS = 14;

/**
 * Wahr, wenn die gespeicherten Demodaten veraltet sind, der Besucher aber
 * selbst etwas geändert hat. Dann wird NICHT automatisch neu aufgebaut – seine
 * Arbeit soll nicht unangekündigt verschwinden. Die Oberfläche kann darauf
 * einen Hinweis mit Angebot zum Zurücksetzen stützen.
 */
let demoDataStale = false;

/**
 * Ob die gerade laufende Anfrage den Zustand im Auftrag des Besuchers ändert.
 * Wird zu Beginn jeder Anfrage gesetzt und von saveState ausgewertet.
 */
let currentRequestMutates = false;

/**
 * Ob eine Anfrage als Änderung *des Besuchers* zählt.
 *
 * Nicht jede schreibende Anfrage ist eine Nutzeraktion: Das Dashboard markiert
 * beim Laden automatisch überfällige Rechnungen (Dashboard.tsx). Würde das als
 * Änderung zählen, wäre jeder Zustand Sekunden nach dem ersten Aufruf „berührt"
 * und die Auffrischung der Demodaten könnte nie greifen.
 *
 * Deshalb: Anlegen, Löschen und Teiländerungen zählen immer. Ein PUT zählt nur,
 * wenn es mehr als den Status setzt – reine Statuswechsel stammen in aller
 * Regel aus dieser automatischen Wartung.
 */
function isUserEdit(method: string, body: Record<string, unknown>): boolean {
  if (method === 'GET') return false;
  if (method === 'PUT') {
    const keys = Object.keys(body || {});
    return keys.length > 0 && keys.some(key => key !== 'status');
  }
  return true;
}

export function isDemoDataStale(): boolean {
  return demoDataStale;
}

function ageInDays(iso: unknown): number {
  const parsed = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(parsed)) return Number.POSITIVE_INFINITY;
  return (Date.now() - parsed) / 86400000;
}

interface DemoProfileFixture {
  primaryColor: string;
  secondaryColor: string;
  names: string[];
  workTitles: string[];
  workDescription: string;
}

const demoProfileFixtures: Record<TerminologyProfile, DemoProfileFixture> = {
  customers: {
    primaryColor: '#2563eb', secondaryColor: '#64748b',
    names: ['Musterkunde GmbH', 'Kolkman & Partner', 'Beispiel Handwerk', 'Nordlicht Design', 'Hanseatische Beratung', 'Berg & Tal Immobilien', 'Studio Morgenrot', 'Klarwerk Solutions'],
    workTitles: ['Website-Relaunch', 'Elektroinstallation', 'Wartungsvertrag', 'Marketingkonzept', 'Fotoproduktion', 'Support-Paket', 'Umzugsplanung', 'Jahresbetreuung'],
    workDescription: 'Konzeption, Umsetzung und Abstimmung vor Ort',
  },
  mandants: {
    primaryColor: '#7c3aed', secondaryColor: '#6d5bbd',
    names: ['Kanzlei Müller', 'Praxisgemeinschaft Weber', 'Steuerberatung Schneider', 'Notariat Albrecht', 'Hansen Architektur', 'Meyer & Kollegen', 'Linden Apotheke', 'Büro am Markt'],
    workTitles: ['Jahresabschluss 2025', 'Steuererklärung', 'Gründungsberatung', 'Lohnbuchhaltung', 'Betriebsprüfung', 'Vertragsprüfung', 'Finanzplanung', 'Laufende Beratung'],
    workDescription: 'Beratung und Prüfung der Unterlagen',
  },
  patients: {
    primaryColor: '#0f9f9a', secondaryColor: '#4b7f7b',
    names: ['Anna Müller', 'Jonas Weber', 'Sofia Schneider', 'Paul Hoffmann', 'Mia Fischer', 'Emil Wagner', 'Lina Becker', 'Noah Krause'],
    workTitles: ['Erstuntersuchung', 'Kontrolltermin', 'Therapieplanung', 'Behandlung', 'Nachsorge', 'Diagnostik', 'Beratungsgespräch', 'Folgetermin'],
    workDescription: 'Erstgespräch und Behandlung',
  },
  students: {
    primaryColor: '#f97316', secondaryColor: '#b45309',
    names: ['Lena Schneider', 'Maximilian Weber', 'Schulträger Berlin', 'Förderverein Nord', 'Noah Hoffmann', 'Mia Fischer', 'Bildungswerk Mitte', 'Kurszentrum West'],
    workTitles: ['Deutsch-Kurs B2', 'Mathematik-Nachhilfe', 'Prüfungsvorbereitung', 'Ferienkurs', 'Integrationskurs', 'Lernbegleitung', 'Elternberatung', 'Abschlussprüfung'],
    workDescription: 'Kurseinheit mit Vor- und Nachbereitung',
  },
  clients: {
    primaryColor: '#db3764', secondaryColor: '#9f365c',
    names: ['Sarah König', 'Beratungsstelle Neustart', 'Daniel Richter', 'Familienhilfe West', 'Aylin Yilmaz', 'Projekt Zukunft', 'Thomas Neumann', 'Anlaufstelle Mitte'],
    workTitles: ['Erstberatung', 'Sozialberatung', 'Coaching', 'Fallbesprechung', 'Orientierungsgespräch', 'Begleitung', 'Gruppenangebot', 'Abschlussgespräch'],
    workDescription: 'Beratungsgespräch mit Zusammenfassung',
  },
};

function seedDemoFinance(state: DemoState): void {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const year = Number(today.slice(0, 4));
  const vatRates = resolveTaxParams(year).params.vat;
  const acceptedAt = new Date().toISOString();
  state.extensions = demoExtensionList({
    taxesAcceptedAt: acceptedAt,
    jobTrackingEnabled: state.company.jobTrackingEnabled,
    quotesEnabled: state.company.quotesEnabled,
    reportingEnabled: state.company.reportingEnabled,
  }).map(extension => extension.id === 'courses' && state.seedProfile === 'students' ? { ...extension, enabled: true } : extension);
  const profile = demoSeedTaxProfile(year, year);
  profile.disclaimerAcceptedAt = acceptedAt;
  profile.churchTaxLiable = null;
  profile.churchTaxConsentAt = null;
  profile.pensionNoticeMonthly = 600;
  profile.pensionMode = 'notice';
  profile.vatStatus = 'regular';
  profile.vatPeriod = 'quarterly';
  profile.vatAccounting = null;
  profile.vatPermanentExtension = false;
  profile.vatSpecialPrepayment = null;
  profile.previousYearVatLiability = null;
  state.taxProfiles = [profile];

  const makeExpense = (name: string, category: string, amount: number, startDate: string,
    options: Partial<RecurringExpense> = {}): RecurringExpense => ({
    id: generateUUID(), name, counterparty: 'Beispielanbieter', category, amountGross: amount, taxRate: vatRates.standardRate,
    interval: 'monthly', intervalCount: 1, intervalUnit: 'months', startDate, endDate: null,
    noticePeriodDays: 30, cancelledOn: null, status: 'active', pauses: [], priceChanges: [],
    automaticBooking: false, scope: 'business', levyKind: null, linkedReceiptId: null, notes: '',
    nextDueDate: startDate, createdAt: acceptedAt, updatedAt: acceptedAt, ...options,
  });
  const futurePrice = new Date(now.getFullYear(), now.getMonth() + 2, 1);
  const futurePriceDate = `${futurePrice.getFullYear()}-${String(futurePrice.getMonth() + 1).padStart(2, '0')}-01`;
  const expenses: RecurringExpense[] = [
    makeExpense('Raummiete', 'rent', 920, `${year}-01-01`, { priceChanges: [{ validFrom: futurePriceDate, amountGross: 960 }] }),
    makeExpense('Software-Abo aus der EU', 'software', 85, `${year}-01-01`, { taxRate: vatRates.standardRate }),
    makeExpense('Telefon', 'telecommunications', 39, `${year}-01-01`, { taxRate: vatRates.standardRate, cancelledOn: today, endDate: addDays(today, 30) }),
    makeExpense('Berufshaftpflicht', 'insurance', 28, `${year}-01-01`, { taxRate: 0, status: 'paused', pauses: [{ from: `${year}-07-01`, until: `${year}-07-31` }] }),
    makeExpense('Fachzeitschrift', 'memberships', 24, `${year}-01-01`, { taxRate: vatRates.reducedRate, status: 'paused', pauses: [{ from: `${year}-08-01`, until: null }] }),
    ...([
      ['kv', 'Krankenversicherung laut Bescheid', profile.healthNoticeMonthly],
      ['pv', 'Pflegeversicherung laut Bescheid', profile.careNoticeMonthly],
      ['rv', 'Rentenversicherung laut Bescheid', profile.pensionNoticeMonthly],
    ] as const).filter(([, , amount]) => Number(amount) > 0).map(([kind, name, amount]) => makeExpense(name, kind, Number(amount), `${year}-01-15`, {
      counterparty: 'Beispielkasse / Rentenversicherung', taxRate: null, scope: 'private_levy', levyKind: kind,
    })),
  ];
  state.recurringExpenses = expenses;
  state.recurringExpenseRuns = [];
  state.levyPayments = [];
  state.vatPayments = [];
  // Synthetische EÜR-Zahlungseingänge und bestätigte betriebliche Läufe
  // erzeugen eine vollständige, konsistente Forecast-Historie.
  const monthsElapsed = Number(today.slice(5, 7));
  // Honorare verteilen sich auf die ersten Beispielkunden, damit „Top-Kunden“
  // in der Übersicht nicht leer bleibt.
  const incomeCustomers = (state.customers || []).slice(0, 4);
  const incomeCustomerId = (index: number) => incomeCustomers.length
    ? incomeCustomers[[0, 1, 0, 2, 0, 1, 3][index % 7] % incomeCustomers.length].id : null;
  state.euerEntries = Array.from({ length: Math.max(0, monthsElapsed - 1) }, (_, index) => {
    const month = String(index + 1).padStart(2, '0');
    const entry = {
      id: generateUUID(), entryType: 'income', entryDate: `${year}-${month}-05`, documentDate: `${year}-${month}-01`,
      description: 'Beispielhonorar Unterricht', category: 'other_income', amount: 4500, taxRate: vatRates.standardRate, customerId: incomeCustomerId(index),
      vatTreatment: 'taxable', netAmount: Math.round((4500 / (1 + vatRates.standardRate / 100) + Number.EPSILON) * 100) / 100,
      vatAmount: Math.round((4500 - 4500 / (1 + vatRates.standardRate / 100) + Number.EPSILON) * 100) / 100, inputTaxDeductible: null,
      sourceType: 'manual', status: 'active', notes: 'Zahlungseingang laut Kontoauszug',
      createdAt: `${year}-${month}-05T09:00:00.000Z`, updatedAt: `${year}-${month}-05T09:00:00.000Z`,
    };
    return entry;
  });
  state.euerEntryHistory = [];
  const currentMonthNumber = Number(today.slice(5, 7));
  for (const expense of expenses) {
    for (let monthNumber = 1; monthNumber < currentMonthNumber; monthNumber += 1) {
      const dueDate = `${year}-${String(monthNumber).padStart(2, '0')}-${expense.scope === 'private_levy' ? '15' : '01'}`;
      if (!isRecurringExpenseDue(expense, dueDate)) continue;
      const run = demoRunRecord(expense, dueDate, generateUUID());
      run.status = 'confirmed';
      run.paidOn = dueDate;
      if (run.scope === 'business') {
        const category = String(run.snapshot.category);
        const treatment = category === 'insurance' ? 'no_vat' : category === 'software' ? 'reverse_charge_eu' : 'taxable';
        const rate = Number(run.snapshot.taxRate || 0);
        const gross = Number(run.snapshot.amount);
        const netAmount = treatment === 'reverse_charge_eu' ? gross : treatment === 'no_vat' ? gross : Math.round((gross / (1 + rate / 100) + Number.EPSILON) * 100) / 100;
        const vatAmount = treatment === 'reverse_charge_eu' ? Math.round((netAmount * rate / 100 + Number.EPSILON) * 100) / 100
          : treatment === 'no_vat' ? 0 : Math.round((gross - netAmount + Number.EPSILON) * 100) / 100;
        const entry = {
          id: generateUUID(), entryType: 'expense', entryDate: dueDate, description: run.snapshot.name,
          documentDate: dueDate, category: run.snapshot.category, amount: gross, taxRate: rate,
          vatTreatment: treatment, netAmount, vatAmount, inputTaxDeductible: treatment === 'no_vat' ? false : true,
          sourceType: 'recurring_expense', sourceId: run.id, status: 'active', notes: 'Aus Fixkosten übernommen',
          createdAt: `${dueDate}T09:00:00.000Z`, updatedAt: `${dueDate}T09:00:00.000Z`,
        };
        run.euerEntryId = entry.id;
        state.euerEntries.push(entry);
        state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'created', reason: 'Beispiel-Fixkostenlauf bestätigt',
          oldData: null, newData: { ...entry }, changedAt: `${dueDate}T09:00:00.000Z` });
      }
      state.recurringExpenseRuns.push(run);
    }
    const currentDueDate = `${today.slice(0, 7)}-${expense.scope === 'private_levy' ? '15' : '01'}`;
    if (isRecurringExpenseDue(expense, currentDueDate)) {
      state.recurringExpenseRuns.push(demoRunRecord(expense, currentDueDate, generateUUID()));
    }
  }
  for (let monthNumber = 1; monthNumber < currentMonthNumber; monthNumber += 1) {
    const month = String(monthNumber).padStart(2, '0');
    for (const [kind, amount] of [['kv', profile.healthNoticeMonthly], ['pv', profile.careNoticeMonthly], ['rv', profile.pensionNoticeMonthly]] as const) {
      if (!(Number(amount) > 0)) continue;
      state.levyPayments.push({ id: generateUUID(), kind, year, period: `${year}-${month}`, dueDate: `${year}-${month}-15`,
        paidOn: `${year}-${month}-15`, amount: Number(amount), source: 'notice', expenseRunId: null, notes: 'Zahlung laut Steuerbescheid' });
    }
  }
  for (const run of state.recurringExpenseRuns.filter(item => item.scope === 'private_levy' && item.status === 'confirmed')) {
    const kind = expenses.find(expense => expense.id === run.expenseId)?.levyKind;
    const payment = state.levyPayments.find(item => item.kind === kind && item.period === run.dueDate.slice(0, 7));
    if (payment) run.levyPaymentId = payment.id;
  }
  // Altbuchungen bleiben sichtbar unvollständig, damit der Schätzhinweis in der Demo prüfbar ist.
  state.euerEntries.push(
    { id: generateUUID(), entryType: 'income', entryDate: `${year}-05-18`, documentDate: `${year}-05-15`, description: 'Beispielhonorar Workshop (7 %)', category: 'other_income', amount: 1070, customerId: incomeCustomerId(3),
      taxRate: vatRates.reducedRate, vatTreatment: 'taxable', netAmount: 1000,
      vatAmount: Math.round((1000 * vatRates.reducedRate / 100 + Number.EPSILON) * 100) / 100, inputTaxDeductible: null, sourceType: 'manual', status: 'active', notes: 'Halbtagesworkshop für Bildungsträger' },
    { id: generateUUID(), entryType: 'income', entryDate: `${year}-09-03`, documentDate: `${year}-09-01`, description: 'Beispielhonorar mit offenem Steuervorschlag', category: 'other_income', amount: 1190,
      taxRate: vatRates.standardRate, sourceType: 'manual', status: 'active', notes: 'Steuersatz noch bestätigen' },
    { id: generateUUID(), entryType: 'expense', entryDate: `${year}-09-04`, documentDate: `${year}-09-02`, description: 'Kleinausgabe ohne Steuersatz', category: 'other_expense', amount: 42,
      taxRate: 0, sourceType: 'manual', status: 'active', notes: 'Quittung ohne ausgewiesene Umsatzsteuer' },
  );
  state.vatPayments = [
    { id: generateUUID(), kind: 'advance', taxYear: year, periodKey: `${year}-Q1`, dueDate: `${year}-04-10`, paidOn: `${year}-04-10`, amount: 1500, euerEntryId: null, source: 'manual', notes: 'Umsatzsteuer-Vorauszahlung 1. Quartal' },
    { id: generateUUID(), kind: 'advance', taxYear: year, periodKey: `${year}-Q2`, dueDate: `${year}-07-10`, paidOn: `${year}-07-10`, amount: 1500, euerEntryId: null, source: 'manual', notes: 'Umsatzsteuer-Vorauszahlung 2. Quartal' },
  ];
  state.vatPayments.forEach(payment => syncDemoVatPaymentEntry(state, payment, profile));
  state.financeSeedVersion = DEMO_FINANCE_SEED_VERSION;
}

/** Spiegel von normalizeAllowanceFields (Backend): Rechenweg nur an Pauschalposten. */
function validateDemoAllowanceFields(data: DemoRecord) {
  const kind = data.allowanceKind ?? null, method = data.allowanceMethod ?? null, details = data.allowanceDetails ?? null;
  if (data.allowanceSeriesId) throw new Error('Monatsanteile zeitanteiliger Pauschalen werden über die Pauschale selbst verwaltet.');
  if (kind === null && method === null && details === null) return;
  if (data.category !== 'allowance' || data.entryType !== 'expense') throw new Error('Rechenweg-Angaben sind nur bei Pauschalen als Ausgabe möglich.');
  if (!(EUER_ALLOWANCE_KINDS as readonly string[]).includes(String(kind))) throw new Error('Ungültige Art der Pauschale.');
  if (!getAllowanceDefinition(String(kind))!.methods.includes(method as 'per_unit') || method === 'time_proportional') throw new Error('Der Rechenweg passt nicht zur Art der Pauschale.');
}

function todayLocal(timeZone?: string): string {
  if (timeZone) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date()).map(part => [part.type, part.value]));
      return `${parts.year}-${parts.month}-${parts.day}`;
    } catch {
      // Auf die lokale Gerätezeit zurückfallen, falls eine alte Demo-Zeitzone ungültig ist.
    }
  }
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function syncDemoVatPaymentEntry(state: DemoState, payment: DemoRecord, profile?: TaxProfile, action: 'sync' | 'void' = 'sync'): void {
  state.euerEntries ||= [];
  state.euerEntryHistory ||= [];
  const existing = state.euerEntries.find(entry => entry.sourceType === 'vat_payment' && entry.sourceId === payment.id && entry.status !== 'voided');
  if (action === 'void' || !payment.paidOn) {
    if (existing) {
      const oldData = { ...existing };
      existing.status = 'voided';
      existing.correctionReason = 'USt-Zahlung gelöscht oder Zahlung zurückgesetzt';
      existing.updatedAt = isoDate();
      state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: existing.id, action: 'voided', reason: existing.correctionReason,
        oldData, newData: null, changedAt: isoDate() });
    }
    payment.euerEntryId = null;
    return;
  }
  const profileForYear = profile || state.taxProfiles?.find(item => item.year === Number(String(payment.paidOn).slice(0, 4))) || demoDefaultTaxProfile(Number(String(payment.paidOn).slice(0, 4)));
  const attribution = euerAttributionYear({ kind: payment.kind as 'advance' | 'special_prepayment' | 'annual_payment' | 'refund',
    periodKey: payment.periodKey as string | null, paidOn: String(payment.paidOn) }, { permanentExtension: profileForYear.vatPermanentExtension });
  const refund = payment.kind === 'refund';
  const next = { id: existing?.id || generateUUID(), entryType: refund ? 'income' : 'expense', entryDate: String(payment.paidOn),
    documentDate: String(payment.paidOn), description: refund ? 'Umsatzsteuer-Erstattung' : 'Umsatzsteuerzahlung an das Finanzamt',
    category: refund ? 'vat_refund' : 'vat_payment', amount: Number(payment.amount), taxRate: 0, vatTreatment: 'no_vat',
    netAmount: Number(payment.amount), vatAmount: 0, inputTaxDeductible: refund ? null : false, sourceType: 'vat_payment', sourceId: payment.id,
    status: 'active', euerYear: attribution.year === Number(String(payment.paidOn).slice(0, 4)) ? null : attribution.year,
    createdAt: existing?.createdAt || isoDate(), updatedAt: isoDate(), notes: payment.notes || '' } as DemoRecord;
  if (existing) {
    const oldData = { ...existing };
    Object.assign(existing, next);
    state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: existing.id, action: 'updated', reason: 'USt-Zahlung aktualisiert', oldData,
      newData: { ...existing }, changedAt: isoDate() });
  } else {
    state.euerEntries.push(next);
    state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: next.id, action: 'created', reason: 'USt-Zahlung erfasst', oldData: null,
      newData: { ...next }, changedAt: isoDate() });
  }
  payment.euerEntryId = next.id;
}

function demoSlug(value: string): string {
  return value.toLocaleLowerCase('de-DE')
    .replace(/[äöü]/g, character => ({ ä: 'ae', ö: 'oe', ü: 'ue' })[character] || character)
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '');
}

function demoCustomerType(name: string): 'person' | 'organization' {
  return /(gmbh|gbr|ag\b|kg\b|partner|handwerk|design|beratung|immobilien|solutions|verein|werk|zentrum|stelle|hilfe|projekt|kanzlei|praxis|steuerberatung|notariat|architektur|apotheke|büro|schulträger|förderverein|bildungswerk)/i.test(name)
    ? 'organization'
    : 'person';
}

function enrichDemoState(state: DemoState, profile: TerminologyProfile): DemoState {
  const fixture = demoProfileFixtures[profile] || demoProfileFixtures.customers;
  const cities = ['Berlin', 'Hamburg', 'München', 'Köln', 'Leipzig', 'Bremen', 'Dresden', 'Freiburg'];
  const streets = ['Hauptstraße', 'Marktplatz', 'Werkstraße', 'Gartenweg', 'Bahnhofstraße', 'Rosenweg', 'Lindenallee', 'Am Stadtpark'];

  const customers: DemoRecord[] = fixture.names.map((name, index) => ({
    id: generateUUID(),
    customerNumber: String(1001 + index),
    name,
    customerType: demoCustomerType(name),
    email: `${demoSlug(name)}@demo.solooffice.de`,
    address: `${streets[index % streets.length]} ${12 + index}`,
    city: cities[index % cities.length],
    postalCode: String(10115 + index * 137).slice(0, 5),
    country: 'Deutschland',
    phone: `+49 ${30 + index} ${123456 + index * 11111}`,
    createdAt: isoDate(-(35 - index * 3)),
  }));

  const customerAt = (index: number) => customers[index % customers.length];
  const makeItem = (description: string, unitPrice: number, quantity: number, order: number): DemoRecord => ({
    id: generateUUID(), description, quantity, unitPrice, taxRate: 19, total: quantity * unitPrice, order,
  });

  const invoices: DemoRecord[] = Array.from({ length: 10 }, (_, index) => {
    const customer = customerAt(index);
    const items = [
      makeItem(fixture.workTitles[index % fixture.workTitles.length], 240 + index * 45, (index % 3) + 1, 0),
      ...(index % 2 === 0 ? [makeItem('Zusatzleistung und Dokumentation', 85 + index * 10, 1, 1)] : []),
    ];
    const totals = calculateItems(items);
    // Zahlungsziel 14 Tage; „Überfällig“ nur mit Fälligkeit in der Vergangenheit.
    const baseStatus = (['draft', 'sent', 'paid', 'overdue'][index % 4]);
    const issueOffset = (index === 6 ? -365 : 0) - (index * 4 + 1) - (baseStatus === 'overdue' ? 30 : 0);
    const dueOffset = issueOffset + 14;
    return {
      id: generateUUID(), invoiceNumber: `RE-${yearOf(issueOffset)}-${String(index + 1).padStart(3, '0')}`,
      customerId: customer.id, customerName: customer.name,
      issueDate: isoDate(issueOffset), dueDate: isoDate(dueOffset),
      ...totals,
      status: baseStatus === 'sent' && dueOffset < 0 ? 'overdue' : baseStatus, notes: fixture.workDescription,
      createdAt: isoDate(issueOffset),
    };
  });

  const quotes: DemoRecord[] = Array.from({ length: 6 }, (_, index) => {
    const customer = customerAt(index + 2);
    const items = [makeItem(fixture.workTitles[(index + 2) % fixture.workTitles.length], 680 + index * 95, (index % 2) + 1, 0)];
    const totals = calculateItems(items);
    return {
      id: generateUUID(), quoteNumber: `AN-${yearOf(-(index * 6 + 2))}-${String(index + 1).padStart(3, '0')}`,
      customerId: customer.id, customerName: customer.name, issueDate: isoDate(-(index * 6 + 2)), validUntil: isoDate(index === 4 ? -3 : 20 - index * 2),
      ...totals, status: (['draft', 'sent', 'accepted', 'rejected', 'expired', 'billed'][index]),
      notes: fixture.workDescription, createdAt: isoDate(-(index * 6 + 2)),
    };
  });

  const jobs: DemoRecord[] = Array.from({ length: 8 }, (_, index) => {
    const customer = customerAt(index + 1);
    return {
      id: generateUUID(), jobNumber: `AU-${yearOf(index - 3)}-${String(index + 1).padStart(3, '0')}`,
      customerId: customer.id, customerName: customer.name, customerAddress: customer.address,
      title: fixture.workTitles[index % fixture.workTitles.length], description: fixture.workDescription,
      date: isoDate(index - 3), startTime: ['08:00', '09:30', '10:30', '13:00'][index % 4], endTime: ['10:00', '11:30', '12:30', '15:00'][index % 4],
      hoursWorked: 2 + (index % 4), hourlyRate: 65 + (index % 3) * 15,
      status: (['draft', 'in-progress', 'completed', 'completed'][index % 4]), priority: index % 4 === 0 ? 'high' : 'medium',
      timeEntries: [], materials: [], createdAt: isoDate(-(index * 3 + 1)), updatedAt: isoDate(-(index * 2)),
    };
  });

  const firstCustomer = customers[0];
  const issuedPastInvoice = invoices.find(invoice => invoice.customerId === firstCustomer.id) as DemoRecord;
  issuedPastInvoice.status = 'paid';
  const pastBilledJobId = generateUUID();
  jobs.push({
    id: pastBilledJobId, jobNumber: `AU-2026-090`, customerId: firstCustomer.id, customerName: firstCustomer.name,
    title: `Rechnung ${String(issuedPastInvoice.invoiceNumber || 'RE-2026-001')}`, description: fixture.workDescription,
    date: '2026-10-06T09:00:00.000Z', startTime: '09:00', endTime: '10:00', hoursWorked: 1, hourlyRate: 75,
    status: 'invoiced', invoiceId: issuedPastInvoice.id, priority: 'medium', timeEntries: [], materials: [], createdAt: '2026-10-06T09:00:00.000Z',
  });
  issuedPastInvoice.sourceJobs = [...(Array.isArray(issuedPastInvoice.sourceJobs) ? issuedPastInvoice.sourceJobs : []), {
    jobId: pastBilledJobId, jobNumber: 'AU-2026-090', title: `Rechnung ${String(issuedPastInvoice.invoiceNumber || 'RE-2026-001')}`, jobDate: '2026-10-06',
  }];
  if (profile === 'customers') {
    const ninthInvoice = invoices.find(invoice => invoice.invoiceNumber === `RE-${yearOf(0)}-009`);
    if (ninthInvoice?.customerId === firstCustomer.id) ninthInvoice.status = 'paid';
    jobs.push({
      id: generateUUID(), jobNumber: 'AU-2026-091', customerId: firstCustomer.id, customerName: firstCustomer.name,
      title: 'Jahresbetreuung', description: fixture.workDescription, date: '2026-10-13T09:00:00.000Z',
      startTime: '09:00', endTime: '11:00', hoursWorked: 2, hourlyRate: 75, status: 'in-progress',
      priority: 'medium', timeEntries: [], materials: [], createdAt: '2026-10-07T09:00:00.000Z',
    });
  }

  const hourlyRates: DemoRecord[] = [
    { name: 'Standard', description: fixture.workTitles[0], rate: 75 },
    { name: 'Beratung', description: fixture.workTitles[1], rate: 95 },
    { name: 'Premium', description: fixture.workTitles[2], rate: 125 },
    { name: 'Assistenz', description: fixture.workTitles[3], rate: 55 },
    { name: 'Vor-Ort-Termin', description: 'Termin mit persönlicher Betreuung', rate: 110 },
  ].map((rate, index) => ({ ...rate, id: generateUUID(), isDefault: index === 0, createdAt: isoDate(-index) }));

  const materialTemplates: DemoRecord[] = [
    ['Dokumentation', 24], ['Arbeitsmaterial', 38], ['Fahrtkosten', 45], ['Unterlagenmappe', 12], ['Lizenz', 79], ['Zusatzpaket', 149],
  ].map(([name, unitPrice], index) => ({
    id: generateUUID(), name, description: `${name} für ${fixture.workTitles[index % fixture.workTitles.length]}`,
    unit: index % 2 === 0 ? 'Pauschale' : 'Stück', unitPrice, taxRate: 19, isDefault: index === 0, createdAt: isoDate(-index),
    category: ['service', 'material', 'service', 'product', 'product', 'product'][index],
  }));

  state.customers = customers;
  state.invoices = invoices;
  state.quotes = quotes;
  state.jobs = jobs;
  state.hourlyRates = hourlyRates;
  state.materialTemplates = materialTemplates;
  state.recurringInvoices = [0, 1, 2].map((index) => {
    const customer = customerAt(index + 3);
    const items = [makeItem(fixture.workTitles[(index + 4) % fixture.workTitles.length], 390 + index * 110, 1, 0)];
    return {
      id: generateUUID(), name: `${fixture.workTitles[index]} – laufend`, customerId: customer.id, customerName: customer.name,
      items, frequency: ['monthly', 'quarterly', 'annual'][index], intervalValue: 1, intervalUnit: 'month',
      startDate: dateOnly(isoDate(-30)), nextRunDate: dateOnly(isoDate(10 + index * 7)), dueDays: 30,
      status: index === 2 ? 'paused' : 'active', runs: [], notes: fixture.workDescription, createdAt: isoDate(-30), updatedAt: isoDate(),
    };
  });
  state.calendarEvents = Array.from({ length: 10 }, (_, index) => {
    const customer = customerAt(index + 1);
    const start = isoDate(index - 2);
    return {
      id: generateUUID(), title: fixture.workTitles[index % fixture.workTitles.length], description: fixture.workDescription,
      customerId: customer.id, customerName: customer.name, start, end: isoDate(index - 2), allDay: false,
      type: index % 2 === 0 ? 'appointment' : 'task', createdAt: isoDate(-index),
    };
  });
  state.yearlyInvoiceStartNumbers = [
    { id: '2026', year: 2026, start_number: 1, created_at: isoDate(-20), updated_at: isoDate() },
    { id: '2027', year: 2027, start_number: 100, created_at: isoDate(-5), updated_at: isoDate() },
  ];
  state.euerEntries = Array.from({ length: 8 }, (_, index) => ({
    id: generateUUID(), entryDate: dateOnly(isoDate(index >= 6 ? -365 - index * 5 : -index * 5)), description: `${fixture.workTitles[index % fixture.workTitles.length]} – Einnahme`,
    amount: 280 + index * 75, taxRate: 19, notes: fixture.workDescription, sourceType: 'manual', status: 'active', createdAt: isoDate(-index * 5), updatedAt: isoDate(-index * 5),
  }));
  state.euerEntryHistory = [];
  state.fixedAssets = [
    ['Notebook', 'Büroausstattung', 1299], ['Arbeitsplatz', 'Büroausstattung', 850], ['Kamera', 'Arbeitsmittel', 1740], ['Fahrzeug', 'Mobilität', 18500], ['Softwarelizenz', 'Software', 690],
  ].map(([name, category, acquisitionCost], index) => ({
    id: generateUUID(), name, category, acquisitionDate: dateOnly(isoDate(-(index + 1) * 40)), acquisitionCost,
    usefulLifeYears: index === 3 ? 6 : 3, status: 'active', notes: fixture.workDescription, createdAt: isoDate(-(index + 1) * 40), updatedAt: isoDate(),
  }));
  state.receipts = Array.from({ length: 5 }, (_, index) => {
    const vendorName = ['Bürobedarf Schmidt', 'Stadtwerke', 'Cloud Services', 'Fachverlag', 'Reisebüro'][index];
    const documentNumber = `BE-${yearOf(-index * 9)}-${String(index + 1).padStart(3, '0')}`;
    const grossAmount = 49 + index * 57;
    const taxAmount = grossAmount * 0.19 / 1.19;
    const extractedData = {
      vendorName,
      documentDate: dateOnly(isoDate(-index * 8)),
      documentNumber,
      netAmount: grossAmount - taxAmount,
      taxAmount,
      grossAmount,
      taxRate: 19,
      currency: 'EUR',
      suggestedCategory: 'other_expense',
    };
    return {
      id: generateUUID(), name: `${documentNumber}.pdf`, contentType: 'application/pdf', size: 128000 + index * 17000,
      ocrStatus: 'completed', ocrText: 'Lokaler Demo-Beleg', extractedData, ocrExtractedData: extractedData, linkedEuerEntryId: null,
      createdAt: isoDate(-index * 8), updatedAt: isoDate(-index * 8),
    };
  });
  state.incomingEInvoices = Array.from({ length: 3 }, (_, index) => {
    const customer = customerAt(index + 2);
    const extractedData = {
      invoiceNumber: `EINGANG-${yearOf(-(index + 2) * 6)}-${String(index + 1).padStart(3, '0')}`,
      issueDate: dateOnly(isoDate(-(index + 2) * 6)),
      currency: 'EUR',
      supplierName: ['Nordlicht Büroservice', 'Klarwerk Software', 'Berg & Tal Immobilien'][index],
      supplierTaxId: `DE${String(100000000 + index * 1234567).slice(0, 9)}`,
      buyerReference: index === 0 ? '04011000-123456-78' : undefined,
      grossAmount: 357 + index * 211,
    };
    return {
      id: generateUUID(), filename: `${extractedData.invoiceNumber}.xml`, contentType: 'application/xml', size: 24500 + index * 3200,
      sha256: `demo-sha256-${String(index + 1).padStart(2, '0')}`, format: index === 1 ? 'ZUGFeRD' : 'XRechnung',
      validationStatus: 'validated', validationError: undefined, ...extractedData,
      extractedData, linkedCustomerId: index === 0 ? customer.id : undefined,
      receivedAt: isoDate(-(index + 2) * 6), updatedAt: isoDate(-(index + 2) * 6),
    };
  });
  state.company = {
    ...state.company, terminologyProfile: profile, terminologyColorSource: 'profile',
    primaryColor: fixture.primaryColor, secondaryColor: fixture.secondaryColor,
  };
  state.seedProfile = profile;
  state.seedVersion = DEMO_SEED_VERSION;
  state.seededAt = isoDate();
  state.touched = false;
  seedDemoFinance(state);
  return state;
}

const isoDate = (daysFromToday = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return date.toISOString();
};

/**
 * Jahr des jeweiligen Belegdatums.
 *
 * Die Nummernkreise dürfen nicht auf einem festen Jahr stehen bleiben: Die
 * Demodaten werden relativ zu „heute" erzeugt, eine fest verdrahtete Jahreszahl
 * würde ab dem Jahreswechsel zu Belegnummern führen, die nicht zum Datum
 * daneben passen.
 */
const yearOf = (daysFromToday = 0) => new Date(isoDate(daysFromToday)).getFullYear();

function createInitialState(profile: TerminologyProfile = 'customers'): DemoState {
  const customers: DemoRecord[] = [
    {
      id: generateUUID(), customerNumber: '1001', name: 'Musterkunde GmbH', email: 'kontakt@musterkunde.de',
      customerType: 'organization',
      address: 'Hauptstraße 12', city: 'Berlin', postalCode: '10115', country: 'Deutschland', phone: '+49 30 123456', createdAt: isoDate(-30),
    },
    {
      id: generateUUID(), customerNumber: '1002', name: 'Kolkman & Partner', email: 'office@kolkman.de',
      customerType: 'organization',
      address: 'Marktplatz 4', city: 'Hamburg', postalCode: '20095', country: 'Deutschland', phone: '+49 40 987654', createdAt: isoDate(-20),
    },
    {
      id: generateUUID(), customerNumber: '1003', name: 'Beispiel Handwerk', email: 'info@beispiel-handwerk.de',
      customerType: 'organization',
      address: 'Werkstraße 8', city: 'München', postalCode: '80331', country: 'Deutschland', phone: '+49 89 456789', createdAt: isoDate(-10),
    },
  ];

  const customer = (index: number) => customers[index];
  const item = (description: string, unitPrice: number): DemoRecord => ({
    id: generateUUID(), description, quantity: 1, unitPrice, taxRate: 19, total: unitPrice, order: 0,
  });

  const invoices: DemoRecord[] = [0, 1, 2].map((index) => {
    const lineItem = item(index === 0 ? 'Beratung und Konzeption' : index === 1 ? 'Wartung und Support' : 'Materiallieferung', 450 + index * 125);
    const lineItemPrice = Number(lineItem.unitPrice || 0);
    return {
      id: generateUUID(), invoiceNumber: `RE-${yearOf(-index * 7)}-${String(index + 1).padStart(3, '0')}`,
      customerId: customer(index).id, customerName: customer(index).name, issueDate: isoDate(-index * 7), dueDate: isoDate(14 - index * 7),
      items: [lineItem], subtotal: lineItemPrice, taxAmount: lineItemPrice * 0.19, total: lineItemPrice * 1.19,
      status: index === 0 ? 'draft' : index === 1 ? 'sent' : 'paid', notes: '', createdAt: isoDate(-index * 7),
    };
  });
  const importedWithOriginalId = generateUUID();
  const importedWithoutOriginalId = generateUUID();
  const demoOriginalContent = btoa('%PDF-1.4\n% SoloOffice Demo-Original\n%%EOF');
  const importedInvoice = (id: string, invoiceNumber: string, index: number): DemoRecord => ({
    id, invoiceNumber, documentType: 'invoice', origin: 'imported', hasOriginalDocument: false, canReplaceOriginal: true,
    customerId: customer(index).id, customerName: customer(index).name, issueDate: isoDate(-35 - index), dueDate: isoDate(-5 - index),
    items: [item('Übernommene Beratungsleistung', 280 + index * 50)], subtotal: 280 + index * 50,
    taxAmount: 0, total: 280 + index * 50, status: 'paid', notes: 'Beispiel einer übernommenen Rechnung', createdAt: isoDate(-35 - index),
  });
  invoices.push(importedInvoice(importedWithOriginalId, `ALT-${yearOf(-35)}-001`, 0));
  invoices.push(importedInvoice(importedWithoutOriginalId, `ALT-${yearOf(-42)}-002`, 1));
  invoices[invoices.length - 2].hasOriginalDocument = true;

  const jobs: DemoRecord[] = [0, 1, 2].map((index) => ({
    id: generateUUID(), jobNumber: `AU-${yearOf(index - 1)}-${String(index + 1).padStart(3, '0')}`, customerId: customer(index).id,
    customerName: customer(index).name, customerAddress: customer(index).address, title: ['Website-Relaunch', 'Elektroinstallation', 'Wartungsvertrag'][index],
    description: ['Neues Design, Inhalte übernehmen und Seiten veröffentlichen', 'Leitungen verlegen und Unterverteilung anschließen', 'Jährliche Prüfung und Wartung der Anlage'][index], date: isoDate(index - 1),
    startTime: ['08:00', '10:30', '14:00'][index], endTime: ['10:00', '13:30', '18:00'][index],
    hoursWorked: 2 + index, hourlyRate: 75,
    status: index === 0 ? 'draft' : index === 1 ? 'in-progress' : 'completed', priority: index === 2 ? 'high' : 'medium',
    timeEntries: [], materials: [], createdAt: isoDate(-index * 5), updatedAt: isoDate(-index * 2),
  }));

  const state: DemoState = {
    customers, invoices, recurringInvoices: [], jobs, quotes: [], materialTemplates: [],
    invoiceOriginals: {
      [importedWithOriginalId]: {
        id: importedWithOriginalId, name: 'ALT-Rechnung-001.pdf', content: demoOriginalContent,
        contentType: 'application/pdf', size: atob(demoOriginalContent).length, uploadedAt: isoDate(-35),
      },
    },
    hourlyRates: [{ id: generateUUID(), name: 'Standard', description: 'Lokaler Demo-Stundensatz', rate: 75, isDefault: true, createdAt: isoDate() }],
    yearlyInvoiceStartNumbers: [],
    calendarEvents: [],
    workLocationDays: [],
    euerEntries: [],
    euerForecasts: [],
    euerAllowanceSeries: [],
    incomeSources: [],
    incomeTaxItems: [],
    euerEntryHistory: [],
    invoiceHistory: [],
    fixedAssets: [],
    receipts: [],
    incomingEInvoices: [],
    // Die Pflichtfelder müssen vollständig sein: Fehlt eines davon, blendet
    // Layout.tsx auf JEDER Seite den Hinweis „Firmendaten vervollständigen"
    // ein – in einer öffentlichen Demo der schlechteste erste Eindruck.
    // Geprüft werden name, address, city, postalCode, email, taxId, bankAccount.
    company: {
      ...demoCompanyTaxDefaults,
      id: 'demo-company', name: 'Demo-Firma', address: 'Beispielstraße 1', city: 'Berlin', postalCode: '10115', country: 'Deutschland',
      email: 'demo@example.com', phone: '030 1234567', website: 'demo.solooffice.de',
      taxId: 'DE123456789', bankAccount: 'DE02 1203 0000 0000 2020 51', bic: 'BYLADEM1001',
      primaryColor: '#2563eb', secondaryColor: '#64748b', jobTrackingEnabled: true, quotesEnabled: true,
      reportingEnabled: true, discountsEnabled: true, remindersEnabled: true, reminderDaysAfterDue: 7, reminderDaysBetween: 7, reminderFeeStage1: 0, reminderFeeStage2: 2.5, reminderFeeStage3: 5, reminderInterestEnabled: false, reminderBaseInterestRate: 1.27, defaultPaymentDays: 30, isSmallBusiness: false, invoiceStartNumber: 1,
      invoiceNumberPattern: 'RE-{YYYY}-{NNN}', creditNoteNumberPattern: 'GS-{YYYY}-{NNN}',
      locale: 'de-DE', numberFormat: 'european', currency: 'EUR', dateFormat: 'DD.MM.YYYY', timeFormat: '24h', timeZone: 'Europe/Berlin', themeMode: 'system', terminologyProfile: 'customers', receiptLabel: 'Belege',
      invoiceTemplates: [], createdAt: isoDate(),
    },
    workspaceSetup: {
      id: 'workspace-setup',
      currentStep: 1, completedAt: null, migrationChoice: 'undecided', setupRequired: true,
      createdAt: isoDate(), updatedAt: isoDate(),
    },
  };
  return enrichDemoState(state, profile);
}

function readState(): DemoState {
  const storageKey = getDemoDataStorageKey();
  const saved = localStorage.getItem(storageKey);
  if (!saved) {
    const initial = createInitialState();
    localStorage.setItem(storageKey, JSON.stringify(initial));
    return initial;
  }
  try {
    const parsed = JSON.parse(saved) as Partial<DemoState>;
    // Ältere gespeicherte Demo-Stände kennen die Pflichtfelder noch nicht; gespeicherte Werte haben Vorrang.
    if (parsed.company) parsed.company = { ...demoCompanyTaxDefaults, ...parsed.company };
    const storedProfile = typeof parsed.company?.terminologyProfile === 'string' && parsed.company.terminologyProfile in demoProfileFixtures
      ? parsed.company.terminologyProfile as TerminologyProfile
      : 'customers';
    if (parsed.seedVersion !== DEMO_SEED_VERSION) {
      const upgraded = createInitialState(storedProfile);
      upgraded.company = { ...upgraded.company, ...(parsed.company || {}), terminologyProfile: storedProfile };
      localStorage.setItem(storageKey, JSON.stringify(upgraded));
      return upgraded;
    }

    // Alterungsprüfung: Die Daten sind relativ zu ihrem Erzeugungstag gebaut.
    // Nach längerer Pause passen Kalender, Fälligkeiten und EÜR nicht mehr zum
    // heutigen Datum.
    if (ageInDays(parsed.seededAt) > DEMO_MAX_AGE_DAYS) {
      if (parsed.touched) {
        // Der Besucher hat eigene Einträge angelegt. Diese ungefragt zu
        // verwerfen wäre übergriffig – stattdessen nur vermerken, damit die
        // Oberfläche ein Zurücksetzen anbieten kann.
        demoDataStale = true;
      } else {
        const refreshed = createInitialState(storedProfile);
        refreshed.company = { ...refreshed.company, ...(parsed.company || {}), terminologyProfile: storedProfile };
        localStorage.setItem(storageKey, JSON.stringify(refreshed));
        return refreshed;
      }
    }

    // Ältere, bereits genutzte Workspaces erhalten das Finanzbeispiel genau
    // einmal. Vorhandene EÜR-Daten bleiben erhalten; nur neu angelegte
    // Fixkostenläufe ergänzen passende EÜR-Ausgaben.
    if (Number(parsed.financeSeedVersion || 0) < DEMO_FINANCE_SEED_VERSION) {
      const seededFinance = createInitialState(storedProfile);
      const hadFinanceState = Boolean(parsed.recurringExpenses || parsed.recurringExpenseRuns || parsed.levyPayments);
      parsed.extensions ||= seededFinance.extensions;
      parsed.taxProfiles ||= seededFinance.taxProfiles;
      parsed.recurringExpenses ||= seededFinance.recurringExpenses;
      parsed.recurringExpenseRuns ||= seededFinance.recurringExpenseRuns;
      parsed.levyPayments ||= seededFinance.levyPayments;
      parsed.vatPayments ||= seededFinance.vatPayments || [];
      const legacyUst = (parsed.levyPayments || []).filter(payment => payment.kind === 'ust' && Number(payment.amount) > 0);
      for (const legacy of legacyUst) {
        const paymentKey = String(legacy.period || '');
        const legacyProfile = (parsed.taxProfiles || []).find(profile => profile.year === Number(legacy.year)) || seededFinance.taxProfiles?.[0];
        const periodKey = /^\d{4}-\d{2}$/.test(paymentKey) && legacyProfile?.vatPeriod
          ? vatPeriodKeyFor(`${paymentKey}-01`, legacyProfile.vatPeriod) : null;
        if (!(parsed.vatPayments || []).some(payment => payment.source === 'legacy_levy' && payment.id === legacy.id)) {
          parsed.vatPayments!.push({ id: legacy.id, kind: 'advance', taxYear: Number(legacy.year), periodKey,
            dueDate: legacy.dueDate || null, paidOn: legacy.paidOn || null, amount: Number(legacy.amount), euerEntryId: null,
            source: 'legacy_levy', notes: legacy.notes || 'Übernommene frühere private USt-Zahlung' });
        }
      }
      parsed.levyPayments = (parsed.levyPayments || []).filter(payment => payment.kind !== 'ust');
      if (hadFinanceState) {
        const existingExpenses = parsed.recurringExpenses || [];
        const currentProfile = (parsed.taxProfiles || []).find(item => item.year === seededFinance.taxProfiles?.[0]?.year)
          || seededFinance.taxProfiles?.[0];
        const profileAmount = (kind: string) => kind === 'kv'
          ? currentProfile?.healthNoticeMonthly ?? (currentProfile?.healthInsurance === 'pkv' ? currentProfile.privateHealthMonthly : null)
          : kind === 'pv'
            ? currentProfile?.careNoticeMonthly ?? (currentProfile?.healthInsurance === 'pkv' ? currentProfile.privateCareMonthly : null)
            : kind === 'rv' ? currentProfile?.pensionNoticeMonthly : null;
        const privateSeeds = (seededFinance.recurringExpenses || []).filter(item => item.scope === 'private_levy')
          .flatMap(item => Number(profileAmount(item.levyKind || '')) > 0
            ? [{ ...item, amountGross: Number(profileAmount(item.levyKind || '')) }]
            : []);
        for (const seed of privateSeeds) {
          if (!existingExpenses.some(item => item.scope === 'private_levy' && item.name === seed.name)) existingExpenses.push(seed);
        }
        const existingRuns = parsed.recurringExpenseRuns || [];
        for (const seedRun of (seededFinance.recurringExpenseRuns || []).filter(item => item.scope === 'private_levy')) {
          const seedExpense = (seededFinance.recurringExpenses || []).find(item => item.id === seedRun.expenseId);
          const targetExpense = existingExpenses.find(item => item.scope === 'private_levy' && item.name === seedExpense?.name);
          if (!targetExpense || existingRuns.some(run => run.expenseId === targetExpense.id && run.dueDate === seedRun.dueDate)) continue;
          if (seedRun.status === 'confirmed') {
            const payment = (parsed.levyPayments || []).find(item => item.kind === targetExpense.levyKind && item.period === seedRun.dueDate.slice(0, 7));
            if (!payment) continue;
            existingRuns.push({ ...seedRun, id: generateUUID(), expenseId: targetExpense.id, amountGross: payment.amount,
              snapshot: { ...seedRun.snapshot, amount: payment.amount }, levyPaymentId: payment.id });
          } else {
            existingRuns.push({ ...seedRun, id: generateUUID(), expenseId: targetExpense.id, amountGross: targetExpense.amountGross,
              snapshot: { ...seedRun.snapshot, amount: targetExpense.amountGross } });
          }
        }
      } else {
        const financeEntries = seededFinance.euerEntries || [];
        parsed.euerEntries = parsed.euerEntries?.length ? [...parsed.euerEntries, ...financeEntries.filter(entry => entry.sourceType === 'recurring_expense')] : financeEntries;
        parsed.euerEntryHistory = parsed.euerEntryHistory?.length
          ? [...parsed.euerEntryHistory, ...(seededFinance.euerEntryHistory || [])]
          : seededFinance.euerEntryHistory;
      }
      parsed.financeSeedVersion = DEMO_FINANCE_SEED_VERSION;
      localStorage.setItem(storageKey, JSON.stringify(parsed));
    }

    return {
      ...parsed,
      yearlyInvoiceStartNumbers: parsed.yearlyInvoiceStartNumbers || [],
      calendarEvents: parsed.calendarEvents || [],
      workLocationDays: parsed.workLocationDays || [],
      recurringInvoices: parsed.recurringInvoices || [],
      euerEntries: parsed.euerEntries || [],
      euerForecasts: parsed.euerForecasts || [],
      euerAllowanceSeries: parsed.euerAllowanceSeries || [],
      incomeSources: parsed.incomeSources || [],
      incomeTaxItems: parsed.incomeTaxItems || [],
      euerEntryHistory: parsed.euerEntryHistory || [],
      extensions: parsed.extensions || [],
      taxProfiles: parsed.taxProfiles || [],
      recurringExpenses: parsed.recurringExpenses || [],
      recurringExpenseRuns: parsed.recurringExpenseRuns || [],
      levyPayments: parsed.levyPayments || [],
      vatPayments: parsed.vatPayments || [],
      financeSeedVersion: parsed.financeSeedVersion,
      invoiceHistory: parsed.invoiceHistory || [],
      fixedAssets: parsed.fixedAssets || [],
      receipts: (parsed.receipts || []).map(receipt => ({ ...receipt, ocrExtractedData: receipt.ocrExtractedData || receipt.extractedData || {} })),
      incomingEInvoices: parsed.incomingEInvoices || [],
      // Vor L2 gespeicherte Demodaten werden wie ein bestehender Workspace
      // behandelt: weiterhin per Einstellungen prüfbar, ohne Einrichtungszwang.
      workspaceSetup: parsed.workspaceSetup || {
        id: 'workspace-setup',
        currentStep: 1, completedAt: null, migrationChoice: 'undecided', setupRequired: false,
        createdAt: isoDate(), updatedAt: isoDate(),
      },
    } as DemoState;
  } catch {
    const initial = createInitialState();
    localStorage.setItem(storageKey, JSON.stringify(initial));
    return initial;
  }
}

function saveState(state: DemoState) {
  // Nur echte Änderungen des Besuchers markieren. Manche Lesezugriffe
  // schreiben ebenfalls (etwa wenn wiederkehrende Vorgänge fällig werden) –
  // würden diese als „verändert" zählen, wäre jeder Zustand sofort nach dem
  // ersten Seitenaufruf berührt und die Auffrischung könnte nie greifen.
  if (currentRequestMutates) state.touched = true;
  localStorage.setItem(getDemoDataStorageKey(), JSON.stringify(state));
}

// Auftragstag als Kalendertag (lokaler Tag bei Zeitstempeln, siehe toJobDayValue).
function jobDay(value: unknown): string {
  return toJobDayValue(value as Date | string) || dateOnly(value);
}

/** Spiegelt die Prüfung der Kaufbuchung aus backend/routes/fixedAssets.js für den Demo-Modus. */
function assertDemoPurchaseEntry(state: DemoState, assets: DemoRecord[], entryId: unknown, assetId: string | null): void {
  if (!entryId) return;
  const entry = state.euerEntries.find(item => item.id === entryId);
  if (!entry) throw new Error('Die gewählte Kaufbuchung existiert nicht.');
  if (entry.entryType !== 'expense') throw new Error('Als Kaufbuchung kommt nur eine Ausgabe in Frage.');
  if (entry.status === 'voided') throw new Error('Die gewählte Kaufbuchung ist storniert.');
  if (['vat_payment', 'vat_refund', 'allowance'].includes(String(entry.category))) throw new Error('Umsatzsteuerzahlungen, Erstattungen und Pauschalen können keine Kaufbuchung einer Anlage sein.');
  if (assets.some(asset => asset.id !== assetId && asset.purchaseEuerEntryId === entryId)) throw new Error('Diese Buchung ist bereits mit einer anderen Anlage verknüpft.');
}

function dateOnly(value: unknown): string {
  return new Date(String(value)).toISOString().split('T')[0];
}

function demoDocumentDay(state: DemoState) {
  return calendarToday(typeof state.company.timeZone === 'string' ? state.company.timeZone : undefined);
}

function demoInvoiceDates(state: DemoState, data: Record<string, unknown> = {}) {
  const issueDate = data.issueDate ? dateOnly(data.issueDate) : demoDocumentDay(state);
  const dueDate = data.dueDate ? dateOnly(data.dueDate) : invoiceDueDate(issueDate, Number(state.company.defaultPaymentDays ?? 30));
  return { issueDate, dueDate };
}

function directInvoiceQuote(state: DemoState, id: unknown) {
  const quote = state.quotes.find(item => item.id === id);
  if (!quote) throw new Error('Angebot nicht gefunden.');
  if (quote.convertedToInvoiceId) throw new Error('Das Angebot wurde bereits in eine Rechnung umgewandelt.');
  if (quote.status !== 'accepted') throw new Error('Nur angenommene Angebote können in Rechnungen umgewandelt werden.');
  if (state.jobs.some(job => job.sourceQuoteId === id)) {
    throw new DemoApiError('Zu diesem Angebot gibt es bereits einen Auftrag. Bitte rechnen Sie den Auftrag ab.', 409, 'QUOTE_HAS_JOB');
  }
  return quote;
}

function addScheduleInterval(value: string, frequency: string, intervalValue = 1, intervalUnit = 'month', startDate?: string): string {
  return nextScheduleDate(value, { frequency, intervalValue, intervalUnit, startDate });
}

const demoRecurringFrequencies = new Set(['monthly', 'quarterly', 'semiannual', 'annual', 'custom']);
const demoRecurringStatuses = new Set(['active', 'paused', 'ended']);
const demoRecurringUnits = new Set(['day', 'week', 'month', 'year']);

function assertDemoDate(value: unknown, label: string): string {
  const date = String(value || '');
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${label} ist ungültig.`);
  }
  return date;
}

function validateDemoRecurring(data: DemoRecord): { startDate: string; endDate?: string; nextRunDate: string; dueDays: number } {
  if (!String(data.customerId || '') || !String(data.name || '').trim()) throw new Error('Kunde und Name sind erforderlich.');
  if (!Array.isArray(data.items) || data.items.length === 0) throw new Error('Mindestens eine Position ist erforderlich.');
  if (!demoRecurringFrequencies.has(String(data.frequency))) throw new Error('Ungültige Häufigkeit.');
  if (!demoRecurringStatuses.has(String(data.status))) throw new Error('Ungültiger Status.');
  if ((data.items as unknown[]).some(item => {
    const row = item as DemoRecord;
    return !String(row.description || '').trim()
      || !Number.isFinite(Number(row.quantity))
      || Number(row.quantity) <= 0
      || !Number.isFinite(Number(row.unitPrice))
      || Number(row.unitPrice) < 0
      || !Number.isFinite(Number(row.taxRate))
      || Number(row.taxRate) < 0
      || Number(row.taxRate) > 100;
  })) throw new Error('Bitte Beschreibung, Menge, Preis und MwSt.-Satz der Positionen prüfen.');
  if (String(data.frequency) === 'custom' && (!Number.isInteger(Number(data.intervalValue)) || Number(data.intervalValue) <= 0 || !demoRecurringUnits.has(String(data.intervalUnit)))) {
    throw new Error('Für ein benutzerdefiniertes Intervall sind eine positive Zahl und eine gültige Einheit erforderlich.');
  }
  const startDate = assertDemoDate(data.startDate, 'Das Startdatum');
  const endDate = data.endDate ? assertDemoDate(data.endDate, 'Das Enddatum') : null;
  const nextRunDate = assertDemoDate(data.nextRunDate, 'Das nächste Ausführungsdatum');
  const dueDays = Number(data.dueDays);
  if (endDate && endDate < startDate) throw new Error('Das Enddatum darf nicht vor dem Startdatum liegen.');
  if (nextRunDate < startDate) throw new Error('Die nächste Ausführung darf nicht vor dem Startdatum liegen.');
  if (!Number.isInteger(dueDays) || dueDays < 0) throw new Error('Das Zahlungsziel muss eine ganze Zahl ab 0 sein.');
  return { startDate, endDate: endDate || undefined, nextRunDate, dueDays };
}

function calculateItems(
  items: DemoRecord[],
  documentType: 'invoice' | 'credit_note' | 'quote' = 'invoice',
  discountData?: DemoRecord,
) {
  const result = calculateDocumentMoney({
    ...(discountData || {}),
    items: items as unknown as MoneyItem[],
  }, { documentType });
  return {
    items: result.items as unknown as DemoRecord[],
    subtotal: result.subtotal,
    itemDiscountAmount: result.itemDiscountAmount,
    globalDiscountType: result.globalDiscountType,
    globalDiscountValue: result.globalDiscountValue,
    globalDiscountAmount: result.globalDiscountAmount,
    totalDiscountAmount: result.totalDiscountAmount,
    discountedSubtotal: result.discountedSubtotal,
    taxAmount: result.taxAmount,
    taxBreakdown: result.taxBreakdown,
    total: result.total,
  };
}

const derivedMoneyFields = [
  'subtotal', 'itemDiscountAmount', 'globalDiscountAmount', 'totalDiscountAmount',
  'discountedSubtotal', 'taxAmount', 'total', 'taxBreakdown',
] as const;

function withoutDerivedMoneyFields(data: DemoRecord): DemoRecord {
  const result = { ...data };
  derivedMoneyFields.forEach(field => { delete result[field]; });
  return result;
}

function hasMoneyUpdate(data: DemoRecord): boolean {
  return data.items !== undefined
    || data.globalDiscountType !== undefined
    || data.globalDiscountValue !== undefined
    || data.globalDiscountAmount !== undefined;
}

const invoiceContentFields = ['customerId', 'customerName', 'issueDate', 'dueDate', 'serviceDate', 'items', 'attachments', 'notes',
  'globalDiscountType', 'globalDiscountValue', 'globalDiscountAmount', 'referenceInvoiceId', 'creditNoteReason',
  'recurringInvoiceId', 'subtotal', 'taxAmount', 'total', 'documentType', 'documentSnapshot', 'invoiceNumber'];

function protectDemoInvoice(current: DemoRecord, data: DemoRecord) {
  if (current.status !== 'draft' && (data.status === 'draft' || invoiceContentFields.some(key => data[key] !== undefined))) {
    throw new Error('Diese Rechnung ist bereits ausgestellt. Für inhaltliche Korrekturen bitte eine Gutschrift und bei Bedarf eine neue Rechnung erstellen.');
  }
}

function protectDemoCreditNoteStatus(current: DemoRecord, data: DemoRecord) {
  if (current.documentType !== 'credit_note' || data.status === undefined) return;
  if (data.status === current.status || (current.status === 'draft' && data.status === 'sent')) return;
  throw new Error('Gutschriften lassen sich hier nur als Entwurf oder versendet führen. Rückzahlung und Verrechnung sind noch nicht verfügbar.');
}

function captureDemoInvoice(state: DemoState, invoice: DemoRecord) {
  const customer = state.customers.find(row => row.id === invoice.customerId);
  if (!customer) throw new Error('Kunde nicht gefunden.');
  invoice.documentSnapshot = JSON.parse(JSON.stringify({ version: 1, capturedAt: isoDate(), company: state.company, customer }));
  invoice.customerName = customer.name;
}

function demoMoneyUpdate(current: DemoRecord, data: DemoRecord, documentType: 'invoice' | 'credit_note' | 'quote') {
  if (!hasMoneyUpdate(data)) return {};
  const merged = { ...current, ...data };
  if (data.globalDiscountType === null) merged.globalDiscountAmount = 0;
  return calculateItems(merged.items as DemoRecord[], documentType, merged);
}

function validateDemoEuerSource(state: DemoState, data: DemoRecord, currentId?: string) {
  const sourceType = String(data.sourceType || 'manual');
  const sourceId = data.sourceId ? String(data.sourceId) : '';
  if (sourceType === 'manual') return;
  if (!sourceId) throw new Error('Für diese Buchungsart ist eine Quelle erforderlich.');
  if (sourceType === 'invoice_payment') {
    if (data.entryType !== 'income') throw new Error('Teilzahlungen zu Rechnungen müssen als Einnahme erfasst werden.');
    const invoice = state.invoices.find(item => item.id === sourceId && item.documentType !== 'credit_note');
    if (!invoice) throw new Error('Die zugeordnete Rechnung wurde nicht gefunden.');
    if (invoice.status === 'draft') throw new Error('Für einen Rechnungsentwurf kann noch keine Zahlung erfasst werden.');
    const allocated = state.euerEntries
      .filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === sourceId && entry.status !== 'voided' && entry.id !== currentId)
      .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
    const remaining = Math.max(0, Number(invoice.total || 0) - allocated);
    if (Number(data.amount || 0) > remaining + 0.01) throw new Error(`Die Teilzahlung überschreitet den offenen Rechnungsbetrag von ${remaining.toFixed(2)} €.`);
    return;
  }
  if (sourceType === 'receipt') {
    const receipt = state.receipts.find(item => item.id === sourceId);
    if (!receipt) throw new Error('Der zugeordnete Beleg wurde nicht gefunden.');
    // Wie im Backend: Ein Beleg kann in Raten bezahlt werden; ab der zweiten Zahlung gilt der Belegbetrag als Obergrenze.
    const gross = receiptGrossAmount(receipt as unknown as { extractedData: { grossAmount?: number } });
    const paid = demoReceiptPayments(state, sourceId, currentId).paidAmount;
    if (gross !== null && paid > 0 && Math.round((paid + Number(data.amount || 0)) * 100) > Math.round(gross * 100) + 1) {
      throw new Error(`Der Betrag überschreitet den offenen Belegbetrag von ${Math.max(0, gross - paid).toFixed(2).replace('.', ',')} €.`);
    }
    return;
  }
  if (sourceType === 'correction' && !state.euerEntries.some(entry => entry.id === sourceId && entry.status === 'active')) throw new Error('Die zu korrigierende EÜR-Buchung wurde nicht gefunden.');
}

// Kundenbezug gilt wie auf dem Server nur für Einnahmen ohne Rechnung.
/** Einnahmequelle nur für Einnahmen und nur, wenn es sie im Workspace gibt (wie das Backend). */
function demoIncomeSourceId(state: DemoState, data: DemoRecord): string | null {
  if (data.entryType !== 'income' || !data.incomeSourceId) return null;
  if (!(state.incomeSources || []).some(source => source.id === data.incomeSourceId)) throw new Error('Die Einnahmequelle wurde nicht gefunden.');
  return String(data.incomeSourceId);
}

function demoEuerCustomerId(state: DemoState, data: DemoRecord): string | undefined {
  if (data.entryType !== 'income' || (data.sourceType && data.sourceType !== 'manual') || !data.customerId) return undefined;
  const customer = state.customers.find(item => item.id === String(data.customerId));
  if (!customer) throw new Error('Der zugeordnete Kunde wurde nicht gefunden.');
  return customer.id;
}

function payload(options: RequestInit): DemoRecord {
  return options.body ? JSON.parse(String(options.body)) as DemoRecord : {} as DemoRecord;
}

/** Summe und Anzahl der aktiven Zahlungen eines Belegs, wie `paid_amount` und `payment_count` im Backend. */
function demoReceiptPayments(state: DemoState, receiptId: string, excludeEntryId?: string | null) {
  const payments = state.euerEntries.filter(entry => entry.sourceType === 'receipt' && entry.sourceId === receiptId && entry.status !== 'voided' && entry.id !== excludeEntryId);
  return { paidAmount: Math.round(payments.reduce((sum, entry) => sum + Number(entry.amount || 0), 0) * 100) / 100, paymentCount: payments.length };
}

/** Der Beleg mit seinen aktuellen Zahlungssummen für die Antwort. */
function demoReceiptView(state: DemoState, receipt: DemoRecord): DemoRecord {
  return { ...receipt, ...demoReceiptPayments(state, String(receipt.id)) };
}

/** Wie `syncReceiptLink` im Backend: Verweis auf die maßgebliche aktive Buchung des Belegs aktuell halten. */
function demoSyncReceiptLink(state: DemoState, receiptId: unknown) {
  const receipt = state.receipts.find(item => item.id === String(receiptId));
  if (!receipt) return;
  const stillValid = state.euerEntries.some(entry => entry.id === receipt.linkedEuerEntryId && entry.status !== 'voided'
    && ((entry.sourceType === 'receipt' && entry.sourceId === receipt.id) || entry.sourceType === 'recurring_expense'));
  if (stillValid) return;
  const first = state.euerEntries
    .filter(entry => entry.sourceType === 'receipt' && entry.sourceId === receipt.id && entry.status !== 'voided')
    .sort((left, right) => String(left.entryDate).localeCompare(String(right.entryDate)) || String(left.createdAt).localeCompare(String(right.createdAt)))[0];
  receipt.linkedEuerEntryId = first ? String(first.id) : null;
}

function collectionResponse<T>(items: DemoRecord[]): T {
  return items as unknown as T;
}

// ---------------------------------------------------------------------------
// Importe im Demo-Modus
//
// Die Prüfung ist dieselbe wie auf dem Server (backend/utils/importPlanner.js);
// nur das Schreiben erfolgt in den Browserzustand. Jeder Import wird als Lauf
// protokolliert und kann bis zum Abschluss rückgängig gemacht werden.
// ---------------------------------------------------------------------------

interface DemoImportRunItem {
  tableName: string;
  recordId: string;
  action: 'created' | 'updated';
  oldData?: DemoRecord | null;
}

function demoImportedCourseSnapshot(job: DemoRecord): DemoRecord {
  const snapshot = { ...job };
  delete snapshot.createdAt;
  delete snapshot.updatedAt;
  return snapshot;
}

const DEMO_IMPORT_RESOURCE_LABELS: Record<string, string> = {
  customers: 'Kunden', jobs: 'Aufträge', quotes: 'Angebote', positions: 'Positionsvorlagen',
  hourlyRates: 'Stundensätze', materials: 'Materialien', euerEntries: 'Einnahmen und Ausgaben',
  invoicePayments: 'Zahlungseingänge', invoices: 'Rechnungen', invoiceCourses: 'Rechnungen · Kurszuordnung',
};

const DEMO_WORK_TITLES: Record<string, string> = {
  customers: 'Auftrag', mandants: 'Mandat', patients: 'Behandlung', students: 'Unterricht', clients: 'Beratung',
};

const DEMO_MAX_ORIGINAL_BYTES = 10 * 1024 * 1024;

function demoImportRuns(state: DemoState): DemoRecord[] {
  if (!Array.isArray(state.importRuns)) state.importRuns = [];
  return state.importRuns;
}

function demoInvoiceOriginals(state: DemoState): Record<string, DemoRecord> {
  if (!state.invoiceOriginals || typeof state.invoiceOriginals !== 'object') state.invoiceOriginals = {};
  return state.invoiceOriginals;
}

function demoImportContext(state: DemoState): PlannerContext {
  const profile = String(state.company.terminologyProfile || 'customers') as TerminologyProfile;
  const terminology = getTerminology(profile);
  const invoiceCustomer = (invoiceId: unknown) => state.invoices.find(invoice => invoice.id === invoiceId)?.customerId;
  return {
    entityLabel: terminology.entity.singular,
    workLabel: DEMO_WORK_TITLES[profile] || 'Auftrag',
    today: dateOnly(isoDate()),
    cutoverDate: typeof state.company.importCutoverDate === 'string' && state.company.importCutoverDate ? state.company.importCutoverDate : null,
    defaultPaymentDays: Number.isInteger(Number(state.company.defaultPaymentDays)) ? Number(state.company.defaultPaymentDays) : 14,
    customers: state.customers.map(customer => ({ ...customer })),
    jobs: state.jobs.map(job => ({
      id: job.id, jobNumber: job.jobNumber, externalJobNumber: job.externalJobNumber, customerId: job.customerId,
      title: job.title, date: jobDay(job.date), startTime: job.startTime, status: job.status, invoiceId: job.invoiceId || null,
    })),
    quotes: state.quotes.map(quote => ({ id: quote.id, quoteNumber: quote.quoteNumber })),
    hourlyRates: state.hourlyRates.map(rate => ({ id: rate.id, name: rate.name })),
    materials: state.materialTemplates.map(material => ({ id: material.id, name: material.name })),
    positionTemplates: ((state.company.invoiceTemplates || []) as DemoRecord[]).map(template => ({ ...template })),
    euerEntries: state.euerEntries.filter(entry => entry.status !== 'voided').map(entry => ({
      ...entry,
      entryDate: dateOnly(entry.entryDate),
      status: 'active',
      customerId: entry.customerId || (entry.sourceType === 'invoice_payment' ? invoiceCustomer(entry.sourceId) : undefined),
    })),
    invoices: state.invoices.filter(invoice => invoice.documentType !== 'credit_note').map(invoice => {
      const customer = state.customers.find(item => item.id === invoice.customerId);
      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        documentType: 'invoice',
        customerId: invoice.customerId,
        customerName: invoice.customerName,
        customerNumber: customer?.customerNumber,
        customerEmail: customer?.email,
        issueDate: dateOnly(invoice.issueDate),
        serviceDate: invoice.serviceDate ? dateOnly(invoice.serviceDate) : null,
        jobDates: Array.isArray(invoice.sourceJobs) ? invoice.sourceJobs.map(job => jobDay((job as DemoRecord).jobDate || (job as DemoRecord).date)) : [],
        itemTaxRates: Array.isArray(invoice.items) ? (invoice.items as DemoRecord[]).map(item => Number(item.taxRate)) : [],
        status: invoice.status,
        total: Number(invoice.total || 0),
        taxAmount: Number(invoice.taxAmount || 0),
      };
    }),
  };
}

/** Gelöschter Auftrag: das Angebot verliert den Verweis und lässt sich erneut umwandeln. */
function releaseQuotesOfJobs(state: DemoState, jobIds: string[]): void {
  state.quotes.forEach(quote => {
    if (jobIds.includes(String(quote.convertedToJobId))) {
      delete quote.convertedToJobId;
      delete quote.convertedToJobNumber;
    }
  });
}

function nextDemoDocumentNumber(existing: unknown[], prefix: string, date: unknown): string {
  const year = dateOnly(date || isoDate()).slice(0, 4);
  const used = new Set(existing.map(value => String(value || '')));
  let counter = existing.reduce<number>((highest, value) => {
    const match = String(value || '').match(new RegExp(`^${prefix}-${year}-(\\d+)$`));
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  let candidate: string;
  do {
    counter += 1;
    candidate = `${prefix}-${year}-${String(counter).padStart(3, '0')}`;
  } while (used.has(candidate));
  return candidate;
}

function applyDemoImport(state: DemoState, resource: string, plan: ImportPlan, fileName = ''): DemoImportRunItem[] {
  // Übernommene Buchungen verweisen wie auf dem Server auf ihre Quelle.
  const importNote = (notes: unknown, rowNumbers: number[]) => String(notes || '') || `Datenübernahme: ${fileName || 'Import'}, Zeile ${rowNumbers.join(', ')}`;
  const items: DemoImportRunItem[] = [];
  const track = (tableName: string, recordId: string, action: 'created' | 'updated', oldData: DemoRecord | null = null) => {
    items.push({ tableName, recordId, action, oldData: oldData ? JSON.parse(JSON.stringify(oldData)) as DemoRecord : null });
  };
  const usedCustomerNumbers = new Set(state.customers.map(customer => String(customer.customerNumber || '')));
  let highestCustomerNumber = state.customers.reduce((highest, customer) => {
    const value = String(customer.customerNumber || '');
    return /^\d+$/.test(value) ? Math.max(highest, Number(value)) : highest;
  }, 1000);
  const allocateCustomerNumber = (requested?: unknown) => {
    const wanted = String(requested || '').trim();
    if (wanted && !usedCustomerNumbers.has(wanted)) {
      usedCustomerNumbers.add(wanted);
      return wanted;
    }
    do { highestCustomerNumber += 1; } while (usedCustomerNumbers.has(String(highestCustomerNumber)));
    usedCustomerNumbers.add(String(highestCustomerNumber));
    return String(highestCustomerNumber);
  };
  const createCustomer = (data: DemoRecord): string => {
    const record: DemoRecord = {
      country: 'Deutschland', address: '', city: '', postalCode: '', email: '', customerType: 'person', isActive: true,
      ...data,
      id: generateUUID(),
      customerNumber: allocateCustomerNumber(data.customerNumber),
      createdAt: isoDate(),
      updatedAt: isoDate(),
    };
    state.customers.push(record);
    track('customers', record.id, 'created');
    return record.id;
  };
  const newCustomerIds = new Map<string, string>();
  plan.newCustomers.forEach(customer => {
    newCustomerIds.set(customer.key, createCustomer({ id: '', name: customer.name, customerNumber: customer.customerNumber, email: customer.email || '' }));
  });
  const customerIdFor = (data: DemoRecord) => String(data.customerId || (data.customerKey ? newCustomerIds.get(String(data.customerKey)) : '') || '');
  const customerName = (customerId: string) => String(state.customers.find(customer => customer.id === customerId)?.name || '');
  const applicable = plan.entries.filter(isApplicable);
  const touchedInvoices = new Set<string>();

  const addEuerEntry = (record: DemoRecord) => {
    const entry: DemoRecord = { ...record, status: 'active', createdAt: isoDate(), updatedAt: isoDate() };
    state.euerEntries.push(entry);
    state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'created', reason: '', oldData: null, newData: { ...entry }, changedAt: isoDate() });
    track('euer_entries', entry.id, 'created');
    return entry;
  };

  if (resource === 'customers') {
    applicable.forEach(entry => {
      if (entry.status === 'update' && entry.existingId) {
        const target = state.customers.find(customer => customer.id === entry.existingId);
        if (!target) return;
        const changes = entry.data as DemoRecord;
        track('customers', target.id, 'updated', Object.fromEntries(Object.keys(changes).map(key => [key, target[key]])) as DemoRecord);
        Object.assign(target, changes, { updatedAt: isoDate() });
        return;
      }
      createCustomer(entry.data as DemoRecord);
    });
  } else if (resource === 'hourlyRates' || resource === 'materials' || resource === 'positions') {
    const collection = resource === 'hourlyRates'
      ? state.hourlyRates
      : resource === 'materials'
        ? state.materialTemplates
        : ((state.company.invoiceTemplates || []) as DemoRecord[]);
    const tableName = resource === 'hourlyRates' ? 'hourly_rates' : resource === 'materials' ? 'material_templates' : 'invoice_templates';
    applicable.forEach(entry => {
      const data = entry.data as DemoRecord;
      if (data.isDefault) {
        collection.filter(item => item.isDefault).forEach(item => {
          track(tableName, item.id, 'updated', { id: item.id, isDefault: true });
          item.isDefault = false;
        });
      }
      if (entry.status === 'update' && entry.existingId) {
        const target = collection.find(item => item.id === entry.existingId);
        if (!target) return;
        track(tableName, target.id, 'updated', { ...target });
        Object.assign(target, data, { updatedAt: isoDate() });
        return;
      }
      const record: DemoRecord = { ...data, id: generateUUID(), createdAt: isoDate(), updatedAt: isoDate() };
      collection.push(record);
      track(tableName, record.id, 'created');
    });
    if (resource === 'positions') state.company.invoiceTemplates = collection;
  } else if (resource === 'jobs') {
    applicable.forEach(entry => {
      const data = entry.data as DemoRecord;
      const customerId = customerIdFor(data);
      const dates = Array.isArray(data.occurrenceDates) ? data.occurrenceDates as string[] : [String(data.date)];
      const recurrenceId = data.recurrence ? generateUUID() : undefined;
      dates.forEach((date, index) => {
        const hours = Number(data.hoursWorked || 0);
        const rate = Number(data.hourlyRate || 0);
        const timeEntries = Array.isArray(data.timeEntries) && data.timeEntries.length > 0
          ? data.timeEntries
          : hours > 0 || data.startTime || data.endTime
            ? [{ id: generateUUID(), description: 'Arbeitszeit', startTime: data.startTime || undefined, endTime: data.endTime || undefined, hoursWorked: hours, hourlyRate: rate, taxRate: data.taxRate ?? 19, total: Math.round(hours * rate * 100) / 100 }]
            : [];
        const record: DemoRecord = {
          id: generateUUID(),
          jobNumber: index === 0 && data.jobNumber ? data.jobNumber : nextDemoDocumentNumber(state.jobs.map(job => job.jobNumber), 'AB', date),
          externalJobNumber: data.externalJobNumber,
          customerId,
          customerName: customerName(customerId),
          customerAddress: data.customerAddress,
          location: data.location,
          title: data.title,
          description: data.description,
          date,
          startTime: data.startTime || undefined,
          endTime: data.endTime || undefined,
          hoursWorked: hours,
          hourlyRate: rate,
          hourlyRateId: data.hourlyRateId || undefined,
          timeEntries,
          materials: data.materials || [],
          status: data.status,
          notes: data.notes || '',
          priority: data.priority,
          recurrence: data.recurrence
            ? { ...(data.recurrence as DemoRecord), id: recurrenceId, occurrenceIndex: index + 1, totalOccurrences: dates.length }
            : undefined,
          createdAt: isoDate(),
          updatedAt: isoDate(),
        };
        state.jobs.push(record);
        track('job_entries', record.id, 'created');
      });
    });
  } else if (resource === 'quotes') {
    applicable.forEach(entry => {
      const data = entry.data as DemoRecord;
      const customerId = customerIdFor(data);
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        quoteNumber: data.quoteNumber || nextDemoDocumentNumber(state.quotes.map(quote => quote.quoteNumber), 'AN', data.issueDate),
        customerId,
        customerName: customerName(customerId),
        customerKey: undefined,
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      state.quotes.push(record);
      track('quotes', record.id, 'created');
    });
  } else if (resource === 'euerEntries' || resource === 'invoicePayments') {
    applicable.forEach(entry => {
      const data = entry.data as DemoRecord;
      if (data.kind === 'payment') {
        addEuerEntry({
          id: generateUUID(), entryType: 'income', entryDate: data.entryDate, description: `Zahlung Rechnung ${data.invoiceNumber}`,
          category: 'operating_income', amount: data.amount, taxRate: data.taxRate, notes: importNote(data.notes, entry.rowNumbers),
          sourceType: 'invoice_payment', sourceId: data.invoiceId, externalReference: data.externalReference || undefined,
        });
        touchedInvoices.add(String(data.invoiceId));
        return;
      }
      addEuerEntry({
        id: generateUUID(), entryType: data.entryType, entryDate: data.entryDate, description: data.description,
        category: data.category, amount: data.amount, taxRate: data.taxRate, notes: importNote(data.notes, entry.rowNumbers),
        sourceType: 'manual', externalReference: data.externalReference || undefined,
        customerId: data.entryType === 'income' ? customerIdFor(data) || undefined : undefined,
      });
    });
  } else if (resource === 'invoices') {
    applicable.forEach(entry => {
      const data = entry.data as DemoRecord;
      const customerId = customerIdFor(data);
      const invoice: DemoRecord = {
        id: generateUUID(),
        invoiceNumber: data.invoiceNumber,
        documentType: 'invoice',
        origin: 'imported',
        hasOriginalDocument: false,
        canReplaceOriginal: true,
        customerId,
        customerName: customerName(customerId),
        issueDate: data.issueDate,
        dueDate: data.dueDate,
        serviceDate: data.serviceDate || null,
        items: (data.items as DemoRecord[]).map(item => ({ ...item, id: generateUUID() })),
        subtotal: data.subtotal,
        taxAmount: data.taxAmount,
        total: data.total,
        status: data.status,
        notes: data.notes || '',
        attachments: [],
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      captureDemoInvoice(state, invoice);
      state.invoices.push(invoice);
      recordInvoiceHistory(state, invoice, 'created', null, invoice);
      track('invoices', invoice.id, 'created');
      for (const action of (data.courseActions || []) as DemoCourseAction[]) {
        let job = state.jobs.find(candidate => candidate.id === action.jobId);
        if (job) {
          track('job_entries', String(job.id), 'updated', { id: String(job.id), status: job.status, invoiceId: job.invoiceId || null });
          job.status = 'invoiced';
        } else {
          const date = String(action.date || data.serviceDate || data.issueDate);
          const number = state.jobs.filter(candidate => String(candidate.jobNumber || '').startsWith(`AB-${date.slice(0, 4)}-`)).length + 1;
          job = { id: generateUUID(), jobNumber: `AB-${date.slice(0, 4)}-${String(number).padStart(3, '0')}`, customerId, title: action.title, description: action.description, date, hoursWorked: action.hoursWorked, hourlyRate: action.hourlyRate, status: 'invoiced', invoiceId: invoice.id, materials: [], timeEntries: [] };
          state.jobs.push(job);
          track('job_entries', String(job.id), 'created');
        }
        job.invoiceId = invoice.id;
        const source = { id: generateUUID(), jobId: job.id, jobNumber: job.jobNumber, title: job.title, jobDate: action.date };
        invoice.jobSources = [...((invoice.jobSources || []) as DemoRecord[]), source];
        track('invoice_job_sources', source.id, 'created');
      }
      const payment = data.payment as DemoRecord | null;
      if (payment) {
        addEuerEntry({
          id: generateUUID(), entryType: 'income', entryDate: payment.entryDate, description: `Zahlung Rechnung ${data.invoiceNumber}`,
          category: 'operating_income', amount: payment.amount, taxRate: payment.taxRate, notes: importNote('', entry.rowNumbers),
          sourceType: 'invoice_payment', sourceId: invoice.id,
        });
      }
    });
  }
  touchedInvoices.forEach(invoiceId => syncDemoInvoicePaymentStatus(state, invoiceId));
  return items;
}

function demoImport(resource: string, rows: DemoRecord[], data: DemoRecord, state: DemoState) {
  if (!IMPORT_RESOURCES.includes(resource as PlannerResource)) throw new Error('Nicht unterstütztes Importziel.');
  if (rows.length === 0) throw new Error('Es wurden keine Importzeilen übergeben.');
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`Es dürfen höchstens ${MAX_IMPORT_ROWS.toLocaleString('de-DE')} Zeilen auf einmal importiert werden.`);
  const plan = planImport(resource as PlannerResource, rows, demoImportContext(state), {
    duplicateMode: data.duplicateMode === 'update' ? 'update' : 'skip',
    createMissingCustomers: data.createMissingCustomers === true,
    matchOpenInvoices: data.matchOpenInvoices !== false,
    createInvoiceCourses: data.createInvoiceCourses === true,
  });
  const summary = summariseImport(plan, rows.length);
  const commit = data.dryRun === false;
  const takeover = data.takeover && typeof data.takeover === 'object' ? data.takeover as DemoRecord : null;
  if (takeover && ((takeover.phase === 'preview') !== !commit)) throw new Error('Vorschau und Kategorieausführung müssen getrennt angefordert werden.');
  const session = readDemoTakeover(state);
  if (session && session.status === 'open' && !session.legacyBackfill && !takeover && commit) {
    throw new Error('Während einer Umzugssitzung müssen Kategorien einzeln anhand ihrer geprüften Vorschau übernommen werden.');
  }
  let categoryId: string | null = null;
  let digest: string | null = null;
  const categories = readDemoTakeoverCategories();
  let category: DemoRecord | undefined;
  if (takeover) {
    category = categories[resource];
    if (takeover.phase === 'execute' && category?.sessionId === takeover.sessionId && category?.status === 'completed') {
      if (category.idempotencyKey !== takeover.idempotencyKey) throw new Error('Diese Kategorie wurde bereits freigegeben und übernommen.');
      const categoryRunId = category.runId;
      const previous = demoImportRuns(state).find(run => run.id === categoryRunId);
      if (previous) return { resource, dryRun: false, runId: previous.id, summary: previous.summary, rows: previous.report, truncated: false, idempotentReplay: true, demoMode: true };
    }
    if (!session || session.id !== takeover.sessionId || session.status !== 'open' || session.legacyBackfill) throw new Error('Die Umzugssitzung ist nicht für eine neue Kategorieübernahme offen.');
    if (takeover.phase === 'execute' && (!category || category.id !== takeover.categoryId || category.status !== 'open')) throw new Error('Die Kategoriekennung ist veraltet. Vorschau erneut prüfen.');
    digest = demoDigest({ resource, rows, options: plan.options, settings: data.settings || {}, file: data.file || {}, context: demoImportContext(state), plan });
    if (takeover.phase === 'execute') {
      if (!takeover.previewDigest || category?.digest !== takeover.previewDigest || category.digest !== digest) throw new Error('Der Bestand oder die Zuordnung hat sich seit der Vorschau geändert. Vorschau erneut prüfen.');
      categoryId = String(category.id);
    } else {
      if (category?.status === 'completed') throw new Error('Diese Kategorie wurde in der Sitzung bereits übernommen.');
      if (!category) category = { id: generateUUID(), status: 'open', resource };
      categoryId = String(category.id);
      categories[resource] = { ...category, digest, sessionId: session.id };
      writeDemoTakeoverCategories(categories);
    }
  }
  let runId: string | null = null;
  if (commit) {
    if (summary.records === 0) throw new Error('Es gibt keine Zeile, die übernommen werden kann.');
    const file = (data.file || {}) as DemoRecord;
    const items = applyDemoImport(state, resource, plan, String(file.name || ''));
    summary.imported = summary.records;
    runId = generateUUID();
    demoImportRuns(state).unshift({
      id: runId,
      resource,
      resourceLabel: DEMO_IMPORT_RESOURCE_LABELS[resource] || resource,
      fileName: String(file.name || ''),
      fileHash: typeof file.hash === 'string' ? file.hash : null,
      sourceHeaders: Array.isArray(file.headers) ? file.headers : [],
      settings: { ...((data.settings || {}) as DemoRecord), options: plan.options },
      summary,
      report: reportRows(plan, true),
      status: 'pending',
      createdAt: new Date().toISOString(),
      createdByName: 'Demo',
      migrationSessionId: takeover?.sessionId || null,
      migrationCategoryId: categoryId,
      items,
    });
    if (takeover && category) {
      categories[resource] = { ...category, status: 'completed', idempotencyKey: takeover.idempotencyKey, runId, completedAt: new Date().toISOString() };
      writeDemoTakeoverCategories(categories);
      const updatedSession = { ...session!, progressRevision: Number(session!.progressRevision || 1) + 1 };
      sessionStorage.setItem(demoTakeoverStorageKey(), JSON.stringify(updatedSession));
    }
    saveState(state);
  }
  return {
    resource,
    dryRun: !commit,
    runId,
    summary,
    rows: reportRows(plan, commit),
    totals: plan.totals,
    courseSummary: plan.courseSummary,
    newCustomers: plan.newCustomers.map(customer => ({ name: customer.name, rowNumbers: customer.rowNumbers })),
    truncated: false,
    ...(takeover ? { categoryId, previewDigest: digest } : {}),
    demoMode: true,
  };
}

function demoRevertImport(state: DemoState, run: DemoRecord): void {
  const items = (Array.isArray(run.items) ? run.items : []) as unknown as DemoImportRunItem[];
  const created = (table: string) => new Set(items.filter(item => item.tableName === table && item.action === 'created').map(item => item.recordId));
  const own = new Set(items.filter(item => item.action === 'created').map(item => item.recordId));
  const blockers: string[] = [];
  const customers = created('customers');
  const blockedCustomers = state.customers.filter(customer => customers.has(customer.id) && (
    state.invoices.some(invoice => invoice.customerId === customer.id && !own.has(invoice.id))
    || state.quotes.some(quote => quote.customerId === customer.id && !own.has(quote.id))
    || state.jobs.some(job => job.customerId === customer.id && !own.has(job.id))
    || state.euerEntries.some(entry => entry.customerId === customer.id && entry.status !== 'voided' && !own.has(entry.id))
  ));
  if (blockedCustomers.length > 0) blockers.push(`Für ${blockedCustomers.slice(0, 10).map(customer => `„${customer.name}“`).join(', ')} gibt es inzwischen weitere Dokumente oder Buchungen`);
  const invoices = created('invoices');
  const jobs = new Set(items.filter(item => item.tableName === 'job_entries').map(item => item.recordId));
  const ownLinks = created('invoice_job_sources');
  const links: DemoRecord[] = state.invoices.flatMap(invoice => ((invoice.jobSources || invoice.sourceJobs || []) as DemoRecord[])
    .map(source => ({ ...source, invoiceId: invoice.id })));
  // Ältere Demo-Läufe haben ihre eigenen Verknüpfungen noch nicht einzeln
  // gespeichert. Nur Links zwischen Rechnungen und Jobs desselben Laufs
  // dürfen daraus abgeleitet werden.
  links.filter(link => invoices.has(String(link.invoiceId)) && jobs.has(String(link.jobId)))
    .forEach(link => ownLinks.add(String(link.id)));
  const blockedInvoices = state.invoices.filter(invoice => invoices.has(invoice.id) && (
    state.euerEntries.some(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === invoice.id && entry.status !== 'voided' && !own.has(entry.id))
    || state.invoices.some(other => other.referenceInvoiceId === invoice.id)
    || ((invoice.jobSources || []) as DemoRecord[]).some(source => !jobs.has(String(source.jobId)))
    || Boolean(invoice.lastReminderSentAt)
  ));
  if (blockedInvoices.length > 0) blockers.push(`Zu ${blockedInvoices.slice(0, 10).map(invoice => invoice.invoiceNumber).join(', ')} wurden inzwischen Zahlungen, Gutschriften oder Mahnungen erfasst`);
  const externalLinks = links.filter(source => jobs.has(String(source.jobId)) && !ownLinks.has(String(source.id)));
  if (externalLinks.length > 0) blockers.push(`${externalLinks.length} importierte Termine wurden inzwischen zusätzlich abgerechnet`);
  if (run.resource === 'invoiceCourses') {
    for (const item of items.filter(candidate => candidate.tableName === 'job_entries')) {
      const job = state.jobs.find(candidate => candidate.id === item.recordId);
      if (!job) continue;
      if (item.action === 'updated' && (job.status !== 'invoiced'
        || !links.some(link => link.jobId === job.id && ownLinks.has(String(link.id))))) {
        blockers.push('Ein zugeordneter Kurs wurde inzwischen verändert');
      }
      const expected = item.oldData?.expected as DemoRecord | undefined;
      if (item.action === 'created' && (expected
        && JSON.stringify(stableDemoValue(demoImportedCourseSnapshot(job))) !== JSON.stringify(stableDemoValue(expected))
        || (Array.isArray(job.timeEntries) && job.timeEntries.length > 0)
        || (Array.isArray(job.attachments) && job.attachments.length > 0)
        || (Array.isArray(job.materials) && job.materials.length > 0)
        || Boolean(job.signature) || Boolean(job.notes) || Boolean(job.location))) {
        blockers.push('Ein angelegter Kurs wurde inzwischen verändert oder ergänzt');
      }
    }
  }
  const quotes = created('quotes');
  const convertedQuotes = state.quotes.filter(quote => quotes.has(quote.id) && quote.convertedToInvoiceId);
  if (convertedQuotes.length > 0) blockers.push(`${convertedQuotes.length} importierte Angebote wurden inzwischen in Rechnungen umgewandelt`);
  if (blockers.length > 0) throw new Error(`Der Import kann nicht mehr rückgängig gemacht werden: ${blockers.join('. ')}. Machen Sie gegebenenfalls zuerst spätere Importe rückgängig.`);

  for (const invoice of state.invoices) {
    if (Array.isArray(invoice.jobSources)) invoice.jobSources = (invoice.jobSources as DemoRecord[]).filter(source => !ownLinks.has(String(source.id)));
    if (Array.isArray(invoice.sourceJobs)) invoice.sourceJobs = (invoice.sourceJobs as DemoRecord[]).filter(source => !ownLinks.has(String(source.id)));
  }
  const touchedInvoices = new Set<string>();
  const remove = (collection: DemoRecord[], id: string) => {
    const index = collection.findIndex(item => item.id === id);
    if (index >= 0) collection.splice(index, 1);
  };
  [...items].reverse().forEach(item => {
    if (item.action === 'created') {
      if (item.tableName === 'euer_entries') {
        const entry = state.euerEntries.find(candidate => candidate.id === item.recordId);
        if (entry && entry.status !== 'voided') {
          const oldData = { ...entry };
          entry.status = 'voided';
          entry.correctionReason = 'Import rückgängig gemacht';
          entry.updatedAt = isoDate();
          state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'voided', reason: 'Import rückgängig gemacht', oldData, newData: null, changedAt: isoDate() });
          if (entry.sourceType === 'invoice_payment') touchedInvoices.add(String(entry.sourceId));
        }
      } else if (item.tableName === 'invoices') {
        const invoice = state.invoices.find(candidate => candidate.id === item.recordId);
        if (invoice) recordInvoiceHistory(state, invoice, 'deleted', invoice, null);
        remove(state.invoices, item.recordId);
        delete demoInvoiceOriginals(state)[item.recordId];
        touchedInvoices.delete(item.recordId);
      } else if (item.tableName === 'job_entries') remove(state.jobs, item.recordId);
      else if (item.tableName === 'quotes') remove(state.quotes, item.recordId);
      else if (item.tableName === 'customers') remove(state.customers, item.recordId);
      else if (item.tableName === 'hourly_rates') remove(state.hourlyRates, item.recordId);
      else if (item.tableName === 'material_templates') remove(state.materialTemplates, item.recordId);
      else if (item.tableName === 'invoice_templates') {
        state.company.invoiceTemplates = ((state.company.invoiceTemplates || []) as DemoRecord[]).filter(template => template.id !== item.recordId);
      }
      return;
    }
    if (!item.oldData) return;
    const collection = item.tableName === 'customers'
      ? state.customers
      : item.tableName === 'hourly_rates'
        ? state.hourlyRates
        : item.tableName === 'job_entries'
          ? state.jobs
        : item.tableName === 'material_templates'
          ? state.materialTemplates
          : item.tableName === 'invoice_templates'
            ? (state.company.invoiceTemplates || []) as DemoRecord[]
            : [];
    const target = collection.find(candidate => candidate.id === item.recordId);
    if (target) Object.assign(target, item.oldData);
  });
  touchedInvoices.forEach(invoiceId => syncDemoInvoicePaymentStatus(state, invoiceId));
  run.status = 'reverted';
  run.revertedAt = new Date().toISOString();
  if (run.migrationCategoryId) {
    const categories = readDemoTakeoverCategories();
    const category = Object.values(categories).find(item => item.id === run.migrationCategoryId);
    if (category) {
      categories[String(category.resource)] = { ...category, status: 'open', digest: null, idempotencyKey: null, runId: null, completedAt: null };
      writeDemoTakeoverCategories(categories);
      const session = readDemoTakeover(state);
      if (session?.status === 'open') sessionStorage.setItem(demoTakeoverStorageKey(), JSON.stringify({ ...session, progressRevision: Number(session.progressRevision || 1) + 1 }));
    }
  }
}

function demoImportRequest<T>(state: DemoState, parts: string[], method: string, data: DemoRecord): T {
  const runs = demoImportRuns(state);
  const publicRun = (run: DemoRecord, includeReport = false) => {
    const result: Record<string, unknown> = { ...run };
    delete result.items;
    if (!includeReport) delete result.report;
    return result as unknown as T;
  };

  if (parts[1] === 'runs') {
    if (method === 'GET' && !parts[2]) return runs.map(run => publicRun(run)) as unknown as T;
    if (method === 'POST' && parts[2] === 'confirm-all') {
      const pending = runs.filter(run => run.status === 'pending');
      pending.forEach(run => { run.status = 'confirmed'; run.confirmedAt = new Date().toISOString(); });
      saveState(state);
      return { confirmed: pending.length } as unknown as T;
    }
    const run = runs.find(item => item.id === parts[2]);
    if (!run) throw new Error('Import nicht gefunden.');
    if (method === 'GET') return publicRun(run, true);
    if (run.status !== 'pending') {
      throw new Error(run.status === 'reverted' ? 'Dieser Import wurde bereits rückgängig gemacht.' : 'Dieser Import ist abgeschlossen und kann nicht mehr rückgängig gemacht werden.');
    }
    if (method === 'POST' && parts[3] === 'confirm') {
      run.status = 'confirmed';
      run.confirmedAt = new Date().toISOString();
      saveState(state);
      return { success: true } as unknown as T;
    }
    if (method === 'POST' && parts[3] === 'revert') {
      demoRevertImport(state, run);
      saveState(state);
      return { success: true } as unknown as T;
    }
    throw new Error('Unbekannte Importaktion.');
  }

  if (parts[1] === 'invoice-courses' && method === 'POST') {
    const dryRun = data.dryRun !== false;
    const items: DemoImportRunItem[] = [];
    const candidates = state.invoices.filter(invoice => invoice.origin === 'imported' && !(Array.isArray(invoice.jobSources) && invoice.jobSources.length));
    const jobs = state.jobs.map(job => ({ id: job.id, customerId: job.customerId, title: job.title, date: jobDay(job.date), status: job.status, invoiceId: job.invoiceId || null }));
    const preview = candidates.map(invoice => {
      const actions: DemoCourseAction[] = planInvoiceCourses({ customerId: String(invoice.customerId || ''), date: dateOnly(invoice.serviceDate || invoice.issueDate), items: ((invoice.items || []) as DemoRecord[]).map((item, index) => ({ description: String(item.description || ''), courseName: typeof item.courseName === 'string' ? item.courseName : null, quantity: Number(item.quantity || 1), unitPrice: Number(item.unitPrice || 0), order: Number(item.order || index + 1), unit: typeof item.unit === 'string' ? item.unit : null })) }, jobs);
      actions.filter(action => action.action === 'assign').forEach(action => {
        const job = jobs.find(candidate => candidate.id === action.jobId);
        if (job) job.invoiceId = `planned:${invoice.id}`;
      });
      return { invoiceId: invoice.id, invoiceNumber: String(invoice.invoiceNumber || ''), customerName: String(invoice.customerName || ''), actions };
    });
    const created = preview.reduce((sum, invoice) => sum + invoice.actions.filter(action => action.action === 'create').length, 0);
    const assigned = preview.reduce((sum, invoice) => sum + invoice.actions.filter(action => action.action === 'assign').length, 0);
    let runId: string | null = null;
    if (!dryRun) {
      for (const invoicePlan of preview) {
        const invoice = state.invoices.find(item => item.id === invoicePlan.invoiceId);
        if (!invoice) continue;
        const sources: DemoRecord[] = [];
        invoice.jobSources = sources;
        for (const action of invoicePlan.actions) {
          let job = state.jobs.find(item => item.id === action.jobId);
          if (!job) {
            const existingNumbers = new Set(state.jobs.map(item => String(item.jobNumber || '')));
            let number = 1;
            while (existingNumbers.has(`AB-${action.date.slice(0, 4)}-${String(number).padStart(3, '0')}`)) number += 1;
            job = { id: generateUUID(), jobNumber: `AB-${action.date.slice(0, 4)}-${String(number).padStart(3, '0')}`, customerId: invoice.customerId, title: action.title, description: action.description, date: action.date, hoursWorked: action.hoursWorked, hourlyRate: action.hourlyRate, status: 'invoiced', invoiceId: invoice.id, materials: [], timeEntries: [] };
            state.jobs.push(job);
            const expected = demoImportedCourseSnapshot(job);
            items.push({ tableName: 'job_entries', recordId: String(job.id), action: 'created', oldData: { id: String(job.id), expected } });
          } else {
            items.push({ tableName: 'job_entries', recordId: String(job.id), action: 'updated', oldData: { id: String(job.id), status: job.status, invoiceId: job.invoiceId || null } });
            job.status = 'invoiced';
          }
          job.invoiceId = invoice.id;
          const source = { id: generateUUID(), jobId: job.id, jobNumber: job.jobNumber, title: job.title, jobDate: action.date };
          sources.push(source);
          items.push({ tableName: 'invoice_job_sources', recordId: source.id, action: 'created' });
        }
      }
      if (created + assigned > 0) {
        runId = generateUUID();
        const takeover = readDemoTakeover(state);
        let rowNumber = 0;
        const report = preview.flatMap(invoice => invoice.actions.map(action => ({
          rowNumber: ++rowNumber, status: 'imported', message: `${invoice.invoiceNumber} · ${action.action === 'create' ? 'Neu' : 'Zuordnung'}`,
          values: { customer: invoice.customerName, title: action.title, date: action.date, hoursWorked: action.hoursWorked, hourlyRate: action.hourlyRate },
        })));
        runs.unshift({
          id: runId, resource: 'invoiceCourses', resourceLabel: DEMO_IMPORT_RESOURCE_LABELS.invoiceCourses,
          fileName: 'Kurszuordnung zu übernommenen Rechnungen', sourceHeaders: [], settings: { source: 'invoice-courses' },
          summary: { invoices: preview.length, created, assigned, imported: created + assigned, total: rowNumber, records: rowNumber },
          report, items, status: 'pending', createdAt: new Date().toISOString(), createdByName: 'Demo',
          migrationSessionId: takeover?.status === 'open' ? takeover.id : null, migrationCategoryId: null,
        });
      }
      saveState(state);
    }
    return { dryRun, runId, summary: { invoices: preview.length, created, assigned, ...(!dryRun ? { imported: created + assigned } : {}) }, preview, demoMode: true } as unknown as T;
  }

  if (parts[1] === 'settings') {
    if (method === 'PUT') {
      const raw = data.cutoverDate;
      const cutoverDate = raw ? dateOnly(raw) : null;
      state.company.importCutoverDate = cutoverDate;
      saveState(state);
      return { cutoverDate } as unknown as T;
    }
    return {
      cutoverDate: typeof state.company.importCutoverDate === 'string' && state.company.importCutoverDate ? state.company.importCutoverDate : null,
      pendingRuns: runs.filter(run => run.status === 'pending').length,
    } as unknown as T;
  }

  if (parts[1] === 'original-documents' && parts[2]) {
    const invoice = state.invoices.find(item => item.id === parts[2]);
    if (!invoice) throw new Error('Rechnung nicht gefunden.');
    const originals = demoInvoiceOriginals(state);
    const pending = runs.some(run => run.status === 'pending' && Array.isArray(run.items)
      && (run.items as unknown as DemoImportRunItem[]).some(item => item.tableName === 'invoices' && item.recordId === invoice.id));
    const takeover = readDemoTakeover(state);
    const canChange = pending || takeover?.status === 'open' || invoice.canReplaceOriginal === true;
    if (method === 'GET') {
      const original = originals[invoice.id];
      if (!original) throw new Error('Für diese Rechnung ist kein Original hinterlegt.');
      return original as unknown as T;
    }
    if (invoice.origin !== 'imported') throw new Error('Originaldokumente können nur für übernommene Rechnungen hinterlegt werden.');
    if (method === 'DELETE') {
      if (!canChange) throw new Error('Nach Abschluss des Umzugs kann das Original nicht mehr entfernt werden.');
      delete originals[invoice.id];
      invoice.hasOriginalDocument = false;
      saveState(state);
      return { success: true } as unknown as T;
    }
    if (originals[invoice.id] && !canChange) throw new Error('Für diese Rechnung ist bereits ein Original hinterlegt. Es kann nach Abschluss des Umzugs nicht mehr ersetzt werden.');
    const content = String(data.content || '');
    const size = Math.floor(content.length * 3 / 4);
    const contentType = String(data.contentType || '').toLowerCase();
    if (!['application/pdf', 'application/xml', 'text/xml', 'image/png', 'image/jpeg'].includes(contentType)) throw new Error('Erlaubt sind PDF, XML, PNG und JPEG.');
    if (!content || size > DEMO_MAX_ORIGINAL_BYTES) throw new Error('Das Original darf höchstens 10 MB groß sein.');
    originals[invoice.id] = { id: invoice.id, name: String(data.name || 'Original'), content, contentType, size, uploadedAt: new Date().toISOString() };
    invoice.hasOriginalDocument = true;
    invoice.canReplaceOriginal = invoice.canReplaceOriginal === true || pending || takeover?.status === 'open';
    saveState(state);
    return { name: originals[invoice.id].name, contentType: originals[invoice.id].contentType, size } as unknown as T;
  }

  const rows = Array.isArray(data.rows) ? data.rows as DemoRecord[] : [];
  return demoImport(parts[1], rows, data, state) as unknown as T;
}

/**
 * Bildet im Demo-Modus nach, was im produktiven Betrieb der Datenbank-Trigger
 * aus `029_invoice_audit` erledigt.
 */
function recordInvoiceHistory(
  state: DemoState,
  invoice: DemoRecord | undefined,
  action: 'created' | 'updated' | 'deleted',
  oldData: DemoRecord | null,
  newData: DemoRecord | null,
) {
  if (!invoice) return;
  state.invoiceHistory.push({
    id: generateUUID(),
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    recordType: 'invoice',
    action,
    oldData: oldData ? { ...oldData } : null,
    newData: newData ? { ...newData } : null,
    changedAt: isoDate(),
    changedBy: null,
  });
}

function demoPaidAmount(state: DemoState, invoice: DemoRecord): number {
  const total = Number(invoice.total || 0);
  const booked = state.euerEntries
    .filter(entry => entry.sourceType === 'invoice_payment'
      && entry.sourceId === invoice.id
      && entry.status !== 'voided')
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  return Math.min(total, Math.max(booked, invoice.status === 'paid' ? total : 0));
}

function withDemoPaymentState(state: DemoState, invoice: DemoRecord): DemoRecord {
  const paidAmount = demoPaidAmount(state, invoice);
  const paymentDates = state.euerEntries
    .filter(entry => entry.sourceType === 'invoice_payment'
      && entry.sourceId === invoice.id
      && entry.status !== 'voided'
      && entry.entryDate)
    .map(entry => String(entry.entryDate))
    .sort();
  return {
    ...invoice,
    paidAmount,
    paymentReceivedAt: paymentDates[paymentDates.length - 1] || null,
    outstandingAmount: invoice.status === 'paid'
      ? 0
      : Math.max(Number(invoice.total || 0) - paidAmount, 0),
  };
}

function syncDemoInvoicePaymentStatus(state: DemoState, invoiceId: unknown): void {
  if (!invoiceId) return;
  const invoice = state.invoices.find(item => item.id === String(invoiceId) && item.documentType !== 'credit_note');
  if (!invoice) return;
  const booked = state.euerEntries
    .filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === invoice.id && entry.status !== 'voided')
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  if (booked >= Number(invoice.total || 0) - 0.005) invoice.status = 'paid';
  else if (invoice.status === 'paid') invoice.status = dateOnly(invoice.dueDate) < dateOnly(isoDate()) ? 'overdue' : 'sent';
  invoice.updatedAt = isoDate();
}

function nextDemoInvoiceNumber(state: DemoState, issueDate: unknown, documentType: 'invoice' | 'credit_note' = 'invoice', seriesId?: unknown): string {
  const series = state.numberSeries?.find(item => item.id === seriesId);
  const canonicalDate = dateOnly(issueDate || isoDate());
  const [year, month, day] = canonicalDate.split('-').map(Number);
  const patternValue = String(series ? (documentType === 'credit_note' ? series.creditNotePattern : series.invoicePattern) : documentType === 'credit_note' ? state.company.creditNoteNumberPattern || 'GS-{YYYY}-{NNN}' : state.company.invoiceNumberPattern || 'RE-{YYYY}-{NNN}');
  const pattern = validateInvoiceNumberPattern(patternValue) ? (documentType === 'credit_note' ? 'GS-{YYYY}-{NNN}' : 'RE-{YYYY}-{NNN}') : patternValue;
  const startNumber = Number(series?.startNumber || state.yearlyInvoiceStartNumbers.find(item => Number(item.year) === year)?.start_number || state.company.invoiceStartNumber || 1);
  const reserved = new Set([
    ...state.invoices.map(invoice => String(invoice.invoiceNumber || '')),
    ...state.invoiceHistory.map(entry => String(entry.invoiceNumber || '')),
  ].filter(Boolean));
  let counter = Math.max(1, startNumber);
  let candidate = formatInvoiceNumberPattern(pattern, new Date(year, month - 1, day), counter);
  while (reserved.has(candidate)) {
    counter += 1;
    candidate = formatInvoiceNumberPattern(pattern, new Date(year, month - 1, day), counter);
  }
  return candidate;
}

function resolveDemoInvoiceNumber(
  state: DemoState,
  requestedValue: unknown,
  issueDate: unknown,
  documentType: 'invoice' | 'credit_note' = 'invoice',
  seriesId?: unknown,
): string {
  const requested = requestedValue === undefined || requestedValue === null ? '' : String(requestedValue).trim();
  if (requested.length > 50) throw new Error('Die Rechnungsnummer darf höchstens 50 Zeichen enthalten.');
  if (/[\r\n]/.test(requested)) throw new Error('Die Rechnungsnummer darf keine Zeilenumbrüche enthalten.');
  if (!requested) return nextDemoInvoiceNumber(state, issueDate, documentType, seriesId);

  const reserved = new Set([
    ...state.invoices.map(invoice => String(invoice.invoiceNumber || '')),
    ...state.invoiceHistory.map(entry => String(entry.invoiceNumber || '')),
  ].filter(Boolean));
  if (reserved.has(requested)) throw new Error(`Die Rechnungsnummer „${requested}“ ist in diesem Workspace bereits vergeben.`);
  return requested;
}


// ---------------------------------------------------------------------------
// Demo: Support-Tickets und E-Mail-Benachrichtigungen
//
// Im produktiven Betrieb liegen Tickets im Control Plane und die Einstellungen
// je Benutzer in der Datenbank. Die Demo hält beides im Browser, damit sich
// die Oberfläche vollständig ausprobieren lässt; E-Mails gehen keine raus.
// ---------------------------------------------------------------------------

const DEMO_SUPPORT_STORAGE_KEY = 'solooffice-demo-support-v1';
const DEMO_NOTIFICATIONS_STORAGE_KEY = 'solooffice-demo-notifications-v1';

interface DemoSupportState {
  nextNumber: number;
  tickets: DemoRecord[];
  messages: DemoRecord[];
}

function readDemoSupport(): DemoSupportState {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(DEMO_SUPPORT_STORAGE_KEY) : null;
    if (stored) {
      const parsed = JSON.parse(stored) as DemoSupportState;
      if (Array.isArray(parsed.tickets) && Array.isArray(parsed.messages)) return parsed;
    }
  } catch {
    // Beschädigte Ablage: mit leerem Zustand weiterarbeiten.
  }
  return { nextNumber: 1001, tickets: [], messages: [] };
}

function saveDemoSupport(state: DemoSupportState): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(DEMO_SUPPORT_STORAGE_KEY, JSON.stringify(state));
}

function demoTicketDetail(state: DemoSupportState, ticketId: string): DemoRecord {
  const ticket = state.tickets.find(item => item.id === ticketId);
  if (!ticket) throw new Error('Ticket nicht gefunden.');
  const messages = state.messages
    .filter(message => message.ticketId === ticketId)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return { ...ticket, messages, ticket, mail: { sent: false, skipped: true } } as DemoRecord;
}

function demoSupportRequest<T>(parts: string[], method: string, data: DemoRecord): T {
  const state = readDemoSupport();
  if (parts[1] === 'status') return { available: true } as unknown as T;
  if (parts[1] === 'tickets' && !parts[2]) {
    if (method === 'POST') {
      const subject = String(data.subject || '').trim();
      const body = String(data.body || '').trim();
      if (!subject) throw new Error('Bitte einen Betreff angeben.');
      if (!body) throw new Error('Bitte eine Nachricht eingeben.');
      const now = isoDate();
      const ticket: DemoRecord = {
        id: generateUUID(),
        ticketNumber: state.nextNumber,
        reference: `T-${state.nextNumber}`,
        subject,
        status: 'open',
        priority: 'normal',
        category: ['question', 'bug', 'billing', 'feature', 'other'].includes(String(data.category)) ? data.category : 'question',
        source: 'fachapp',
        workspaceId: getDemoActiveWorkspaceId(),
        workspaceName: 'Demo Workspace',
        requesterEmail: 'demo@solooffice.local',
        requesterName: 'Demo Benutzer',
        messageCount: 1,
        lastMessagePreview: body.slice(0, 160),
        lastCustomerMessageAt: now,
        lastAdminMessageAt: null,
        resolvedAt: null,
        closedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      state.nextNumber += 1;
      state.tickets.unshift(ticket);
      state.messages.push({ id: generateUUID(), ticketId: ticket.id, authorType: 'customer', authorName: 'Demo Benutzer', authorEmail: 'demo@solooffice.local', body, createdAt: now });
      // Die Demo antwortet sofort, damit der Verlauf nicht leer wirkt.
      const replyAt = new Date(Date.now() + 1000).toISOString();
      state.messages.push({ id: generateUUID(), ticketId: ticket.id, authorType: 'admin', authorName: 'Demo-Support', authorEmail: null, body: `Vielen Dank für Ihre Anfrage „${subject}“. Im Demo-Modus wird kein Ticket an den Betreiber übermittelt – in der gehosteten Version erscheint es sofort in der Adminkonsole und Sie erhalten eine Bestätigung per E-Mail.`, createdAt: replyAt });
      ticket.status = 'pending';
      ticket.messageCount = 2;
      ticket.lastAdminMessageAt = replyAt;
      ticket.updatedAt = replyAt;
      saveDemoSupport(state);
      const detail = demoTicketDetail(state, ticket.id);
      return { ticket: detail.ticket, messages: detail.messages, mail: { sent: false, skipped: true } } as unknown as T;
    }
    return { tickets: state.tickets.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) } as unknown as T;
  }
  if (parts[1] === 'tickets' && parts[2]) {
    const ticketId = parts[2];
    if (parts[3] === 'messages' && method === 'POST') {
      const body = String(data.body || '').trim();
      if (!body) throw new Error('Bitte eine Nachricht eingeben.');
      const ticket = state.tickets.find(item => item.id === ticketId);
      if (!ticket) throw new Error('Ticket nicht gefunden.');
      if (ticket.status === 'closed') throw new Error('Dieses Ticket ist geschlossen. Bitte eine neue Anfrage stellen.');
      const now = isoDate();
      state.messages.push({ id: generateUUID(), ticketId, authorType: 'customer', authorName: 'Demo Benutzer', authorEmail: 'demo@solooffice.local', body, createdAt: now });
      ticket.status = 'open';
      ticket.resolvedAt = null;
      ticket.lastCustomerMessageAt = now;
      ticket.lastMessagePreview = body.slice(0, 160);
      ticket.messageCount = Number(ticket.messageCount || 0) + 1;
      ticket.updatedAt = now;
      saveDemoSupport(state);
    }
    const detail = demoTicketDetail(state, ticketId);
    return { ticket: detail.ticket, messages: detail.messages } as unknown as T;
  }
  throw new Error('Unbekannter Support-Endpunkt.');
}

function readDemoNotificationSettings(): DemoRecord {
  const defaults: DemoRecord = { id: 'demo', jobsCompleted: false, invoiceDrafts: false, invoiceDraftDays: 3, invoicesOverdue: false, digestHour: 8, lastDigestAt: null, lastDigestError: null };
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(DEMO_NOTIFICATIONS_STORAGE_KEY) : null;
    return stored ? { ...defaults, ...(JSON.parse(stored) as DemoRecord) } : defaults;
  } catch {
    return defaults;
  }
}

function demoNotificationPreview(state: DemoState): DemoRecord {
  const settings = readDemoNotificationSettings();
  const sections: DemoRecord[] = [];
  const draftDays = Number(settings.invoiceDraftDays || 3);
  const cutoff = Date.now() - draftDays * 86400000;
  const completedJobs = state.jobs.filter(job => job.status === 'completed');
  if (completedJobs.length) {
    sections.push({ id: 'jobs_completed', key: 'jobs_completed', title: 'Abgeschlossene Aufträge ohne Rechnung', count: completedJobs.length, items: completedJobs.slice(0, 15).map(job => ({ title: [job.jobNumber, job.title].filter(Boolean).join(' · '), subtitle: String(job.customerName || ''), meta: Number(job.hoursWorked) > 0 ? `${Number(job.hoursWorked)} Std.` : undefined })) });
  }
  const drafts = state.invoices.filter(invoice => invoice.documentType !== 'credit_note' && invoice.status === 'draft' && new Date(String(invoice.createdAt)).getTime() <= cutoff);
  if (drafts.length) {
    sections.push({ id: 'invoice_drafts', key: 'invoice_drafts', title: 'Rechnungsentwürfe, die noch nicht versendet wurden', count: drafts.length, items: drafts.slice(0, 15).map(invoice => ({ title: String(invoice.invoiceNumber || 'Entwurf'), subtitle: String(invoice.customerName || ''), meta: `${Number(invoice.total || 0).toFixed(2)} €` })) });
  }
  const today = dateOnly(isoDate());
  const overdue = state.invoices.filter(invoice => invoice.documentType !== 'credit_note' && ['sent', 'overdue', 'reminded_1x', 'reminded_2x', 'reminded_3x'].includes(String(invoice.status)) && dateOnly(invoice.dueDate) < today);
  if (overdue.length) {
    sections.push({ id: 'invoices_overdue', key: 'invoices_overdue', title: 'Überfällige Rechnungen', count: overdue.length, items: overdue.slice(0, 15).map(invoice => ({ title: String(invoice.invoiceNumber || 'Rechnung'), subtitle: `${invoice.customerName || ''} · fällig seit ${dateOnly(invoice.dueDate)}`, meta: `${Number(invoice.total || 0).toFixed(2)} €` })) });
  }
  const filtered = sections.filter(section => (section.key === 'jobs_completed' && settings.jobsCompleted) || (section.key === 'invoice_drafts' && settings.invoiceDrafts) || (section.key === 'invoices_overdue' && settings.invoicesOverdue));
  const active = settings.jobsCompleted || settings.invoiceDrafts || settings.invoicesOverdue;
  const shown = active ? filtered : sections;
  return { id: 'preview', total: shown.reduce((sum, section) => sum + Number(section.count), 0), sections: shown };
}

function demoNotificationRequest<T>(state: DemoState, parts: string[], method: string, data: DemoRecord): T {
  if (parts[1] === 'preview') return demoNotificationPreview(state) as unknown as T;
  if (parts[1] === 'send-now') {
    const settings = readDemoNotificationSettings();
    if (!(settings.jobsCompleted || settings.invoiceDrafts || settings.invoicesOverdue)) throw new Error('Bitte zuerst mindestens einen Hinweis aktivieren und speichern.');
    const preview = demoNotificationPreview(state);
    if (!Number(preview.total)) return { sent: false, message: 'Aktuell gibt es keine offenen Punkte – es wurde keine E-Mail gesendet.' } as unknown as T;
    return { sent: false, message: `Im Demo-Modus werden keine E-Mails versendet. Die Zusammenfassung hätte ${preview.total} ${Number(preview.total) === 1 ? 'Punkt' : 'Punkte'} enthalten.` } as unknown as T;
  }
  if (method === 'PUT') {
    const draftDays = Number(data.invoiceDraftDays);
    const digestHour = Number(data.digestHour);
    if (!Number.isInteger(draftDays) || draftDays < 1 || draftDays > 60) throw new Error('Die Wartezeit für Entwürfe muss zwischen 1 und 60 Tagen liegen.');
    if (!Number.isInteger(digestHour) || digestHour < 0 || digestHour > 23) throw new Error('Die Uhrzeit muss zwischen 0 und 23 Uhr liegen.');
    const next: DemoRecord = { id: 'demo', jobsCompleted: data.jobsCompleted === true, invoiceDrafts: data.invoiceDrafts === true, invoiceDraftDays: draftDays, invoicesOverdue: data.invoicesOverdue === true, digestHour, lastDigestAt: null, lastDigestError: null };
    if (typeof localStorage !== 'undefined') localStorage.setItem(DEMO_NOTIFICATIONS_STORAGE_KEY, JSON.stringify(next));
    return { settings: next, email: 'demo@solooffice.local' } as unknown as T;
  }
  return { settings: readDemoNotificationSettings(), email: 'demo@solooffice.local' } as unknown as T;
}

export async function demoRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const state = readState();
  const method = options.method || 'GET';
  const path = endpoint.split('?')[0];
  const queryParams = new URLSearchParams(endpoint.split('?')[1] || '');
  const parts = path.split('/').filter(Boolean);
  const resource = parts[0];
  currentRequestMutates = isUserEdit(method, payload(options));
  const id = parts[1];
  const data = payload(options);

  if (path === '/imports/payment-providers') {
    throw new Error('Der Import von Zahlungsdienstleistern ist im Demo-Modus nicht verfügbar.');
  }

  if (resource === 'work-location-days') {
    const days = state.workLocationDays || (state.workLocationDays = []);
    if (method === 'GET' && !id) {
      const from = queryParams.get('from') || '';
      const to = queryParams.get('to') || '';
      try {
        assertDemoDate(from, 'Startdatum');
        assertDemoDate(to, 'Enddatum');
      } catch {
        throw new Error('Bitte einen gültigen Zeitraum mit Start- und Enddatum angeben.');
      }
      if (from > to) throw new Error('Bitte einen gültigen Zeitraum mit Start- und Enddatum angeben.');
      const count = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 + 1;
      if (count > 400) throw new Error('Der angefragte Zeitraum darf höchstens 400 Tage umfassen.');
      return days.filter(day => String(day.date) >= from && String(day.date) <= to) as unknown as T;
    }
    if (method === 'POST' && id === 'bulk') {
      if (!Array.isArray(data.dates) || data.dates.length < 1 || data.dates.length > 400) throw new Error('Bitte zwischen 1 und 400 tatsächliche Arbeitstage auswählen.');
      if (!['home_majority', 'home_no_other_workspace'].includes(String(data.dayType))) throw new Error('Ungültige Tagesart.');
      if (data.reviewed !== true) throw new Error('Bitte bestätigen Sie, dass Sie die ausgewählten Tage und die Tagesart geprüft haben.');
      const dates = data.dates.map((value: unknown) => String(value || ''));
      dates.forEach(date => assertDemoDate(date, 'Datum'));
      if (new Set(dates).size !== dates.length) throw new Error('Ein Datum wurde mehrfach ausgewählt.');
      const today = todayLocal(typeof state.company.timeZone === 'string' ? state.company.timeZone : undefined);
      if (dates.some(date => date > today)) throw new Error('Zukünftige Arbeitstage können erst nach der tatsächlichen Tätigkeit erfasst werden.');
      const created = dates
        .filter(date => !days.some(day => day.date === date))
        .map(date => ({
          id: date,
          date,
          dayType: data.dayType,
          reviewedAt: isoDate(),
          createdAt: isoDate(),
          updatedAt: isoDate(),
        }));
      days.push(...created);
      days.sort((left, right) => String(left.date).localeCompare(String(right.date)));
      saveState(state);
      return created as unknown as T;
    }
    if (method === 'PUT' && id) {
      assertDemoDate(id, 'Datum');
      if (id > todayLocal(typeof state.company.timeZone === 'string' ? state.company.timeZone : undefined)) throw new Error('Ein Arbeitstag kann erst nach der tatsächlichen Tätigkeit erfasst werden.');
      if (!['home_majority', 'home_no_other_workspace'].includes(String(data.dayType))) throw new Error('Ungültige Tagesart.');
      if (data.reviewed !== true) throw new Error('Bitte bestätigen Sie, dass Sie die tatsächliche Arbeitssituation korrekt erfasst haben.');
      const existing = days.find(day => day.date === id);
      const record = {
        id,
        date: id,
        dayType: data.dayType,
        reviewedAt: isoDate(),
        createdAt: existing?.createdAt || isoDate(),
        updatedAt: isoDate(),
      };
      if (existing) days[days.indexOf(existing)] = record; else days.push(record);
      days.sort((left, right) => String(left.date).localeCompare(String(right.date)));
      saveState(state);
      return record as unknown as T;
    }
    if (method === 'DELETE' && id) {
      assertDemoDate(id, 'Datum');
      state.workLocationDays = days.filter(day => day.date !== id);
      saveState(state);
      return undefined as T;
    }
    throw new Error('Ungültige Arbeitsort-Anfrage.');
  }

  const financeState = () => {
    state.extensions ||= demoExtensionList({
      taxesAcceptedAt: null,
      jobTrackingEnabled: state.company.jobTrackingEnabled,
      quotesEnabled: state.company.quotesEnabled,
      reportingEnabled: state.company.reportingEnabled,
    });
    state.taxProfiles ||= [];
    state.recurringExpenses ||= [];
    state.recurringExpenseRuns ||= [];
    state.levyPayments ||= [];
    state.vatPayments ||= [];
    return state;
  };
  const taxesActive = () => canAccessDemoFinance({ enabled: demoTaxesEnabled(financeState().extensions || []), hasSettingsPermission: true });
  const assertTaxesActive = () => {
    if (!taxesActive()) {
      throw new DemoApiError('Diese Erweiterung ist nicht aktiviert.', 403, 'EXTENSION_DISABLED');
    }
  };
  const extensionChanged = (extension: WorkspaceExtension) => {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('solooffice-extensions-changed', {
      detail: { workspaceId: getDemoActiveWorkspaceId(), extension },
    }));
  };
  const publicRun = (run: RecurringExpenseRun & { snapshot?: Record<string, unknown> }) => {
    const visible = { ...run };
    delete visible.snapshot;
    return visible;
  };

  if (resource === 'courses' || resource === 'direct-debits') {
    financeState();
    const entryById = (entryId: string) => state.euerEntries.find(entry => entry.id === entryId);
    const addEntry = (values: DemoRecord): string => {
      const entry: DemoRecord = { ...values, id: generateUUID(), status: 'active', createdAt: isoDate(), updatedAt: isoDate() };
      state.euerEntries.push(entry);
      state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'created', reason: '', oldData: null, newData: { ...entry }, changedAt: isoDate() });
      return entry.id;
    };
    const response = handleDemoCourses({
      courses: state.courses, today: demoDocumentDay(state), customers: state.customers, invoices: state.invoices, company: state.company,
      enabled: state.extensions!.some(extension => extension.id === 'courses' && extension.enabled),
      store: next => { state.courses = next; },
      fail: (message, status = 400) => { throw new DemoApiError(message, status, ''); },
      createInvoice: values => {
        const dates = demoInvoiceDates(state, values);
        const record: DemoRecord = {
          ...values, ...calculateItems(values.items as DemoRecord[], 'invoice', values as DemoRecord), ...dates, id: generateUUID(), status: 'draft', documentType: 'invoice',
          invoiceNumber: nextDemoInvoiceNumber(state, dates.issueDate), createdAt: isoDate(), updatedAt: isoDate(),
        };
        captureDemoInvoice(state, record);
        state.invoices.push(record);
        recordInvoiceHistory(state, record, 'created', null, record);
        return record;
      },
      openCents: invoice => invoice.status === 'paid' ? 0 : Math.max(0, Math.round(Number(invoice.total) * 100) - Math.round(demoPaidAmount(state, invoice as DemoRecord) * 100)),
      pay: (invoice, amountCents, day) => {
        const net = Number(invoice.total) - Number(invoice.taxAmount || 0);
        const entryId = addEntry({
          entryType: 'income', entryDate: day, description: `Zahlung Rechnung ${invoice.invoiceNumber}`, category: 'operating_income', amount: amountCents / 100,
          taxRate: net > 0 ? Number(invoice.taxAmount || 0) / net * 100 : 0, notes: 'SEPA-Lastschrift', sourceType: 'invoice_payment', sourceId: invoice.id,
        } as unknown as DemoRecord);
        syncDemoInvoicePaymentStatus(state, invoice.id);
        return entryId;
      },
      voidPayment: (entryId, reason) => {
        const entry = entryById(entryId);
        if (!entry) return;
        Object.assign(entry, { status: 'voided', correctionReason: reason, updatedAt: isoDate() });
        syncDemoInvoicePaymentStatus(state, entry.sourceId);
      },
      bookFee: (cents, day, invoiceNumber) => {
        addEntry({ entryType: 'expense', entryDate: day, description: `Gebühr Rücklastschrift ${invoiceNumber}`, category: 'bank_fees', amount: cents / 100, taxRate: 0, sourceType: 'manual' } as unknown as DemoRecord);
      },
    }, method, parts, queryParams, data);
    saveState(state);
    return response as T;
  }

  const demoFail = (message: string, status = 400): never => { throw new DemoApiError(message, status, ''); };
  if (resource === 'number-series') {
    const response = handleDemoNumberSeries({ series: state.numberSeries ?? [], company: state.company, invoices: state.invoices, store: next => { state.numberSeries = next; }, fail: demoFail }, method, id, data);
    saveState(state);
    return response as T;
  }
  if (resource === 'shop') {
    financeState();
    const response = handleDemoShop({
      shop: state.shop, today: demoDocumentDay(state), invoices: state.invoices, company: state.company, fail: demoFail,
      enabled: state.extensions!.some(extension => extension.id === 'shop' && extension.enabled),
      store: next => { state.shop = next; },
      createCustomer: values => {
        const last = Math.max(0, ...state.customers.map(item => Number(item.customerNumber)).filter(Number.isFinite));
        const customer: DemoRecord = { ...values, id: generateUUID(), customerNumber: String(last + 1).padStart(4, '0'), isActive: true, additionalEmails: [], hourlyRates: [], materials: [], createdAt: isoDate(), updatedAt: isoDate() };
        state.customers.push(customer);
        return customer;
      },
      createDocument: (documentType, values) => {
        const dates = demoInvoiceDates(state, values);
        const sign = documentType === 'credit_note' ? -1 : 1;
        const items = (values.items as DemoRecord[]).map(item => ({ ...item, id: generateUUID(), unitPrice: sign * Number(item.unitPrice) }));
        const record: DemoRecord = {
          ...values, ...calculateItems(items, documentType, { ...values, agreedTotal: sign * Number(values.agreedTotal) } as unknown as DemoRecord), ...dates, id: generateUUID(), documentType,
          invoiceNumber: nextDemoInvoiceNumber(state, dates.issueDate, documentType, values.numberSeriesId), createdAt: isoDate(), updatedAt: isoDate(),
        };
        captureDemoInvoice(state, record);
        state.invoices.push(record);
        recordInvoiceHistory(state, record, 'created', null, record);
        return record;
      },
      pay: (invoice, amountCents, day) => {
        const net = Number(invoice.total) - Number(invoice.taxAmount || 0);
        const entry = {
          id: generateUUID(), status: 'active', createdAt: isoDate(), updatedAt: isoDate(), entryType: 'income', entryDate: day, description: `Zahlung Rechnung ${invoice.invoiceNumber}`, category: 'operating_income',
          amount: amountCents / 100, taxRate: net > 0 ? Number(invoice.taxAmount || 0) / net * 100 : 0, notes: 'Aus dem Shop', sourceType: 'invoice_payment', sourceId: invoice.id,
        } as unknown as DemoRecord;
        state.euerEntries.push(entry);
        syncDemoInvoicePaymentStatus(state, invoice.id as string);
      },
    }, method, parts, queryParams, data);
    saveState(state);
    return response as T;
  }

  if (resource === 'extensions') {
    financeState();
    // Auch vor dem Umschalten abgleichen: Ein älterer Demo-Stand kennt neue Erweiterungen noch nicht.
    const stored = new Map(state.extensions!.map(extension => [extension.id, extension]));
    const catalog = demoExtensionList({
      taxesAcceptedAt: stored.get('taxes')?.acceptedAt,
      jobTrackingEnabled: state.company.jobTrackingEnabled,
      quotesEnabled: state.company.quotesEnabled,
      reportingEnabled: state.company.reportingEnabled,
    });
    // Bisherige Module folgen den Firmendaten, alle anderen dem gemerkten Schalter.
    state.extensions = catalog.map(extension => {
      const previous = extension.legacyCompanyField ? undefined : stored.get(extension.id);
      return previous ? { ...extension, enabled: previous.enabled, acceptedAt: previous.acceptedAt } : extension;
    });
    if (method === 'GET' && !id) return state.extensions as unknown as T;
    if (method === 'PUT' && id) {
      const extensionId = demoExtensionId(id);
      if (!extensionId || Object.keys(data).some(key => !['enabled', 'acceptDisclaimer'].includes(key))
        || typeof data.enabled !== 'boolean' || (data.acceptDisclaimer !== undefined && data.acceptDisclaimer !== true)) {
        throw new Error('Ungültige Erweiterungseinstellung.');
      }
      const current = state.extensions!.find(extension => extension.id === extensionId);
      if (!current) throw new Error('Erweiterung nicht gefunden.');
      const requiresConsent = getExtensionDefinition(extensionId)?.requiresConsent === true;
      if (requiresConsent && data.enabled && !current.acceptedAt && data.acceptDisclaimer !== true) {
        throw new Error('Bitte bestätigen Sie zuerst den Hinweis zu dieser Erweiterung.');
      }
      const acceptedAt = requiresConsent && data.enabled && !current.acceptedAt ? new Date().toISOString() : current.acceptedAt;
      const updated = { ...current, enabled: data.enabled && current.available, acceptedAt };
      state.extensions = state.extensions!.map(extension => extension.id === extensionId ? updated : extension);
      if (current.legacyCompanyField) {
        const field = current.legacyCompanyField === 'job_tracking_enabled' ? 'jobTrackingEnabled'
          : current.legacyCompanyField === 'quotes_enabled' ? 'quotesEnabled' : 'reportingEnabled';
        state.company[field] = data.enabled;
      }
      saveState(state);
      extensionChanged(updated);
      return updated as unknown as T;
    }
  }

  if (resource === 'tax-profile' && id) {
    assertTaxesActive();
    const year = /^\d{4}$/.test(id) ? Number(id) : NaN;
    if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Steuerjahr.');
    financeState();
    const profiles = state.taxProfiles!;
    const profileAt = () => profiles.find(profile => profile.year === year) || demoDefaultTaxProfile(year);
    const persistProfile = (profile: TaxProfile) => {
      state.taxProfiles = profiles.some(item => item.year === year)
        ? profiles.map(item => item.year === year ? profile : item) : [...profiles, profile];
      saveState(state);
      return profile;
    };
    if (parts.length === 2 && method === 'GET') return profileAt() as unknown as T;
    if (parts.length === 2 && method === 'PUT') {
      const payloadValue = validateDemoTaxProfile(data, year);
      if (!payloadValue.valid) throw new Error(payloadValue.errors.join(' '));
      const current = profileAt();
      if (typeof payloadValue.value?.churchTaxLiable === 'boolean' && !current.churchTaxConsentAt) {
        throw new Error('Für diese Angabe ist zuerst eine gesonderte Einwilligung erforderlich.');
      }
      return persistProfile({ ...current, ...payloadValue.value, disclaimerAcceptedAt: current.disclaimerAcceptedAt,
        churchTaxConsentAt: current.churchTaxConsentAt, paramsVersion: current.paramsVersion, updatedAt: new Date().toISOString() }) as unknown as T;
    }
    if (parts[2] === 'copy' && method === 'POST') {
      if (Object.keys(data).length !== 1 || !Number.isInteger(data.targetYear) || Number(data.targetYear) < 2000
        || Number(data.targetYear) > 2200 || Number(data.targetYear) === year) throw new Error('Ungültiges Zieljahr.');
      const targetYear = Number(data.targetYear);
      const targetProfile = profiles.find(profile => profile.year === targetYear);
      const copied = { ...profileAt(), ...(targetProfile?.id ? { id: targetProfile.id } : {}), year: targetYear,
        churchTaxLiable: targetProfile?.churchTaxLiable ?? null, churchTaxConsentAt: targetProfile?.churchTaxConsentAt ?? null,
        disclaimerAcceptedAt: state.extensions!.find(extension => extension.id === 'taxes')?.acceptedAt || null,
        paramsVersion: demoDefaultTaxProfile(targetYear).paramsVersion, updatedAt: new Date().toISOString() };
      state.taxProfiles = targetProfile ? profiles.map(profile => profile.year === targetYear ? copied : profile) : [...profiles, copied];
      saveState(state);
      return copied as unknown as T;
    }
    if (parts[2] === 'disclaimer' && method === 'POST') {
      if (Object.keys(data).length !== 1 || data.accepted !== true) throw new Error('Die Bestätigung muss ausdrücklich erfolgen.');
      return persistProfile({ ...profileAt(), disclaimerAcceptedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }) as unknown as T;
    }
    if (parts[2] === 'church-consent' && method === 'POST') {
      if (typeof data.consented !== 'boolean' || Object.keys(data).some(key => !['consented', 'liable'].includes(key))
        || (data.consented && typeof data.liable !== 'boolean') || (!data.consented && Object.hasOwn(data, 'liable'))) {
        throw new Error('Ungültige Einwilligungsangabe.');
      }
      return persistProfile({ ...profileAt(), churchTaxLiable: data.consented ? data.liable as boolean : null,
        churchTaxConsentAt: data.consented ? new Date().toISOString() : null, updatedAt: new Date().toISOString() }) as unknown as T;
    }
  }

  if (resource === 'recurring-expenses') {
    financeState();
    const expenses = state.recurringExpenses!;
    const runs = state.recurringExpenseRuns!;
    const privateAllowed = () => taxesActive();
    const visibleExpense = (expense: RecurringExpense) => !expense.archivedAt && (expense.scope === 'business' || privateAllowed());
    const expenseFromInput = (input: DemoRecord, current?: RecurringExpense): RecurringExpense => {
      if ((input.scope === 'private_levy' && input.category === 'ust') || input.category === 'ust') throw new Error('Umsatzsteuer wird als betriebliche Zahlung verwaltet und kann nicht als private Abgabe oder Fixkosten-Vorlage angelegt werden.');
      const immutablePriceChanges = (current?.priceChanges || []).filter(change => change.validFrom <= todayLocal())
        .map(change => ({ validFrom: change.validFrom, amount: change.amountGross, taxRate: current?.taxRate ?? null }));
      const keepStatus = current && (input.status == null || input.status === '') ? { status: current.status } : {};
      const checked = validateDemoExpense({ ...(current || {}), ...input, ...keepStatus }, todayLocal(), immutablePriceChanges);
      if (typeof checked === 'string') throw new Error(checked);
      const interval: RecurringExpense['interval'] = checked.interval === 'monthly' || checked.interval === 'quarterly'
        || checked.interval === 'half_yearly' || checked.interval === 'yearly'
        ? checked.interval
        : checked.intervalUnit === 'year' ? 'yearly' : checked.intervalValue === 3 ? 'quarterly' : checked.intervalValue === 6 ? 'half_yearly' : 'custom';
      const intervalCount = checked.intervalUnit === 'year' ? checked.intervalValue * 12 : checked.intervalValue;
      return {
        id: current?.id || generateUUID(), name: checked.name, counterparty: checked.counterparty || '', category: checked.category,
        amountGross: checked.amount, taxRate: checked.taxRate, interval, intervalCount,
        intervalUnit: checked.intervalUnit === 'week' ? 'weeks' : 'months', startDate: checked.startDate,
        endDate: checked.endDate, noticePeriodDays: checked.cancellationNoticeDays, cancelledOn: checked.cancelledOn,
        status: checked.status, pauses: checked.pauses,
        priceChanges: checked.priceChanges.map(change => ({ validFrom: change.validFrom, amountGross: change.amount })),
        automaticBooking: checked.autoConfirm, scope: checked.scope, levyKind: checked.scope === 'private_levy' ? checked.category as RecurringExpense['levyKind'] : null,
        linkedReceiptId: checked.linkedReceiptId, notes: checked.notes || '', nextDueDate: current?.nextDueDate || checked.nextDueDate,
        createdAt: current?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
    };
    if (!id && method === 'GET') return expenses.filter(visibleExpense) as unknown as T;
    if (!id && method === 'POST') {
      if (data.category === 'ust') throw new Error('Umsatzsteuer wird als betriebliche Zahlung verwaltet und kann nicht als private Abgabe oder Fixkosten-Vorlage angelegt werden.');
      if (data.scope === 'private_levy') assertTaxesActive();
      const created = expenseFromInput(data);
      state.recurringExpenses = [...expenses, created];
      saveState(state);
      return created as unknown as T;
    }
    if (id === 'runs' && parts.length === 2 && method === 'GET') {
      const yearParam = queryParams.get('year');
      if (yearParam && (!/^\d{4}$/.test(yearParam) || Number(yearParam) < 2000 || Number(yearParam) > 2200)) throw new Error('Ungültiges Jahr.');
      const dueOnly = queryParams.get('dueOnly') === 'true';
      const today = todayLocal();
      const permittedIds = new Set(expenses.filter(visibleExpense).map(expense => expense.id));
      return runs.filter(run => permittedIds.has(run.expenseId)
        && (!yearParam || run.dueDate.startsWith(`${yearParam}-`)) && (!dueOnly || run.dueDate <= today)
        && (run.status !== 'planned' || (() => {
          const expense = expenses.find(item => item.id === run.expenseId);
          return expense ? isRecurringExpenseDue(expense, run.dueDate) : false;
        })())
      ).map(publicRun) as unknown as T;
    }
    if (id === 'generate' && method === 'POST') {
      if (Object.keys(data).some(key => !['throughDate', 'autoConfirm'].includes(key)) || (data.autoConfirm !== undefined && typeof data.autoConfirm !== 'boolean')) throw new Error('Ungültige Generierungsangaben.');
      const throughDate = String(data.throughDate || '');
      const today = todayLocal();
      const autoConfirmRequested = data.autoConfirm !== false;
      const generated: (RecurringExpenseRun & { snapshot?: Record<string, unknown> })[] = [];
      let processedDueDates = 0;
      // Bereits vorhandene offene Opt-in-Läufe bleiben bestätigbar, auch wenn
      // nextDueDate nach ihrer ersten Anlage schon auf das Folgeraster zeigt.
      if (autoConfirmRequested) {
        for (const run of runs) {
          const expense = expenses.find(item => item.id === run.expenseId);
          if (run.status !== 'planned' || run.dueDate > today || run.dueDate > throughDate
            || !expense?.automaticBooking || !visibleExpense(expense) || !isRecurringExpenseDue(expense, run.dueDate)) continue;
          confirmExpenseRun(run, today);
          generated.push(run);
        }
      }
      for (const expense of expenses.filter(item => (['active', 'paused'].includes(item.status) || item.status === 'ended' && item.endDate) && visibleExpense(item))) {
        const dueDates = demoExpenseDueDates(expense, throughDate, 2000 - processedDueDates, today);
        processedDueDates += dueDates.processedCount;
        if (processedDueDates > 2000) throw new TypeError('Zu viele Fälligkeiten für einen einzelnen Generierungslauf.');
        for (const dueDate of dueDates.dates) {
          let run = runs.find(item => item.expenseId === expense.id && item.dueDate === dueDate);
          if (!run) {
            run = demoRunRecord(expense, dueDate, generateUUID());
            runs.push(run);
            generated.push(run);
          } else if (run.status !== 'planned') {
            continue;
          }
          if (autoConfirmRequested && expense.automaticBooking && dueDate <= today && run.status === 'planned') confirmExpenseRun(run, today);
          if (!generated.includes(run) && run.status === 'confirmed') generated.push(run);
        }
        expense.nextDueDate = dueDates.nextDueDate;
        expense.updatedAt = new Date().toISOString();
      }
      saveState(state);
      return generated.map(publicRun) as unknown as T;
    }
    if (id === 'runs' && parts[2] && ['confirm', 'skip'].includes(parts[3]) && method === 'POST') {
      const run = runs.find(item => item.id === parts[2]);
      if (!run) throw new Error('Fälligkeitslauf nicht gefunden.');
      const expense = expenses.find(item => item.id === run.expenseId);
      if (run.scope === 'private_levy' || expense?.scope === 'private_levy') assertTaxesActive();
      if (parts[3] === 'skip') {
        if (Object.keys(data).length) throw new Error('Ungültige Angaben.');
        if (run.status === 'confirmed') throw new Error('Ein bestätigter Lauf kann nicht übersprungen werden.');
        run.status = 'skipped';
        saveState(state);
        return publicRun(run) as unknown as T;
      }
      if (run.status === 'confirmed') return publicRun(run) as unknown as T;
      if (run.status === 'skipped') throw new Error('Ein übersprungener Lauf kann nicht als bezahlt bestätigt werden.');
      confirmExpenseRun(run, String(data.paidOn || ''));
      saveState(state);
      return publicRun(run) as unknown as T;
    }
    if (id && !parts[2] && method === 'PUT') {
      const index = expenses.findIndex(expense => expense.id === id);
      if (index < 0) throw new Error('Fixkosten-Vorlage nicht gefunden.');
      const current = expenses[index];
      if (current.scope === 'private_levy' || data.scope === 'private_levy') assertTaxesActive();
      const updated = expenseFromInput(data, current);
      const today = todayLocal();
      const hasRuns = runs.some(run => run.expenseId === id);
      if (hasRuns && (updated.scope !== current.scope || updated.category !== current.category)) {
        throw new Error('Bereich und Kategorie können nach dem ersten Fälligkeitslauf nicht geändert werden.');
      }
      const scheduleChanged = updated.startDate !== current.startDate || updated.intervalCount !== current.intervalCount
        || updated.intervalUnit !== current.intervalUnit || updated.endDate !== current.endDate
        || updated.cancelledOn !== current.cancelledOn || updated.noticePeriodDays !== current.noticePeriodDays
        || updated.status !== current.status || JSON.stringify(updated.pauses) !== JSON.stringify(current.pauses || []);
      if (scheduleChanged) updated.nextDueDate = occurrenceOnOrAfter(updated.startDate, today, updated.intervalCount, updated.intervalUnit === 'weeks' ? 'week' : 'month');
      if (scheduleChanged) {
        state.recurringExpenseRuns = runs.filter(run => !(run.expenseId === id && run.status === 'planned' && run.dueDate >= today));
      } else {
        for (const run of runs) if (run.expenseId === id && run.status === 'planned' && run.dueDate >= today) {
          if (!isRecurringExpenseDue(updated, run.dueDate)) {
            state.recurringExpenseRuns = state.recurringExpenseRuns!.filter(item => item.id !== run.id);
            continue;
          }
          // Preisänderungen aktualisieren nur strikt zukünftige Snapshots.
          if (run.dueDate > today) {
            run.snapshot = demoRunRecord(updated, run.dueDate, run.id).snapshot;
            run.amountGross = Number(run.snapshot?.amount || 0);
          }
        }
      }
      updated.updatedAt = new Date().toISOString();
      expenses[index] = updated;
      saveState(state);
      return updated as unknown as T;
    }
    if (id && !parts[2] && method === 'DELETE') {
      const index = expenses.findIndex(expense => expense.id === id);
      if (index < 0) throw new Error('Fixkosten-Vorlage nicht gefunden.');
      if (expenses[index].scope === 'private_levy') assertTaxesActive();
      const today = todayLocal();
      if (runs.some(run => run.expenseId === id && run.status === 'planned' && run.dueDate <= today)) throw new Error('Es gibt noch offene Fälligkeiten. Buchen oder überspringen Sie diese zuerst.');
      state.recurringExpenseRuns = runs.filter(run => !(run.expenseId === id && run.status === 'planned' && run.dueDate > today));
      const hasHistory = runs.some(run => run.expenseId === id && ['confirmed', 'skipped'].includes(run.status));
      if (hasHistory) {
        expenses.find(expense => expense.id === id)!.archivedAt = new Date().toISOString();
        expenses.find(expense => expense.id === id)!.status = 'ended';
      } else state.recurringExpenses = expenses.filter(expense => expense.id !== id);
      saveState(state);
      return (hasHistory ? { archived: true } : { deleted: true }) as T;
    }
  }

  if (resource === 'euer-forecasts') {
    state.euerForecasts ||= [];
    const forecasts = state.euerForecasts;
    const normalize = (input: DemoRecord, current?: DemoRecord): DemoRecord => {
      const entryType = String(input.entryType || ''), description = String(input.description || '').trim();
      const amount = Number(input.amount), date = assertDemoDate(input.date, 'Prognosedatum');
      const category = input.category ? String(input.category) : null;
      const allowed = ['operating_income','other_income','materials','office','software','telecommunications','travel','vehicle','marketing','professional_services','insurance','bank_fees','rent','memberships','allowance','other_expense'];
      if (!['income','expense'].includes(entryType) || !description || description.length > 255 || !Number.isFinite(amount) || amount < 0 || category && !allowed.includes(category)) throw new Error('Bitte Art, Datum, Bezeichnung, Kategorie und Betrag prüfen.');
      return { id: current?.id || generateUUID(), entryType, date, description, category, amount,
        createdAt: current?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    };
    if (!id && method === 'GET') {
      const year = Number(queryParams.get('year'));
      if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Jahr.');
      return forecasts.filter(item => String(item.date).startsWith(`${year}-`)) as unknown as T;
    }
    if (!id && method === 'POST') { const created = normalize(data); forecasts.push(created); saveState(state); return created as unknown as T; }
    if (id && method === 'PUT') { const index = forecasts.findIndex(item => item.id === id); if (index < 0) throw new Error('Prognose nicht gefunden.'); forecasts[index] = normalize(data, forecasts[index]); saveState(state); return forecasts[index] as unknown as T; }
    if (id && method === 'DELETE') { const next = forecasts.filter(item => item.id !== id); if (next.length === forecasts.length) throw new Error('Prognose nicht gefunden.'); state.euerForecasts = next; saveState(state); return { deleted: true } as T; }
  }

  if (resource === 'euer-allowances' && parts[1] === 'series') {
    state.euerAllowanceSeries ||= [];
    const seriesList = state.euerAllowanceSeries;
    const seriesId = parts[2];
    const bookDue = (series: DemoRecord) => {
      const shape = { id: String(series.id), year: Number(series.year), allowanceKind: String(series.allowanceKind), description: String(series.description),
        annualAmount: Number(series.annualAmount), fromMonth: Number(series.fromMonth), toMonth: Number(series.toMonth), cancelledAt: (series.cancelledAt as string | null) ?? null,
        details: (series.details || {}) as { source?: string } };
      const bookedIds: string[] = [];
      for (const item of dueSeriesMonths(shape, state.euerEntries.map(entry => ({ allowanceSeriesId: entry.allowanceSeriesId as string | null, entryDate: String(entry.entryDate) })), todayLocal())) {
        const record: DemoRecord = { ...allowanceSeriesMonthEntry(shape, item.month, item.amount), id: generateUUID(), status: 'active', createdAt: isoDate(), updatedAt: isoDate() };
        state.euerEntries.push(record);
        state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: record.id, action: 'created', reason: '', oldData: null, newData: { ...record }, changedAt: isoDate() });
        bookedIds.push(String(record.id));
      }
      return bookedIds;
    };
    if (!seriesId && method === 'GET') {
      const year = Number(queryParams.get('year'));
      if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Jahr.');
      return seriesList.filter(item => Number(item.year) === year) as unknown as T;
    }
    if (!seriesId && method === 'POST') {
      const value = validateAllowanceSeries(data);
      if (typeof value === 'string') throw new Error(value);
      const { source, ...rest } = value;
      const series: DemoRecord = { ...rest, id: generateUUID(), details: { version: 1, source }, cancelledAt: null, createdAt: isoDate(), updatedAt: isoDate() };
      seriesList.push(series);
      const bookedIds = bookDue(series);
      saveState(state);
      return { series, bookedIds } as unknown as T;
    }
    const series = seriesList.find(item => item.id === seriesId);
    if (!series) throw new DemoApiError('Pauschale nicht gefunden.', 404, 'NOT_FOUND');
    if (method === 'POST' && parts[3] === 'book') {
      if (series.cancelledAt) throw new DemoApiError('Die Pauschale wurde storniert.', 409, 'CONFLICT');
      const bookedIds = bookDue(series);
      saveState(state);
      return { series, bookedIds } as unknown as T;
    }
    if (method === 'POST' && parts[3] === 'cancel') {
      if (series.cancelledAt) throw new DemoApiError('Die Pauschale wurde bereits storniert.', 409, 'CONFLICT');
      const reason = String(data.reason || 'Zeitanteilige Pauschale storniert');
      const voidedIds: string[] = [];
      state.euerEntries = state.euerEntries.map(entry => {
        if (entry.allowanceSeriesId !== seriesId || entry.status === 'voided') return entry;
        const voided = { ...entry, status: 'voided', correctionReason: reason, updatedAt: isoDate() };
        state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'voided', reason, oldData: { ...entry }, newData: null, changedAt: isoDate() });
        voidedIds.push(String(entry.id));
        return voided;
      });
      series.cancelledAt = isoDate();
      series.updatedAt = isoDate();
      saveState(state);
      return { series, voidedIds } as unknown as T;
    }
  }

  if (resource === 'income-tax-items') {
    state.incomeTaxItems ||= [];
    const items = state.incomeTaxItems;
    const normalize = (input: DemoRecord, current?: DemoRecord): DemoRecord => {
      const year = Number(input.year), kind = String(input.kind || ''), description = String(input.description || '').trim(), amount = Number(input.amount);
      const paidOn = input.paidOn ? assertDemoDate(input.paidOn, 'Zahlungsdatum') : null;
      if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Steuerjahr.');
      if (!(INCOME_TAX_ITEM_KINDS as readonly string[]).includes(kind)) throw new Error('Ungültige Art.');
      if (!description || description.length > 255) throw new Error('Eine Bezeichnung ist erforderlich und darf höchstens 255 Zeichen enthalten.');
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Der Betrag muss eine Zahl ab 0 sein.');
      if (paidOn && Number(paidOn.slice(0, 4)) !== year) throw new Error('Das Zahlungsdatum muss im Steuerjahr liegen.');
      return { id: current?.id || generateUUID(), year, kind, description, amount: Math.round(amount * 100) / 100, paidOn, notes: String(input.notes || '').trim(),
        createdAt: current?.createdAt || isoDate(), updatedAt: isoDate() };
    };
    if (!id && method === 'GET') {
      const year = Number(queryParams.get('year'));
      if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Jahr.');
      return items.filter(item => Number(item.year) === year) as unknown as T;
    }
    if (!id && method === 'POST') { const created = normalize(data); items.push(created); saveState(state); return created as unknown as T; }
    if (id && method === 'PUT') { const index = items.findIndex(item => item.id === id); if (index < 0) throw new Error('Posten nicht gefunden.'); items[index] = normalize(data, items[index]); saveState(state); return items[index] as unknown as T; }
    if (id && method === 'DELETE') { const next = items.filter(item => item.id !== id); if (next.length === items.length) throw new Error('Posten nicht gefunden.'); state.incomeTaxItems = next; saveState(state); return { deleted: true } as T; }
  }

  if (resource === 'levy-payments') {
    assertTaxesActive();
    financeState();
    const payments = state.levyPayments!;
    const allowedKeys = new Set(['kind', 'year', 'period', 'periodStart', 'periodEnd', 'dueDate', 'paidOn', 'amount', 'source', 'notes']);
    const checkedLevy = (input: DemoRecord) => {
      if (Object.keys(input).some(key => !allowedKeys.has(key))) throw new Error('Ungültige Abgabenangaben.');
      const result = validateDemoLevy(input, todayLocal());
      if (typeof result === 'string') throw new Error(result);
      return result;
    };
    if (!id && method === 'GET') {
      const yearParam = queryParams.get('year');
      if (yearParam && (!/^\d{4}$/.test(yearParam) || Number(yearParam) < 2000 || Number(yearParam) > 2200)) throw new Error('Ungültiges Jahr.');
      return payments.filter(payment => !yearParam || payment.year === Number(yearParam)) as unknown as T;
    }
    if (!id && method === 'POST') {
      const payment = { id: generateUUID(), ...checkedLevy(data) } as LevyPayment;
      state.levyPayments = [...payments, payment];
      saveState(state);
      return payment as unknown as T;
    }
    if (id && method === 'PUT') {
      const index = payments.findIndex(payment => payment.id === id);
      if (index < 0) throw new Error('Abgabenzahlung nicht gefunden.');
      if (payments[index].expenseRunId) throw new Error('Zahlungen aus Fixkostenläufen werden an der Vorlage verwaltet.');
      const current = payments[index];
      const currentPayload = Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'id' && key !== 'expenseRunId')) as DemoRecord;
      const merged = { ...currentPayload, ...data } as DemoRecord;
      if (data.year !== undefined || data.period !== undefined) {
        merged.year = data.year ?? current.year;
        merged.period = data.period ?? `${String(merged.year)}-${current.period.slice(5, 7)}`;
        delete merged.periodStart;
      }
      const payment = { id, ...checkedLevy(merged) } as LevyPayment;
      payments[index] = payment;
      saveState(state);
      return payment as unknown as T;
    }
    if (id && method === 'DELETE') {
      const existing = payments.find(payment => payment.id === id);
      if (!existing || existing.expenseRunId) throw new Error('Abgabenzahlung nicht gefunden oder aus einem Fixkostenlauf erstellt.');
      state.levyPayments = payments.filter(payment => payment.id !== id);
      saveState(state);
      return undefined as T;
    }
  }

  if (resource === 'forecast' && id && method === 'GET') {
    assertTaxesActive();
    const year = /^\d{4}$/.test(id) ? Number(id) : NaN;
    if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Ungültiges Steuerjahr.');
    const profile = (state.taxProfiles || []).find(item => item.year === year) || demoDefaultTaxProfile(year);
    const extensionAcceptedAt = state.extensions?.find(extension => extension.id === 'taxes')?.acceptedAt;
    if (!profile.disclaimerAcceptedAt && !extensionAcceptedAt) throw new Error('Bitte bestätigen Sie zuerst den Hinweis zur Steuerschätzung.');
    const entries = state.euerEntries.map(entry => ({ id: String(entry.id || ''), entryType: entry.entryType === 'expense' ? 'expense' as const : 'income' as const,
      entryDate: String(entry.entryDate || ''), amount: Number(entry.amount || 0), taxRate: Number(entry.taxRate || 0),
      vatTreatment: (entry.vatTreatment ?? null) as string | null, netAmount: entry.netAmount == null ? null : Number(entry.netAmount),
      vatAmount: entry.vatAmount == null ? null : Number(entry.vatAmount),
      inputTaxDeductible: typeof entry.inputTaxDeductible === 'boolean' ? entry.inputTaxDeductible : null,
      euerYear: entry.euerYear == null ? null : Number(entry.euerYear),
      sourceType: typeof entry.sourceType === 'string' ? entry.sourceType : undefined,
      status: typeof entry.status === 'string' ? entry.status : undefined,
      description: typeof entry.description === 'string' ? entry.description : undefined,
      category: typeof entry.category === 'string' ? entry.category : undefined }));
    const vatEntries = state.euerEntries.map(entry => ({ id: entry.id, entryType: entry.entryType === 'expense' ? 'expense' as const : 'income' as const,
      entryDate: String(entry.entryDate || ''), documentDate: entry.documentDate ? String(entry.documentDate) : null,
      description: String(entry.description || ''), category: String(entry.category || ''), amount: Number(entry.amount || 0),
      taxRate: entry.taxRate == null ? null : Number(entry.taxRate), vatTreatment: (entry.vatTreatment ?? null) as null | 'taxable' | 'exempt' | 'no_vat' | 'reverse_charge_eu' | 'reverse_charge_domestic',
      netAmount: entry.netAmount == null ? null : Number(entry.netAmount), vatAmount: entry.vatAmount == null ? null : Number(entry.vatAmount),
      inputTaxDeductible: typeof entry.inputTaxDeductible === 'boolean' ? entry.inputTaxDeductible : null,
      sourceType: typeof entry.sourceType === 'string' ? entry.sourceType : undefined,
      sourceId: typeof entry.sourceId === 'string' ? entry.sourceId : null, status: entry.status === 'voided' ? 'voided' as const : 'active' as const,
      euerYear: entry.euerYear == null ? null : Number(entry.euerYear) }));
    const vat = computeVat({ year, profile: profile as TaxProfile, entries: vatEntries,
      invoices: state.invoices.filter(invoice => ['invoice', 'credit_note'].includes(String(invoice.documentType || 'invoice')))
        .map(invoice => ({ ...invoice, items: (Array.isArray(invoice.items) ? invoice.items : []) as unknown as MoneyItem[] })) as never,
      payments: (state.vatPayments || []).filter(payment => Number(payment.taxYear) >= year - 1 && Number(payment.taxYear) <= year + 1) as never,
      now: todayLocal() });
    const forecast = buildForecast({ year, profile: { ...profile, legalForm: state.company.legalForm ?? null, businessType: state.company.taxBusinessType ?? null, partners: state.company.partners ?? [] } as Partial<TaxProfile> & Record<string, unknown>, entries, expenses: state.recurringExpenses || [],
      runs: state.recurringExpenseRuns || [], levyPayments: state.levyPayments || [],
      previousEntries: entries.filter(entry => (entry.euerYear ?? Number(entry.entryDate.slice(0, 4))) === year - 1),
      fixedAssets: (state.fixedAssets || []) as never,
      vat: { ...vat, payments: (state.vatPayments || []) as never }, now: new Date() }) as ForecastResult as unknown as T;
    const companyBusiness = state.company.taxBusinessType;
    const profileKind = profile.businessKind as string | null | undefined;
    if (companyBusiness && businessKindToTaxBusinessType[profileKind ?? ''] !== companyBusiness && forecast && typeof forecast === 'object'
      && 'warnings' in forecast && Array.isArray(forecast.warnings)) {
      forecast.warnings.push('Das Demo-Unternehmensprofil und das gewählte Tätigkeitsprofil stimmen nicht überein. Die Prognose ist ein Beispiel.');
    }
    const paidLegacyInvoiceIds = new Set(state.euerEntries.filter(entry => entry.sourceType === 'invoice_payment' && entry.status !== 'voided')
      .map(entry => String(entry.sourceId)));
    const hasUnbookedPaidInvoice = state.invoices.some(invoice => invoice.status === 'paid'
      && ['invoice', 'credit_note'].includes(String(invoice.documentType || 'invoice')) && !paidLegacyInvoiceIds.has(invoice.id));
    if (hasUnbookedPaidInvoice && forecast && typeof forecast === 'object' && 'warnings' in forecast && Array.isArray(forecast.warnings)) {
      forecast.warnings.push('Bezahlte ältere Rechnungen ohne zugehörigen EÜR-Zahlungseingang wurden nicht als Ist-Umsatz angesetzt; die Datenbasis kann unvollständig sein.');
    }
    return forecast;
  }

  function confirmExpenseRun(run: RecurringExpenseRun & { snapshot?: Record<string, unknown> }, paidOn: string): void {
    const today = todayLocal();
    const paidDate = assertDemoDate(paidOn, 'Das Zahlungsdatum');
    if (paidDate > today) throw new Error('Ein zukünftiges Zahlungsdatum kann nicht als erfolgte Zahlung bestätigt werden.');
    const expense = state.recurringExpenses?.find(item => item.id === run.expenseId);
    if (!expense || !isRecurringExpenseDue(expense, run.dueDate)) throw new Error('Diese Fälligkeit ist nach der aktuellen Fixkostenregel nicht mehr zulässig.');
    if (run.scope === 'private_levy') {
      const legacyTemplate = state.recurringExpenses?.find(item => item.id === run.expenseId);
      if (legacyTemplate?.category === 'ust' || legacyTemplate?.levyKind === 'ust') {
        const payment: DemoRecord = { id: generateUUID(), kind: 'advance', taxYear: Number(run.dueDate.slice(0, 4)), periodKey: null,
          dueDate: run.dueDate, paidOn: paidDate, amount: Number(run.snapshot?.amount || run.amountGross), euerEntryId: null,
          source: 'legacy_levy', notes: 'Übernommener früherer USt-Fixkostenlauf; Zeitraum bitte zuordnen.' };
        state.vatPayments ||= [];
        state.vatPayments.push(payment);
        syncDemoVatPaymentEntry(state, payment);
        run.levyPaymentId = null;
        run.status = 'confirmed';
        run.paidOn = paidDate;
        return;
      }
      const levy = demoLevyFromRun(run as RecurringExpenseRun & { snapshot: Record<string, unknown> }, paidDate, generateUUID());
      state.levyPayments!.push(levy);
      run.levyPaymentId = levy.id;
    } else {
      const snapshot = run.snapshot || {};
      let receiptToLink = snapshot.linkedReceiptId ? state.receipts.find(item => item.id === snapshot.linkedReceiptId) : null;
      if (snapshot.linkedReceiptId && !receiptToLink) throw new Error('Der verknüpfte Beleg ist nicht mehr verfügbar.');
      if (receiptToLink?.linkedEuerEntryId) {
        const linked = state.euerEntries.find(item => item.id === receiptToLink?.linkedEuerEntryId);
        if (linked?.status !== 'voided') {
          const previousRun = state.recurringExpenseRuns?.find(item => item.euerEntryId === linked?.id);
          if (previousRun?.expenseId !== expense.id) throw new Error('Der verknüpfte Beleg ist bereits mit einer aktiven EÜR-Buchung verknüpft.');
          receiptToLink = null;
        }
      }
      const rate = Number(snapshot.taxRate || 0);
      const treatment = String(snapshot.vatTreatment || (snapshot.category === 'insurance' || rate <= 0 ? 'no_vat'
        : snapshot.category === 'software' ? 'reverse_charge_eu' : 'taxable'));
      const gross = Number(snapshot.amount || run.amountGross);
      const netAmount = treatment === 'reverse_charge_eu' || treatment === 'reverse_charge_domestic' || treatment === 'no_vat' || treatment === 'exempt'
        ? gross : Math.round((gross / (1 + rate / 100) + Number.EPSILON) * 100) / 100;
      const vatAmount = treatment === 'reverse_charge_eu' || treatment === 'reverse_charge_domestic'
        ? Math.round((netAmount * rate / 100 + Number.EPSILON) * 100) / 100
        : treatment === 'no_vat' || treatment === 'exempt' ? 0 : Math.round((gross - netAmount + Number.EPSILON) * 100) / 100;
      const entry = {
        id: generateUUID(), entryType: 'expense', entryDate: paidDate, description: String(snapshot.name || run.name || 'Fixkosten'),
        documentDate: paidDate, category: String(snapshot.category || 'other_expense'), amount: gross,
        taxRate: rate, vatTreatment: treatment, netAmount, vatAmount, inputTaxDeductible: treatment === 'no_vat' || treatment === 'exempt' ? false : true,
        sourceType: 'recurring_expense', sourceId: run.id, status: 'active',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      state.euerEntries.push(entry);
      if (receiptToLink) { receiptToLink.linkedEuerEntryId = entry.id; expense.linkedReceiptId = null; }
      state.euerEntryHistory!.push({ id: generateUUID(), euerEntryId: entry.id, action: 'created', reason: 'Fixkostenlauf bestätigt', oldData: null, newData: { ...entry }, changedAt: new Date().toISOString() });
      run.euerEntryId = entry.id;
    }
    run.status = 'confirmed';
    run.paidOn = paidDate;
  }

  if (resource === 'user-preferences' && parts[1] === 'dashboard') {
    const key = `${DASHBOARD_PREFERENCES_STORAGE_KEY}:${getDemoActiveWorkspaceId()}:demo-user`;
    if (method === 'GET') {
      let stored: unknown = null;
      try { stored = JSON.parse(localStorage.getItem(key) || 'null'); } catch { localStorage.removeItem(key); }
      return { preferences: normalizeDashboardPreferences(stored) } as T;
    }
    if (method === 'PUT') {
      const preferences = normalizeDashboardPreferences(data.preferences);
      localStorage.setItem(key, JSON.stringify(preferences));
      return { preferences } as T;
    }
  }

  if (resource === 'takeover') {
    let session = readDemoTakeover(state);
    if (parts[1] === 'scan' && method === 'POST') {
      const headers = data.headers;
      const rows = data.rows;
      const sheets = data.sheets;
      if (!['csv', 'tsv', 'json', 'xlsx'].includes(String(data.format))) throw new Error('Dateiname oder Dateiformat ist ungültig.');
      if (!Number.isInteger(data.fileSize) || Number(data.fileSize) < 1 || Number(data.fileSize) > 10 * 1024 * 1024) throw new Error('Die Importdatei darf höchstens 10 MB groß sein.');
      if (!Array.isArray(headers) || headers.length < 1 || headers.length > 100 || new Set(headers).size !== headers.length || headers.some(header => typeof header !== 'string' || !header.trim() || header.length > 500)
        || !Array.isArray(rows) || rows.length < 1 || rows.length > 5000
        || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== headers.length || headers.some(header => !Object.hasOwn(row, header) || (typeof row[header] !== 'string' && typeof row[header] !== 'number') || String(row[header]).length > 100000))) {
        throw new Error('Die normalisierte Datei hat eine ungültige Tabellenstruktur.');
      }
      if (data.format === 'xlsx' && (!Array.isArray(sheets) || !sheets.includes(data.sheet))) throw new Error('Das ausgewählte Tabellenblatt ist unbekannt oder ungültig.');
      if (data.format !== 'xlsx' && (data.sheet != null || (sheets != null && (!Array.isArray(sheets) || sheets.length)))) throw new Error('Für dieses Dateiformat ist keine Tabellenblattauswahl zulässig.');
      if (!/^[a-f0-9]{64}$/i.test(String(data.hash || ''))) throw new Error('Der Datei-Hash ist ungültig.');
      // Nur eine flüchtige Bestätigung zurückgeben: weder Inhalt noch Hash/Dateiname werden gespeichert.
      return { accepted: true, fileName: String(data.fileName || ''), format: data.format, fileSize: data.fileSize, hash: String(data.hash).toLowerCase(), sheet: data.sheet || null, headerCount: headers.length, rowCount: rows.length, warnings: Array.isArray(data.warnings) ? data.warnings : [], demoMode: true } as unknown as T;
    }
    if (parts[1] === 'status' && method === 'GET') {
      return { takeoverUsed: Boolean(session), session, demoMode: true } as unknown as T;
    }
    if (parts[1] === 'start' && method === 'POST') {
      if (session) throw new Error('Der einmalige Umzug-Start wurde in dieser Demo-Sitzung bereits verwendet.');
      session = {
        id: `demo-migration-${generateUUID()}`, status: 'open', startedBy: 'demo-user', startedAt: new Date().toISOString(),
        completedBy: null, completedAt: null, progressRevision: 1, legacyBackfill: false,
      };
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(demoTakeoverStorageKey(), JSON.stringify(session));
      return { takeoverUsed: true, session, demoMode: true } as unknown as T;
    }
    if (parts.length === 3 && parts[2] === 'complete' && method === 'POST') {
      if (!session || session.id !== parts[1] || session.status !== 'open') throw new Error('Die Demo-Sitzung ist nicht offen oder wurde bereits abgeschlossen.');
      const sessionId = session.id;
      if (!session.legacyBackfill) {
        (state.importRuns || []).forEach(run => {
          if (run.migrationSessionId === sessionId && run.status === 'pending') {
            run.status = 'confirmed';
            run.confirmedAt = new Date().toISOString();
          }
        });
      }
      session = { ...session, status: 'completed', completedBy: 'demo-user', completedAt: new Date().toISOString(), progressRevision: Number(session.progressRevision) + 1 };
      state.invoices.forEach(invoice => { if (invoice.origin === 'imported') invoice.canReplaceOriginal = false; });
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(demoTakeoverStorageKey(), JSON.stringify(session));
      saveState(state);
      return { takeoverUsed: true, session, demoMode: true } as unknown as T;
    }
  }

  if (resource === 'workspace-setup') {
    state.workspaceSetup ||= {
      id: 'workspace-setup',
      currentStep: 1, completedAt: null, migrationChoice: 'undecided', setupRequired: true,
      createdAt: isoDate(), updatedAt: isoDate(),
    };
    let workspaceSetup: DemoRecord = state.workspaceSetup!;
    if (method === 'PATCH') {
      const currentStep = data.currentStep;
      if (currentStep !== undefined && (typeof currentStep !== 'number' || !Number.isInteger(currentStep) || currentStep < 1 || currentStep > 5)) {
        throw new Error('Der Einrichtungsschritt muss zwischen 1 und 5 liegen.');
      }
      if (data.migrationChoice !== undefined && !['undecided', 'takeover', 'no_legacy_data'].includes(String(data.migrationChoice))) {
        throw new Error('Die Auswahl zur Datenübernahme ist ungültig.');
      }
      if (data.complete === true && !['takeover', 'no_legacy_data'].includes(String(data.migrationChoice))) {
        throw new Error('Bitte Datenübernahme starten oder „Keine Altdaten“ auswählen.');
      }
      workspaceSetup = {
        ...workspaceSetup,
        id: workspaceSetup.id || 'workspace-setup',
        ...(currentStep !== undefined ? { currentStep } : {}),
        ...(data.migrationChoice !== undefined ? { migrationChoice: data.migrationChoice } : {}),
        ...(data.complete === true ? { currentStep: 5, completedAt: workspaceSetup.completedAt || isoDate(), setupRequired: false } : {}),
        updatedAt: isoDate(),
      };
      state.workspaceSetup = workspaceSetup;
    }
    saveState(state);
    return workspaceSetup as unknown as T;
  }

  if (resource === 'invoices' && parts[2] === 'payments' && id && method === 'POST') {
    const invoice = state.invoices.find(item => item.id === id && item.documentType !== 'credit_note');
    if (!invoice) throw new Error('Rechnung nicht gefunden.');
    if (invoice.status === 'draft') throw new Error('Für einen Entwurf kann noch kein Zahlungseingang erfasst werden.');

    const amount = Number(data.amount);
    const amountCents = Math.round(amount * 100);
    const entryDate = assertDemoDate(data.entryDate, 'Das Zahlungsdatum');
    const notes = String(data.notes || '').trim();
    const paidAmount = demoPaidAmount(state, { ...invoice, status: invoice.status === 'paid' ? 'sent' : invoice.status });
    const remainingCents = Math.max(Math.round(Number(invoice.total || 0) * 100) - Math.round(paidAmount * 100), 0);
    const remaining = remainingCents / 100;
    if (invoice.status === 'paid' || remainingCents === 0) throw new Error('Die Rechnung ist bereits vollständig bezahlt.');
    if (!['number', 'string'].includes(typeof data.amount) || !Number.isFinite(amount) || amount <= 0
        || !Number.isSafeInteger(amountCents) || Math.abs(amount * 100 - amountCents) > 0.00001) {
      throw new Error('Der Zahlungsbetrag muss größer als 0 sein und darf höchstens zwei Nachkommastellen haben.');
    }
    if (amountCents > remainingCents) throw new Error(`Der Zahlungsbetrag überschreitet den offenen Betrag von ${remaining.toFixed(2)} €.`);
    if (notes.length > 500) throw new Error('Die Notiz darf höchstens 500 Zeichen enthalten.');

    const taxableNet = Number(invoice.total) - Number(invoice.taxAmount || 0);
    const payment: DemoRecord = {
      id: generateUUID(),
      entryType: 'income',
      entryDate,
      description: `Zahlung Rechnung ${invoice.invoiceNumber}`,
      category: 'operating_income',
      amount: amountCents / 100,
      taxRate: taxableNet > 0 ? Number(invoice.taxAmount || 0) / taxableNet * 100 : 0,
      notes: notes || undefined,
      sourceType: 'invoice_payment',
      sourceId: invoice.id,
      status: 'active',
      createdAt: isoDate(),
      updatedAt: isoDate(),
    };
    state.euerEntries.push(payment);
    state.euerEntryHistory.push({
      id: generateUUID(), euerEntryId: payment.id, action: 'created', reason: '',
      oldData: null, newData: { ...payment }, changedAt: isoDate(),
    });

    if (remainingCents === amountCents) {
      const previous = { ...invoice };
      invoice.status = 'paid';
      invoice.updatedAt = isoDate();
      recordInvoiceHistory(state, invoice, 'updated', previous, invoice);
    }
    saveState(state);
    return { payment, invoice: withDemoPaymentState(state, invoice) } as unknown as T;
  }

  // Änderungsverlauf einer Rechnung. Im Demo-Modus übernimmt diese Funktion,
  // was im produktiven Betrieb ein Datenbank-Trigger erledigt.
  if (resource === 'invoices' && parts[2] === 'history') {
    return state.invoiceHistory
      .filter(entry => entry.invoiceId === parts[1])
      .sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt))) as unknown as T;
  }

  if (resource === 'reminders' && parts[1] === 'eligible' && method === 'GET') {
    if (state.company.remindersEnabled === false) return [] as unknown as T;
    const daysAfterDue = Number(state.company.reminderDaysAfterDue ?? 7);
    const daysBetween = Number(state.company.reminderDaysBetween ?? 7);
    const todayDate = new Date(`${dateOnly(isoDate())}T00:00:00Z`);
    return state.invoices
      .filter(invoice => invoice.documentType !== 'credit_note' && ['sent', 'overdue', 'reminded_1x', 'reminded_2x'].includes(String(invoice.status)))
      .map(invoice => withDemoPaymentState(state, invoice))
      .filter(invoice => Number(invoice.outstandingAmount || 0) >= 0.005)
      .map(invoice => {
        const dueDate = new Date(`${dateOnly(invoice.dueDate)}T00:00:00Z`);
        const daysSinceDue = Math.floor((todayDate.getTime() - dueDate.getTime()) / 86400000);
        const lastDate = invoice.lastReminderDate ? new Date(`${dateOnly(invoice.lastReminderDate)}T00:00:00Z`) : null;
        const daysSinceLastReminder = lastDate ? Math.floor((todayDate.getTime() - lastDate.getTime()) / 86400000) : undefined;
        const nextStage = invoice.status === 'reminded_1x' ? 2 : invoice.status === 'reminded_2x' ? 3 : 1;
        const waitDays = nextStage === 1 ? daysAfterDue : daysBetween;
        const elapsed = nextStage === 1 ? daysSinceDue : (daysSinceLastReminder ?? -1);
        const isEligible = elapsed >= waitDays;
        const baseDate = nextStage === 1 ? dueDate : lastDate;
        const nextEligibleDate = !isEligible && baseDate
          ? new Date(baseDate.getTime() + waitDays * 86400000).toISOString()
          : undefined;
        return {
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          customerId: invoice.customerId,
          customerName: invoice.customerName,
          dueDate: invoice.dueDate,
          total: Number(invoice.total || 0),
          paidAmount: Number(invoice.paidAmount || 0),
          outstandingAmount: Number(invoice.outstandingAmount || 0),
          currentStatus: invoice.status,
          nextStage,
          daysSinceDue,
          daysSinceLastReminder,
          isEligible,
          nextEligibleDate,
        };
      }) as unknown as T;
  }

  if (resource === 'reminders' && parts[1] === 'history' && method === 'GET') {
    return state.invoices
      .filter(invoice => invoice.documentType !== 'credit_note' && invoice.lastReminderDate)
      .map(invoice => withDemoPaymentState(state, invoice))
      .sort((a, b) => String(b.lastReminderSentAt || '').localeCompare(String(a.lastReminderSentAt || ''))) as unknown as T;
  }

  if (resource === 'reminders' && parts[1] === 'send' && parts[2] && method === 'POST') {
    const invoice = state.invoices.find(item => item.id === parts[2] && item.documentType !== 'credit_note');
    if (!invoice) throw new Error('Rechnung nicht gefunden.');
    if (Number(withDemoPaymentState(state, invoice).outstandingAmount || 0) < 0.005) throw new Error('Die Rechnung ist bereits vollständig bezahlt.');
    const stage = Number(data.stage);
    if (![1, 2, 3].includes(stage)) throw new Error('Ungültige Mahnstufe.');
    const previous = { ...invoice };
    if (data.updateStatus) invoice.status = `reminded_${stage}x`;
    invoice.lastReminderDate = dateOnly(isoDate());
    invoice.lastReminderSentAt = isoDate();
    invoice.maxReminderStage = Math.max(Number(invoice.maxReminderStage || 0), stage);
    invoice.updatedAt = isoDate();
    recordInvoiceHistory(state, invoice, 'updated', previous, invoice);
    saveState(state);
    return { success: true, invoiceId: invoice.id } as unknown as T;
  }

  if (resource === 'receipts' && parts[2] === 'create-invoice' && id && method === 'POST') {
    const receipt = state.receipts.find(item => item.id === id);
    if (!receipt) throw new Error('Beleg nicht gefunden.');
    if (receipt.billedInvoiceId) throw new Error('Der Beleg wurde bereits weiterberechnet.');
    const customer = state.customers.find(item => item.id === String(data.customerId));
    if (!customer) throw new Error('Bitte einen gültigen Kunden auswählen.');
    const description = String(data.description || '').trim();
    const quantity = Number(data.quantity ?? 1);
    const unitPrice = Number(data.unitPrice);
    const taxRate = Number(data.taxRate ?? 0);
    if (!description || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      throw new Error('Bitte Beschreibung, Menge, Nettopreis und MwSt.-Satz prüfen.');
    }
    const items = [{ id: generateUUID(), description, quantity, unitPrice, taxRate, total: quantity * unitPrice, order: 1 }];
    const totals = calculateItems(items);
    const dates = demoInvoiceDates(state);
    const invoice: DemoRecord = {
      id: generateUUID(),
      invoiceNumber: nextDemoInvoiceNumber(state, dates.issueDate),
      customerId: customer.id,
      customerName: customer.name,
      ...dates,
      attachments: receipt.content ? [{ id: generateUUID(), name: receipt.name, content: receipt.content, contentType: receipt.contentType, size: receipt.size, uploadedAt: isoDate() }] : [],
      ...totals,
      status: 'draft',
      notes: String(data.notes || ''),
      documentType: 'invoice',
      createdAt: isoDate(),
      updatedAt: isoDate(),
    };
    captureDemoInvoice(state, invoice);
    state.invoices.push(invoice);
    receipt.billedInvoiceId = invoice.id;
    receipt.updatedAt = isoDate();
    recordInvoiceHistory(state, invoice, 'created', null, invoice);
    saveState(state);
    return { invoice: withDemoPaymentState(state, invoice), receipt } as unknown as T;
  }

  // Unterschrift eines Auftrags: eigener Endpunkt, deshalb vor der generischen
  // Ressourcenbehandlung.
  if (resource === 'jobs' && parts[2] === 'signature') {
    const index = state.jobs.findIndex(item => item.id === parts[1]);
    if (index < 0) throw new Error('Auftrag nicht gefunden');

    if (method === 'DELETE') {
      state.jobs[index] = { ...state.jobs[index], signature: null, updatedAt: isoDate() };
      saveState(state);
      return { message: 'Unterschrift entfernt', job: state.jobs[index] } as unknown as T;
    }

    const signatureData = String(data.signatureData || '');
    const customerName = String(data.customerName || '').trim();
    if (!signatureData) throw new Error('Unterschrift fehlt');
    if (!customerName) throw new Error('Name fehlt');
    if (customerName.length > 200) throw new Error('Der Name ist zu lang');
    if (!signatureData.startsWith('data:image/png;base64,')) throw new Error('Ungültiges Unterschriftsformat');
    if (signatureData.length > 1_800_022) throw new Error('Die Unterschrift ist zu groß');
    if (state.jobs[index].status === 'invoiced') throw new Error('Abgerechnete Einheiten können nicht mehr unterschrieben werden');

    state.jobs[index] = {
      ...state.jobs[index],
      status: 'completed',
      signature: {
        id: generateUUID(),
        customerName,
        signatureData,
        signedAt: isoDate(),
      },
      updatedAt: isoDate(),
    };
    saveState(state);
    return { message: 'Unterschrift gespeichert', job: state.jobs[index] } as unknown as T;
  }

  if (resource === 'imports') {
    return demoImportRequest<T>(state, parts, method, data);
  }

  if (resource === 'reporting') {
    const inDateRange = (invoice: DemoRecord, start?: string, end?: string) => {
      const date = dateOnly(invoice.issueDate);
      return (!start || date >= start) && (!end || date <= end);
    };
    // Entwürfe wurden nicht fakturiert und gehören weder ins Journal noch in
    // Kennzahlen zum Rechnungsvolumen.
    const reportableInvoices = state.invoices.filter(invoice => invoice.documentType !== 'credit_note' && invoice.status !== 'draft');
    const activeInvoicePayments = state.euerEntries.filter(entry => entry.entryType === 'income'
      && entry.sourceType === 'invoice_payment' && entry.status !== 'voided'
      && Number(entry.amount) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(entry.entryDate).slice(0, 10)));
    const paidAmountOf = (invoice: DemoRecord) => Math.min(Number(invoice.total || 0), Math.max(0,
      activeInvoicePayments.filter(entry => String(entry.sourceId) === String(invoice.id))
        .reduce((sum, entry) => sum + Number(entry.amount || 0), 0)));
    // Wie auf dem Server: Gemahnte Rechnungen bleiben überfällig.
    const isOverdueStatus = (status: unknown) => ['overdue', 'reminded_1x', 'reminded_2x', 'reminded_3x'].includes(String(status));
    const outstandingAmountOf = (invoice: DemoRecord) =>
      invoice.status === 'paid' ? 0 : Math.max(Number(invoice.total || 0) - paidAmountOf(invoice), 0);
    const paymentReceipts = activeInvoicePayments.map(entry => ({ date: String(entry.entryDate || ''),
      year: Number(String(entry.entryDate).slice(0, 4)), amount: Number(entry.amount || 0) }));
    if (path.includes('invoice-journal')) {
      const startDate = queryParams.get('startDate') || undefined;
      const endDate = queryParams.get('endDate') || undefined;
      const customerId = queryParams.get('customerId') || undefined;
      const filteredInvoices = reportableInvoices.filter(invoice => inDateRange(invoice, startDate, endDate) && (!customerId || invoice.customerId === customerId));
      const invoices = filteredInvoices.map((invoice) => ({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        customerNumber: state.customers.find((customer) => customer.id === invoice.customerId)?.customerNumber,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        subtotal: Number(invoice.subtotal || 0),
        taxAmount: Number(invoice.taxAmount || 0),
        total: Number(invoice.total || 0),
        status: invoice.status,
        paidAmount: paidAmountOf(invoice),
        overdueAmount: isOverdueStatus(invoice.status) ? outstandingAmountOf(invoice) : 0,
        outstandingAmount: outstandingAmountOf(invoice),
        createdAt: invoice.createdAt,
      }));

      return {
        invoices,
        summary: {
          totalInvoices: invoices.length,
          totalAmount: invoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0),
          paidAmount: invoices.reduce((sum, invoice) => sum + Number(invoice.paidAmount || 0), 0),
          overdueAmount: invoices.reduce((sum, invoice) => sum + Number(invoice.overdueAmount || 0), 0),
          outstandingAmount: invoices.reduce((sum, invoice) => sum + Number(invoice.outstandingAmount || 0), 0),
          subtotalSum: invoices.reduce((sum, invoice) => sum + Number(invoice.subtotal || 0), 0),
          taxSum: invoices.reduce((sum, invoice) => sum + Number(invoice.taxAmount || 0), 0),
        },
        dateRange: { startDate: startDate || null, endDate: endDate || null },
      } as T;
    }
    const selectedYear = Number(queryParams.get('year') || new Date().getFullYear());
    const yearInvoices = reportableInvoices.filter(invoice => new Date(String(invoice.issueDate)).getFullYear() === selectedYear);
    const paymentReceiptsByMonth = new Map<number, number>();
    paymentReceipts.filter(receipt => receipt.year === selectedYear).forEach(receipt => {
      const month = Number(receipt.date.slice(5, 7));
      paymentReceiptsByMonth.set(month, (paymentReceiptsByMonth.get(month) || 0) + receipt.amount);
    });
    const monthlyRevenue = Array.from({ length: 12 }, (_, index) => {
      const monthInvoices = yearInvoices.filter(invoice => new Date(String(invoice.issueDate)).getMonth() === index);
      return {
        month: index + 1,
        invoiceCount: monthInvoices.length,
        subtotalSum: monthInvoices.reduce((sum, invoice) => sum + Number(invoice.subtotal || 0), 0),
        taxSum: monthInvoices.reduce((sum, invoice) => sum + Number(invoice.taxAmount || 0), 0),
        totalSum: monthInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0),
        paidSum: paymentReceiptsByMonth.get(index + 1) || 0,
        overdueSum: monthInvoices.filter(invoice => isOverdueStatus(invoice.status)).reduce((sum, invoice) => sum + outstandingAmountOf(invoice), 0),
      };
    });
    const customerTotals = new Map<string, DemoRecord[]>();
    yearInvoices.forEach(invoice => {
      const customerInvoices = customerTotals.get(String(invoice.customerId)) || [];
      customerInvoices.push(invoice);
      customerTotals.set(String(invoice.customerId), customerInvoices);
    });
    const otherIncome = state.euerEntries.filter(entry => entry.entryType === 'income'
      && (entry.sourceType || 'manual') === 'manual'
      && entry.status !== 'voided'
      && Number(String(entry.entryDate).slice(0, 4)) === selectedYear);
    const otherByCustomer = new Map<string, number>();
    otherIncome.filter(entry => entry.customerId).forEach(entry => {
      otherByCustomer.set(String(entry.customerId), (otherByCustomer.get(String(entry.customerId)) || 0) + Number(entry.amount || 0));
    });
    const topCustomers = Array.from(customerTotals.entries()).map(([customerId, customerInvoices]) => ({
      customerId,
      customerName: customerInvoices[0].customerName,
      invoiceCount: customerInvoices.length,
      totalRevenue: customerInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0),
      avgInvoiceAmount: customerInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0) / customerInvoices.length,
      otherIncome: otherByCustomer.get(customerId) || 0,
    })).sort((a, b) => b.totalRevenue - a.totalRevenue);
    const statuses = ['draft', 'sent', 'paid', 'overdue'] as const;
    const statusDistribution = statuses.map(status => {
      const statusInvoices = yearInvoices.filter(invoice => invoice.status === status);
      return { status, count: statusInvoices.length, totalAmount: statusInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0) };
    });
    // EÜR-Jahr wie auf dem Server; der Monatsbucket bleibt der Zahlungsmonat.
    monthlyRevenue.forEach(month => {
      const monthEntries = otherIncome.filter(entry => Number(String(entry.entryDate).slice(5, 7)) === month.month);
      Object.assign(month, { otherIncomeSum: monthEntries.reduce((sum, entry) => sum + Number(entry.amount || 0), 0), otherIncomeCount: monthEntries.length });
    });
    topCustomers.sort((a, b) => b.totalRevenue - a.totalRevenue);
    const totalSubtotal = yearInvoices.reduce((sum, invoice) => sum + Number(invoice.subtotal || 0), 0);
    const totalTax = yearInvoices.reduce((sum, invoice) => sum + Number(invoice.taxAmount || 0), 0);
    const totalAmount = yearInvoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0);
    // Wie in der EÜR unabhängig vom Rechnungsjahr: Der Zufluss fehlt, bis die
    // Zahlung mit ihrem tatsächlichen Datum erfasst ist.
    const incompletePaidInvoiceCount = reportableInvoices.filter(invoice => invoice.status === 'paid'
      && Number(invoice.total || 0) - paidAmountOf(invoice) > 0.005).length;
    return {
      year: selectedYear,
      monthlyRevenue,
      topCustomers,
      statusDistribution,
      yearOverview: {
        totalInvoices: yearInvoices.length,
        totalSubtotal,
        totalTax,
        totalAmount,
        paidAmount: [...paymentReceiptsByMonth.values()].reduce((sum, amount) => sum + amount, 0),
        overdueAmount: yearInvoices.filter(invoice => isOverdueStatus(invoice.status)).reduce((sum, invoice) => sum + outstandingAmountOf(invoice), 0),
        avgInvoiceAmount: yearInvoices.length ? totalAmount / yearInvoices.length : 0,
        otherIncome: otherIncome.reduce((sum, entry) => sum + Number(entry.amount || 0), 0),
        otherIncomeCount: otherIncome.length,
        incompletePaidInvoiceCount,
      },
    } as T;
  }

  if (resource === 'support') return demoSupportRequest<T>(parts, method, data);
  // Tarif und Abrechnung gibt es nur mit Control Plane, nie in der Demo.
  if (resource === 'account') {
    if (parts[1] === 'status') return { available: false, canManage: false, reason: 'demo' } as unknown as T;
    throw new Error('Tarif und Abrechnung sind in der Demo nicht verfügbar.');
  }
  if (resource === 'notification-settings') return demoNotificationRequest<T>(state, parts, method, data);

  // Versand in der Demo bleibt vollständig lokal: keine SMTP-/Provider-Anfrage,
  // aber derselbe Erfolgsvertrag wie im Backend für Einzel- und Sammelversand.
  const simulatedEmailDelivery = (message: string) => ({
    success: true,
    message,
    messageId: `<demo-${generateUUID()}@solooffice.local>`,
    simulated: true,
    ...(state.company.email ? { copyRecipient: String(state.company.email), copyAccepted: true } : {}),
  });

  if (resource === 'email' && method === 'POST' && parts.length === 2) {
    if (id === 'send-invoice') {
      if (!data.customerEmail || !data.invoicePDF || !data.invoiceData) {
        throw new DemoApiError('Fehlende Parameter: customerEmail, invoicePDF und invoiceData sind erforderlich', 400, 'VALIDATION_ERROR');
      }
      return simulatedEmailDelivery('Demo: Rechnungsversand simuliert. Es wurde keine E-Mail verschickt.') as unknown as T;
    }
    if (id === 'send-invoice-multi') {
      if (!Array.isArray(data.customerEmails) || data.customerEmails.length === 0 || !Array.isArray(data.invoiceFormats) || !data.invoiceData) {
        throw new DemoApiError('Fehlende Parameter: customerEmails (Array), invoiceFormats und invoiceData sind erforderlich', 400, 'VALIDATION_ERROR');
      }
      const results = data.customerEmails.map(email => ({
        email,
        ...simulatedEmailDelivery('Demo: Rechnungsversand simuliert. Es wurde keine E-Mail verschickt.'),
      }));
      return {
        success: true,
        message: `Demo: Rechnungsversand für ${results.length} Empfänger simuliert. Es wurde keine E-Mail verschickt.`,
        simulated: true,
        results,
        successCount: results.length,
        failureCount: 0,
      } as unknown as T;
    }
    if (id === 'send-reminder') {
      const validRecipients = Array.isArray(data.customerEmails)
        && data.customerEmails.length > 0
        && data.customerEmails.every(email => typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
      if (!data.invoiceId || !validRecipients || !data.reminderPDF || !data.invoiceData || ![1, 2, 3].includes(Number(data.stage))) {
        throw new DemoApiError('Fehlende oder ungültige Parameter für den Mahnungsversand', 400, 'VALIDATION_ERROR');
      }
      const invoice = state.invoices.find(item => item.id === String(data.invoiceId) && item.documentType !== 'credit_note');
      if (!invoice) throw new DemoApiError('Rechnung nicht gefunden', 404, 'NOT_FOUND');
      if (Number(withDemoPaymentState(state, invoice).outstandingAmount || 0) < 0.005) {
        throw new DemoApiError('Die Rechnung ist bereits vollständig bezahlt.', 409, 'INVOICE_PAID');
      }
      return simulatedEmailDelivery('Demo: Mahnungsversand simuliert. Es wurde keine E-Mail verschickt.') as unknown as T;
    }
  }

  if (resource === 'quotes' && parts[2] === 'send-email' && parts.length === 3 && id && method === 'POST') {
    const quote = state.quotes.find(item => item.id === id);
    if (!quote) throw new DemoApiError('Angebot nicht gefunden', 404, 'NOT_FOUND');
    if (!state.customers.some(customer => customer.id === quote.customerId)) {
      throw new DemoApiError('Kunde nicht gefunden', 404, 'NOT_FOUND');
    }
    if (!Array.isArray(data.customerEmails) || !data.customerEmails.some(email => typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw new DemoApiError('Keine gültigen E-Mail-Adressen angegeben', 400, 'VALIDATION_ERROR');
    }
    if (!data.pdfBuffer) {
      throw new DemoApiError('PDF-Daten fehlen. Das PDF muss vom Frontend generiert werden.', 400, 'VALIDATION_ERROR');
    }
    if (quote.status === 'draft') {
      quote.status = 'sent';
      quote.updatedAt = isoDate();
      saveState(state);
    }
    return simulatedEmailDelivery('Demo: Angebotsversand simuliert. Es wurde keine E-Mail verschickt.') as unknown as T;
  }

  if (resource === 'company') {
    if (method === 'PUT') {
      const requiredErrors = validateCompanyRequiredFields(data as Parameters<typeof validateCompanyRequiredFields>[0]);
      if (Object.keys(requiredErrors).length) throw new Error(Object.values(requiredErrors).join(' '));
      const formatErrors = validateCompanyFormats(
        data as Parameters<typeof validateCompanyFormats>[0],
        { country: state.company.country, postalCode: state.company.postalCode },
      );
      if (Object.keys(formatErrors).length) throw new Error(Object.values(formatErrors).join(' '));
      const invoicePatternError = data.invoiceNumberPattern === undefined ? null : validateInvoiceNumberPattern(String(data.invoiceNumberPattern));
      const creditNotePatternError = data.creditNoteNumberPattern === undefined ? null : validateInvoiceNumberPattern(String(data.creditNoteNumberPattern));
      if (invoicePatternError || creditNotePatternError) throw new Error(invoicePatternError || creditNotePatternError || 'Ungültiges Nummernmuster.');
      if (data.receiptLabel !== undefined) {
        if (typeof data.receiptLabel !== 'string' || !data.receiptLabel.trim() || data.receiptLabel.trim().length > 40) {
          throw new Error('Die Bezeichnung für Belege muss zwischen 1 und 40 Zeichen enthalten.');
        }
        data.receiptLabel = data.receiptLabel.trim();
      }
      const requestedProfile = typeof data.terminologyProfile === 'string' && data.terminologyProfile in demoProfileFixtures
        ? data.terminologyProfile as TerminologyProfile
        : String(state.company.terminologyProfile || 'customers') as TerminologyProfile;
      const currentProfile = String(state.company.terminologyProfile || 'customers');
      if (requestedProfile !== currentProfile) {
        const previousCompany = { ...state.company };
        const seeded = createInitialState(requestedProfile);
        Object.assign(state, seeded);
        state.company = { ...seeded.company, ...previousCompany, ...data, terminologyProfile: requestedProfile };
      } else {
        state.company = { ...state.company, ...data };
      }
    }
    saveState(state);
    return state.company as unknown as T;
  }

  if (resource === 'quotes' && parts[2] === 'convert-to-job' && id && method === 'POST') {
    const quote = state.quotes.find(item => item.id === id);
    if (!quote) throw new DemoApiError('Angebot nicht gefunden.', 404, 'QUOTE_NOT_FOUND');
    const existingJob = state.jobs.find(job => job.sourceQuoteId === quote.id);
    const problem = quoteToJobProblem(
      { status: String(quote.status ?? ''), convertedToInvoiceId: quote.convertedToInvoiceId as string | undefined },
      existingJob ? String(existingJob.id) : null,
    );
    if (problem) throw new DemoApiError(problem.error, problem.status, problem.code);
    const today = demoDocumentDay(state);
    const jobData = quoteToJobData({
      id: String(quote.id), quoteNumber: String(quote.quoteNumber), customerId: String(quote.customerId),
      customerName: String(state.customers.find(customer => customer.id === quote.customerId)?.name || quote.customerName || ''),
      notes: quote.notes as string | undefined,
      items: (Array.isArray(quote.items) ? quote.items : []) as Parameters<typeof quoteToJobData>[0]['items'],
    }, { today, newId: generateUUID });
    const job: DemoRecord = {
      ...jobData,
      id: generateUUID(),
      jobNumber: nextDemoDocumentNumber(state.jobs.map(item => item.jobNumber), 'AB', today),
      timeEntries: [],
      attachments: [],
      createdAt: isoDate(),
      updatedAt: isoDate(),
    };
    state.jobs.push(job);
    quote.status = quoteStatusAfterJobConversion(String(quote.status));
    quote.convertedToJobId = job.id;
    quote.convertedToJobNumber = job.jobNumber;
    quote.updatedAt = isoDate();
    saveState(state);
    return { job, quote } as unknown as T;
  }

  if (resource === 'quotes' && parts[2] === 'convert-to-invoice' && id && method === 'POST') {
    const quote = directInvoiceQuote(state, id);

    const items = (Array.isArray(quote.items) ? quote.items : []).map(item => ({
      ...item,
      id: generateUUID(),
      order: Number(item.order || 0),
    }));
    const totals = calculateItems(items, 'invoice', quote);
    const dates = demoInvoiceDates(state);
    const invoice: DemoRecord = {
      id: generateUUID(),
      invoiceNumber: nextDemoInvoiceNumber(state, dates.issueDate),
      customerId: quote.customerId,
      customerName: quote.customerName,
      ...dates,
      ...totals,
      status: 'draft',
      attachments: Array.isArray(quote.attachments)
        ? quote.attachments.map(attachment => ({ ...attachment, id: generateUUID() }))
        : [],
      notes: quote.notes ? `Erstellt aus Angebot ${quote.quoteNumber}\n\n${quote.notes}` : `Erstellt aus Angebot ${quote.quoteNumber}`,
      sourceQuoteId: quote.id,
      sourceQuoteNumber: quote.quoteNumber,
      documentType: 'invoice',
      createdAt: isoDate(),
    };
    captureDemoInvoice(state, invoice);
    state.invoices.push(invoice);
    quote.convertedToInvoiceId = invoice.id;
    quote.status = 'billed';
    quote.updatedAt = isoDate();
    saveState(state);
    return invoice as unknown as T;
  }

  if (resource === 'invoices' && parts[1] === 'from-jobs' && method === 'POST') {
    const sourceJobIds = Array.isArray(data.sourceJobIds) ? data.sourceJobIds.map(String) : [];
    if (sourceJobIds.length === 0 || new Set(sourceJobIds).size !== sourceJobIds.length) {
      throw new Error('Mindestens eine eindeutige Auftragseinheit ist erforderlich.');
    }
    const sourceJobs = sourceJobIds.map(jobId => state.jobs.find(job => job.id === jobId));
    if (sourceJobs.some(job => !job)) throw new Error('Mindestens eine Auftragseinheit wurde nicht gefunden.');
    const jobsForInvoice = sourceJobs.filter((job): job is DemoRecord => Boolean(job));
    if (jobsForInvoice.some(job => job.status !== 'completed')) throw new Error('Nur abgeschlossene Auftragseinheiten können abgerechnet werden.');
    if (new Set(jobsForInvoice.map(job => String(job.customerId))).size !== 1) throw new Error('Alle Auftragseinheiten müssen zum selben Kunden gehören.');
    if (state.invoices.some(invoice => Array.isArray(invoice.sourceJobIds) && sourceJobIds.some(jobId => (invoice.sourceJobIds as string[]).includes(jobId)))) {
      throw new Error('Mindestens eine Auftragseinheit wurde bereits abgerechnet.');
    }
    const quoteIds = new Set(jobsForInvoice.map(job => job.sourceQuoteId).filter(Boolean));
    if (state.quotes.some(quote => quoteIds.has(quote.id) && (quote.convertedToInvoiceId || quote.status === 'billed'))) {
      throw new DemoApiError('Das Angebot zu einem ausgewählten Auftrag wurde bereits abgerechnet.', 409, 'QUOTE_BILLED');
    }

    const customer = state.customers.find(item => item.id === String(jobsForInvoice[0].customerId));
    if (!customer) throw new Error('Kunde nicht gefunden');
    const items = (Array.isArray(data.items) ? data.items : []).map(item => ({ ...item, id: generateUUID() }));
    const totals = calculateItems(items as DemoRecord[], 'invoice', data);
    const sourceJobSources = jobsForInvoice.map(job => {
      const recurrence = job.recurrence as Partial<JobRecurrence> | undefined;
      return {
      id: generateUUID(),
      jobId: job.id,
      jobNumber: String(job.jobNumber || ''),
      externalJobNumber: job.externalJobNumber ? String(job.externalJobNumber) : undefined,
      title: String(job.title || ''),
      jobDate: jobDay(job.date || isoDate()),
        recurrenceIndex: recurrence?.occurrenceIndex,
      };
    });
    const dates = demoInvoiceDates(state, data);
    const invoice: DemoRecord = {
      ...data,
      id: generateUUID(),
      sourceJobIds,
      sourceJobs: sourceJobSources,
      customerId: customer.id,
      customerName: customer.name,
      invoiceNumber: resolveDemoInvoiceNumber(state, data.invoiceNumber, dates.issueDate),
      ...dates,
      ...totals,
      status: 'draft',
      documentType: 'invoice',
      createdAt: isoDate(),
    };
    captureDemoInvoice(state, invoice);
    state.invoices.push(invoice);
    jobsForInvoice.forEach(job => { job.status = 'invoiced'; job.updatedAt = isoDate(); });
    jobsForInvoice.forEach(job => {
      const sourceQuote = job.sourceQuoteId ? state.quotes.find(item => item.id === job.sourceQuoteId) : undefined;
      if (sourceQuote && sourceQuote.status === 'accepted' && !sourceQuote.convertedToInvoiceId) {
        sourceQuote.status = 'billed';
        sourceQuote.convertedToInvoiceId = invoice.id;
        sourceQuote.updatedAt = isoDate();
      }
    });
    saveState(state);
    return invoice as unknown as T;
  }

  if (resource === 'customers' && id && (parts[2] === 'archive' || parts[2] === 'restore') && method === 'POST') {
    const customer = state.customers.find(item => item.id === id);
    if (!customer) throw new Error('Kunde nicht gefunden');
    customer.isActive = parts[2] === 'restore';
    customer.updatedAt = isoDate();
    saveState(state);
    return { id: customer.id, isActive: customer.isActive } as unknown as T;
  }

  if (resource === 'vat') {
    assertTaxesActive();
    financeState();
    const profiles = state.taxProfiles || [];
    const activeProfile = (year: number) => profiles.find(item => item.year === year) || demoDefaultTaxProfile(year);
    if (id && /^\d{4}$/.test(id) && method === 'GET') {
      const year = Number(id);
      if (year < 2000 || year > 2200) throw new Error('Ungültiges Steuerjahr.');
      const profile = activeProfile(year);
      const entries = state.euerEntries.map(entry => ({ id: entry.id, entryType: entry.entryType === 'expense' ? 'expense' as const : 'income' as const,
        entryDate: String(entry.entryDate || ''), documentDate: entry.documentDate ? String(entry.documentDate) : null,
        description: String(entry.description || ''), category: String(entry.category || ''), amount: Number(entry.amount || 0),
        taxRate: entry.taxRate == null ? null : Number(entry.taxRate), vatTreatment: (entry.vatTreatment ?? null) as null | 'taxable' | 'exempt' | 'no_vat' | 'reverse_charge_eu' | 'reverse_charge_domestic',
        netAmount: entry.netAmount == null ? null : Number(entry.netAmount), vatAmount: entry.vatAmount == null ? null : Number(entry.vatAmount),
        inputTaxDeductible: typeof entry.inputTaxDeductible === 'boolean' ? entry.inputTaxDeductible : null,
        sourceType: typeof entry.sourceType === 'string' ? entry.sourceType : undefined,
        sourceId: typeof entry.sourceId === 'string' ? entry.sourceId : null, status: entry.status === 'voided' ? 'voided' as const : 'active' as const,
        euerYear: entry.euerYear == null ? null : Number(entry.euerYear) }));
      const invoices = state.invoices.filter(invoice => ['invoice', 'credit_note'].includes(String(invoice.documentType || 'invoice')))
        .map(invoice => ({ ...invoice, items: (Array.isArray(invoice.items) ? invoice.items : []) as unknown as MoneyItem[] })) as never;
      const yearPayments = (state.vatPayments || []).filter(payment => Number(payment.taxYear) >= year - 1 && Number(payment.taxYear) <= year + 1);
      const result = computeVat({ year, profile: profile as TaxProfile, entries, invoices, payments: yearPayments as never, now: todayLocal() });
      return { ...result, payments: yearPayments } as unknown as T;
    }
    if (id && id !== 'payments' && method === 'GET') throw new Error('Ungültiges Steuerjahr.');
    const payments = state.vatPayments!;
    const yearParam = queryParams.get('year');
    if (id === 'payments' && parts.length === 2 && method === 'GET') {
      if (yearParam && (!/^\d{4}$/.test(yearParam) || Number(yearParam) < 2000 || Number(yearParam) > 2200)) throw new Error('Ungültiges Steuerjahr.');
      return payments.filter(payment => !yearParam || Number(payment.taxYear) === Number(yearParam)) as unknown as T;
    }
    const paymentId = parts[2];
    const currentProfile = (year: number) => activeProfile(year);
    const normalizePayment = (input: DemoRecord) => {
      const candidateYear = Number(input.taxYear);
      const profile = currentProfile(candidateYear);
      const checked = validateDemoVatPayment(input, profile, todayLocal());
      if (typeof checked === 'string') throw new Error(checked);
      const parsedPeriod = checked.periodKey ? checked.periodKey : null;
      const dueDate = checked.dueDate || (parsedPeriod && checked.kind !== 'special_prepayment'
        ? paymentDueDate(parsedPeriod, { permanentExtension: profile.vatPermanentExtension }) : null);
      return { ...checked, dueDate };
    };
    if (id === 'payments' && parts.length === 2 && method === 'POST') {
      const checked = normalizePayment(data);
      const payment: DemoRecord = { id: generateUUID(), ...checked, euerEntryId: null };
      state.vatPayments = [...payments, payment];
      syncDemoVatPaymentEntry(state, payment, currentProfile(Number(payment.taxYear)));
      saveState(state);
      return payment as unknown as T;
    }
    if (id === 'payments' && paymentId && method === 'POST' && parts[3] === 'book') {
      const payment = payments.find(item => item.id === paymentId);
      if (!payment) throw new Error('USt-Zahlung nicht gefunden.');
      if (!payment.paidOn) throw new Error('Nur eine bezahlte USt-Zahlung kann in die EÜR übernommen werden.');
      syncDemoVatPaymentEntry(state, payment, currentProfile(Number(payment.taxYear)));
      saveState(state);
      return payment as unknown as T;
    }
    if (id === 'payments' && paymentId && method === 'PUT') {
      const index = payments.findIndex(payment => payment.id === paymentId);
      if (index < 0) throw new Error('USt-Zahlung nicht gefunden.');
      const merged = { ...payments[index], ...data } as DemoRecord;
      if ((data.periodKey !== undefined || data.taxYear !== undefined) && data.dueDate === undefined) merged.dueDate = null;
      const checked = normalizePayment(merged);
      const updated = { ...payments[index], ...checked, id: paymentId };
      payments[index] = updated;
      syncDemoVatPaymentEntry(state, updated, currentProfile(Number(updated.taxYear)));
      saveState(state);
      return updated as unknown as T;
    }
    if (id === 'payments' && paymentId && method === 'DELETE') {
      const payment = payments.find(item => item.id === paymentId);
      if (!payment) throw new Error('USt-Zahlung nicht gefunden.');
      syncDemoVatPaymentEntry(state, payment, currentProfile(Number(payment.taxYear)), 'void');
      state.vatPayments = payments.filter(item => item.id !== paymentId);
      saveState(state);
      return undefined as T;
    }
  }

  if (resource === 'euer-entries') {
    const entries = state.euerEntries;
    // Entspricht Migration 064: Zahlungen auf Rechnungen (Verknüpfung zur Rechnung) sind Betriebseinnahmen.
    for (const existing of entries) {
      if (existing.sourceType === 'invoice_payment' && existing.entryType === 'income' && existing.category === 'other_income') existing.category = 'operating_income';
    }
    const history = state.euerEntryHistory;
    const addHistory = (entry: DemoRecord, action: 'created' | 'updated' | 'voided', reason?: string, oldData?: DemoRecord) => {
      history.push({
        id: generateUUID(),
        euerEntryId: entry.id,
        action,
        reason: reason || '',
        oldData: oldData || null,
        newData: action === 'voided' ? null : { ...entry },
        changedAt: isoDate(),
      });
    };

    if (parts[2] === 'history' && id && method === 'GET') {
      return history.filter(item => item.euerEntryId === id).sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt))) as unknown as T;
    }

    if (method === 'GET' && !id) {
      const year = queryParams.get('year');
      const sourceType = queryParams.get('sourceType');
      if (year && (!Number.isInteger(Number(year)) || Number(year) < 2000 || Number(year) > 2200)) throw new Error('Ungültiges Jahr.');
      const includeVoided = queryParams.get('includeVoided') === 'true';
      const selectedEntries = entries.filter(entry => includeVoided || entry.status !== 'voided');
      return selectedEntries.filter(entry => (!year || Number(entry.euerYear ?? String(entry.entryDate).slice(0, 4)) === Number(year))
        && (!sourceType || entry.sourceType === sourceType))
        .sort((left, right) => String(right.entryDate).localeCompare(String(left.entryDate))
          || String(right.createdAt || '').localeCompare(String(left.createdAt || ''))) as unknown as T;
    }
    if (method === 'POST' && !id) {
      const amount = Number(data.amount);
      const taxRate = Number(data.taxRate || 0);
      if (!['income', 'expense'].includes(String(data.entryType))) throw new Error('Ungültiger Buchungstyp.');
      if (!String(data.entryDate || '').match(/^\d{4}-\d{2}-\d{2}$/)) throw new Error('Ungültiges Datum.');
      if (!String(data.description || '').trim()) throw new Error('Eine Beschreibung ist erforderlich.');
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Der Betrag muss eine positive Zahl sein.');
      if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error('Der MwSt.-Satz muss zwischen 0 und 100 liegen.');
      if (['ust', 'vat_payment', 'vat_refund'].includes(String(data.category)) || data.sourceType === 'vat_payment') throw new DemoApiError('USt-Zahlungen werden über die Umsatzsteuer verwaltet.', 409, 'VAT_PAYMENT_MANAGED');
      const vatFields = normalizeEuerVatFields(data, String(data.entryType), amount, taxRate);
      if (vatFields.error) throw new Error(vatFields.error);
      validateDemoAllowanceFields(data);
      validateDemoEuerSource(state, data);
      const record: DemoRecord = {
        ...normaliseIncomeCategory(data),
        ...vatFields.values,
        id: generateUUID(),
        entryDate: dateOnly(data.entryDate),
        description: String(data.description).trim(),
        amount,
        taxRate,
        notes: data.notes || '',
        sourceType: data.sourceType || 'manual',
        sourceId: data.sourceId || undefined,
        status: 'active',
        correctionReason: data.correctionReason || undefined,
        customerId: demoEuerCustomerId(state, data),
        incomeSourceId: demoIncomeSourceId(state, data),
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      entries.push(record);
      addHistory(record, 'created', record.correctionReason as string | undefined, undefined);
      if (record.sourceType === 'invoice_payment') syncDemoInvoicePaymentStatus(state, record.sourceId);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const index = entries.findIndex(entry => entry.id === id);
      if (index < 0) throw new Error('EÜR-Buchung nicht gefunden.');
      if (method === 'GET') return entries[index] as unknown as T;
      if (method === 'PUT') {
        if (entries[index].sourceType === 'vat_payment' || data.sourceType === 'vat_payment') throw new DemoApiError('Diese Buchung wird über die Umsatzsteuer verwaltet.', 409, 'VAT_PAYMENT_MANAGED');
        if (entries[index].status === 'voided') throw new Error('Eine stornierte Buchung kann nicht bearbeitet werden.');
        const oldEntry = entries[index];
        const updated: DemoRecord = normaliseIncomeCategory({ ...oldEntry, ...data, id, allowanceSeriesId: oldEntry.allowanceSeriesId ?? null, updatedAt: isoDate() });
        if (!updated.allowanceSeriesId && (updated.category !== 'allowance' || updated.entryType !== 'expense')) Object.assign(updated, { allowanceKind: null, allowanceMethod: null, allowanceDetails: null });
        if (oldEntry.allowanceSeriesId && (updated.allowanceKind !== oldEntry.allowanceKind || updated.allowanceMethod !== oldEntry.allowanceMethod || updated.category !== 'allowance' || updated.entryType !== 'expense')) {
          throw new Error('Art und Rechenweg eines Monatsanteils bleiben erhalten.');
        }
        if (!updated.allowanceSeriesId) validateDemoAllowanceFields(updated);
        if (['ust', 'vat_payment', 'vat_refund'].includes(String(updated.category))) throw new DemoApiError('USt-Zahlungen werden über die Umsatzsteuer verwaltet.', 409, 'VAT_PAYMENT_MANAGED');
        const vatFields = normalizeEuerVatFields(updated, String(updated.entryType), Number(updated.amount), Number(updated.taxRate || 0));
        if (vatFields.error) throw new Error(vatFields.error);
        Object.assign(updated, vatFields.values);
        validateDemoEuerSource(state, updated, id);
        updated.customerId = demoEuerCustomerId(state, updated);
        updated.incomeSourceId = demoIncomeSourceId(state, updated);
        const oldData = { ...entries[index] };
        updated.entryDate = dateOnly(updated.entryDate);
        updated.status = 'active';
        entries[index] = updated;
        if (oldEntry.sourceType === 'receipt' && (updated.sourceType !== 'receipt' || updated.sourceId !== oldEntry.sourceId)) demoSyncReceiptLink(state, oldEntry.sourceId);
        if (updated.sourceType === 'receipt') demoSyncReceiptLink(state, updated.sourceId);
        addHistory(updated, 'updated', String(data.correctionReason || ''), oldData);
        if (oldEntry.sourceType === 'invoice_payment') syncDemoInvoicePaymentStatus(state, oldEntry.sourceId);
        if (updated.sourceType === 'invoice_payment' && updated.sourceId !== oldEntry.sourceId) syncDemoInvoicePaymentStatus(state, updated.sourceId);
        saveState(state);
        return updated as unknown as T;
      }
      if (method === 'DELETE') {
        if (entries[index].sourceType === 'vat_payment') throw new DemoApiError('Diese Buchung wird über die Umsatzsteuer verwaltet.', 409, 'VAT_PAYMENT_MANAGED');
        if (entries[index].status === 'voided') throw new Error('Die Buchung wurde bereits storniert.');
        const oldData = { ...entries[index] };
        const updated: DemoRecord = { ...entries[index], status: 'voided', correctionReason: String(data.correctionReason || 'Stornierung'), updatedAt: isoDate() };
        entries[index] = updated;
        if (updated.sourceType === 'receipt') demoSyncReceiptLink(state, updated.sourceId);
        addHistory(updated, 'voided', updated.correctionReason as string, oldData);
        if (updated.sourceType === 'invoice_payment') syncDemoInvoicePaymentStatus(state, updated.sourceId);
        saveState(state);
        return undefined as T;
      }
    }
  }

  if (resource === 'receipts') {
    const receipts = state.receipts;

    if (parts[2] === 'ocr' && id && method === 'POST') {
      const index = receipts.findIndex(receipt => receipt.id === id);
      if (index < 0) throw new Error('Beleg nicht gefunden.');
      receipts[index] = {
        ...receipts[index],
        ocrStatus: 'completed',
        ocrText: 'Demo-Modus: Das lokale OCR wird im Backend-Container ausgeführt.',
        ocrConfidence: 0,
        ocrError: undefined,
        extractedData: receipts[index].extractedData || {},
        ocrExtractedData: receipts[index].extractedData || {},
        updatedAt: isoDate(),
      };
      saveState(state);
      return receipts[index] as unknown as T;
    }

    if (parts[2] === 'create-euer' && id && method === 'POST') {
      const receipt = receipts.find(item => item.id === id);
      if (!receipt) throw new Error('Beleg nicht gefunden.');
      const entryData = { ...data, sourceType: 'receipt', sourceId: id, entryType: 'expense' } as DemoRecord;
      const vatFields = normalizeEuerVatFields(entryData, 'expense', Number(data.amount || 0), Number(data.taxRate || 0));
      if (vatFields.error) throw new Error(vatFields.error);
      validateDemoEuerSource(state, entryData);
      const entry: DemoRecord = {
        ...entryData,
        ...vatFields.values,
        id: generateUUID(),
        entryDate: dateOnly(data.entryDate || isoDate()),
        description: String(data.description || '').trim(),
        amount: Number(data.amount || 0),
        taxRate: Number(data.taxRate || 0),
        status: 'active',
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      state.euerEntries.push(entry);
      state.euerEntryHistory.push({ id: generateUUID(), euerEntryId: entry.id, action: 'created', reason: '', oldData: null, newData: { ...entry }, changedAt: isoDate() });
      demoSyncReceiptLink(state, id);
      receipt.updatedAt = isoDate();
      saveState(state);
      return { entry, receipt: demoReceiptView(state, receipt) } as unknown as T;
    }

    if (parts[2] === 'link-euer' && id && method === 'POST') {
      const receipt = receipts.find(item => item.id === id);
      const entry = state.euerEntries.find(item => item.id === data.euerEntryId);
      if (!receipt || !entry) throw new Error('Beleg oder EÜR-Buchung nicht gefunden.');
      if (entry.sourceType !== 'receipt' || entry.sourceId !== id || entry.status === 'voided') throw new Error('Die EÜR-Buchung gehört nicht zu diesem Beleg.');
      demoSyncReceiptLink(state, id);
      receipt.updatedAt = isoDate();
      saveState(state);
      return demoReceiptView(state, receipt) as unknown as T;
    }

    if (method === 'GET' && !id) return collectionResponse<T>(receipts.map(item => demoReceiptView(state, item)));
    if (method === 'POST' && !id) {
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        ocrStatus: 'completed',
        ocrText: 'Demo-Modus: Das lokale OCR wird im Backend-Container ausgeführt.',
        ocrConfidence: 0,
        extractedData: {},
        ocrExtractedData: {},
        linkedEuerEntryId: null,
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      receipts.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const index = receipts.findIndex(receipt => receipt.id === id);
      if (index < 0) throw new Error('Beleg nicht gefunden.');
      if (method === 'GET') return demoReceiptView(state, receipts[index]) as unknown as T;
      if (method === 'PUT') {
        receipts[index] = { ...receipts[index], ...data, id, updatedAt: isoDate() };
        saveState(state);
        return demoReceiptView(state, receipts[index]) as unknown as T;
      }
      if (method === 'DELETE') {
        if (receipts[index].linkedEuerEntryId) throw new Error('Der Beleg ist mit einer EÜR-Buchung verknüpft. Bitte die Buchung zuerst stornieren.');
        state.receipts = receipts.filter(receipt => receipt.id !== id);
        saveState(state);
        return undefined as T;
      }
    }
  }

  if (resource === 'e-invoices') {
    const incoming = state.incomingEInvoices;
    if (parts[2] === 'link-customer' && id && method === 'POST') {
      const invoice = incoming.find(item => item.id === id);
      if (!invoice) throw new Error('E-Rechnung nicht gefunden.');
      const customer = state.customers.find(item => item.id === String(data.customerId));
      if (!customer) throw new Error('Kunde nicht gefunden.');
      invoice.linkedCustomerId = customer.id;
      invoice.updatedAt = isoDate();
      saveState(state);
      return invoice as unknown as T;
    }
    if (method === 'GET' && !id) return collectionResponse<T>([...incoming]);
    if (method === 'POST' && !id) {
      const filename = String(data.filename || 'eingang.xml');
      if (/\.pdf$/i.test(filename) || data.contentType === 'application/pdf') {
        throw new Error('ZUGFeRD-PDFs lassen sich in der Vollversion auslesen. In der Demo können Sie den Ablauf mit einer XML-Datei ausprobieren.');
      }
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        filename,
        contentType: String(data.contentType || 'application/xml'),
        size: Math.max(1, Math.round(String(data.content || '').length * 0.75)),
        sha256: `demo-sha256-${generateUUID()}`,
        format: 'XRechnung',
        validationStatus: 'validated',
        invoiceNumber: `DEMO-EINGANG-${String(incoming.length + 1).padStart(3, '0')}`,
        issueDate: dateOnly(isoDate()),
        currency: 'EUR',
        supplierName: 'Demo-Lieferant',
        grossAmount: 119,
        extractedData: { invoiceNumber: `DEMO-EINGANG-${String(incoming.length + 1).padStart(3, '0')}`, issueDate: dateOnly(isoDate()), currency: 'EUR', supplierName: 'Demo-Lieferant', grossAmount: 119 },
        receivedAt: isoDate(),
        updatedAt: isoDate(),
      };
      incoming.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const invoice = incoming.find(item => item.id === id);
      if (!invoice) throw new Error('E-Rechnung nicht gefunden.');
      if (method === 'GET') return invoice as unknown as T;
    }
  }

  if (resource === 'income-sources') {
    const sources = state.incomeSources || (state.incomeSources = []);
    if (method === 'GET' && !id) return collectionResponse<T>([...sources].sort((a, b) => String(a.name).localeCompare(String(b.name), 'de')));
    const cleanName = String(data.name || '').trim();
    if (method === 'POST' && !id) {
      if (!cleanName) throw new Error('Bitte einen Namen für die Einnahmequelle eingeben.');
      if (cleanName.length > 120) throw new Error('Der Name darf höchstens 120 Zeichen lang sein.');
      if (sources.some(source => String(source.name).toLowerCase() === cleanName.toLowerCase())) throw new Error('Diese Einnahmequelle gibt es bereits.');
      const record: DemoRecord = { id: generateUUID(), name: cleanName, createdAt: isoDate(), updatedAt: isoDate() };
      sources.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (method === 'PATCH' && id) {
      const target = sources.find(source => source.id === id);
      if (!target) throw new Error('Die Einnahmequelle wurde nicht gefunden.');
      if (!cleanName) throw new Error('Bitte einen Namen für die Einnahmequelle eingeben.');
      if (cleanName.length > 120) throw new Error('Der Name darf höchstens 120 Zeichen lang sein.');
      if (sources.some(source => source.id !== id && String(source.name).toLowerCase() === cleanName.toLowerCase())) throw new Error('Diese Einnahmequelle gibt es bereits.');
      Object.assign(target, { name: cleanName, updatedAt: isoDate() });
      saveState(state);
      return target as unknown as T;
    }
  }

  if (resource === 'fixed-assets') {
    const assets = state.fixedAssets;
    if (method === 'GET' && !id) return collectionResponse<T>(assets);
    if (method === 'POST' && !id) {
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        name: String(data.name || '').trim(),
        category: String(data.category || '').trim(),
        acquisitionDate: dateOnly(data.acquisitionDate || isoDate()),
        acquisitionCost: Number(data.acquisitionCost || 0),
        usefulLifeYears: Number(data.usefulLifeYears || 1),
        depreciationMethod: data.depreciationMethod || 'linear',
        purchaseEuerEntryId: data.purchaseEuerEntryId || null,
        status: data.status || 'active',
        disposalDate: data.disposalDate ? dateOnly(data.disposalDate) : undefined,
        notes: data.notes || '',
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      if (!record.name || !record.category || Number(record.acquisitionCost) < 0 || Number(record.usefulLifeYears) <= 0) throw new Error('Bitte die Anlagendaten prüfen.');
      assertDemoPurchaseEntry(state, assets, record.purchaseEuerEntryId, null);
      assets.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const index = assets.findIndex(asset => asset.id === id);
      if (index < 0) throw new Error('Anlage nicht gefunden.');
      if (method === 'GET') return assets[index] as unknown as T;
      if (method === 'PUT') {
        const updated: DemoRecord = { ...assets[index], ...data, id, updatedAt: isoDate() };
        updated.purchaseEuerEntryId = updated.purchaseEuerEntryId || null;
        if (updated.purchaseEuerEntryId !== (assets[index].purchaseEuerEntryId || null)) assertDemoPurchaseEntry(state, assets, updated.purchaseEuerEntryId, id);
        if (updated.acquisitionDate) updated.acquisitionDate = dateOnly(updated.acquisitionDate);
        if (updated.disposalDate) updated.disposalDate = dateOnly(updated.disposalDate);
        assets[index] = updated;
        saveState(state);
        return updated as unknown as T;
      }
      if (method === 'DELETE') {
        state.fixedAssets = assets.filter(asset => asset.id !== id);
        saveState(state);
        return undefined as T;
      }
    }
  }

  if (resource === 'recurring-invoices') {
    const recurringItems = state.recurringInvoices;

    if (parts[2] === 'runs' && id) {
      const recurring = recurringItems.find(item => item.id === id);
      return (recurring?.runs || []) as unknown as T;
    }

    if (parts[2] === 'generate' && id && method === 'POST') {
      const recurring = recurringItems.find(item => item.id === id);
      if (!recurring) throw new Error('Wiederkehrende Rechnung nicht gefunden');
      if (recurring.status !== 'active') throw new Error('Die Vorlage ist nicht aktiv');

      const runDate = assertDemoDate(data.scheduledDate || recurring.nextRunDate, 'Das Ausführungsdatum');
      if (recurring.endDate && runDate > assertDemoDate(recurring.endDate, 'Das Enddatum')) throw new Error('Die wiederkehrende Rechnung ist bereits beendet.');
      const existingRun = ((recurring.runs as DemoRecord[] | undefined) || []).find(run => run.scheduledDate === runDate && run.status === 'success');
      if (existingRun?.generatedInvoiceId) {
        const existingInvoice = state.invoices.find(invoice => invoice.id === existingRun.generatedInvoiceId);
        if (existingInvoice) return existingInvoice as unknown as T;
      }
      const invoiceItems = (Array.isArray(recurring.items) ? recurring.items : []).map(item => ({
        ...item,
        id: generateUUID(),
        order: Number(item.order || 0),
      }));
      const totals = calculateItems(invoiceItems, 'invoice', recurring);
      const dueDate = new Date(`${runDate}T00:00:00Z`);
      dueDate.setUTCDate(dueDate.getUTCDate() + Number(recurring.dueDays ?? 30));
      const invoice: DemoRecord = {
        id: generateUUID(),
        invoiceNumber: nextDemoInvoiceNumber(state, runDate),
        customerId: recurring.customerId,
        customerName: recurring.customerName,
        issueDate: runDate,
        dueDate: dueDate.toISOString().slice(0, 10),
        ...totals,
        status: 'draft',
        notes: recurring.notes || '',
        recurringInvoiceId: recurring.id,
        documentType: 'invoice',
        createdAt: isoDate(),
      };

      const nextRunDate = addScheduleInterval(runDate, String(recurring.frequency), Number(recurring.intervalValue || 1), String(recurring.intervalUnit || 'month'), recurring.startDate ? String(recurring.startDate) : undefined);
      const hasEnded = Boolean(recurring.endDate && nextRunDate > dateOnly(recurring.endDate));
      const run = {
        id: generateUUID(),
        recurringInvoiceId: recurring.id,
        invoiceId: invoice.id,
        generatedInvoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        scheduledDate: runDate,
        status: 'success',
        createdAt: isoDate(),
      };

      captureDemoInvoice(state, invoice);
    state.invoices.push(invoice);
      recurring.lastRunDate = runDate;
      recurring.nextRunDate = nextRunDate;
      if (hasEnded) recurring.status = 'ended';
      recurring.runs = [...((recurring.runs as DemoRecord[] | undefined) || []), run];
      recurring.updatedAt = isoDate();
      saveState(state);
      return invoice as unknown as T;
    }

    if (method === 'GET' && !id) return collectionResponse<T>(recurringItems);
    if (method === 'POST' && !id) {
      const customer = state.customers.find(item => item.id === String(data.customerId));
      if (!customer) throw new Error('Kunde nicht gefunden');
      const normalized = validateDemoRecurring({
        ...data,
        frequency: data.frequency || 'monthly',
        intervalValue: Number(data.intervalValue || 1),
        intervalUnit: data.intervalUnit || 'month',
        startDate: data.startDate || isoDate(),
        nextRunDate: data.nextRunDate || data.startDate || isoDate(),
        status: data.status || 'active',
        dueDays: Number(data.dueDays ?? 30),
      });
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        customerName: customer.name,
        ...normalized,
        status: data.status || 'active',
        runs: [],
        createdAt: isoDate(),
        updatedAt: isoDate(),
      };
      recurringItems.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const index = recurringItems.findIndex(item => item.id === id);
      if (index < 0) throw new Error('Wiederkehrende Rechnung nicht gefunden');
      if (method === 'GET') return recurringItems[index] as unknown as T;
      if (method === 'PUT') {
        const customer = data.customerId ? state.customers.find(item => item.id === String(data.customerId)) : undefined;
        if (data.customerId && !customer) throw new Error('Kunde nicht gefunden');
        const updated = {
          ...recurringItems[index],
          ...data,
          ...(customer ? { customerName: customer.name } : {}),
          updatedAt: isoDate(),
        };
        const normalized = validateDemoRecurring(updated);
        Object.assign(updated, normalized);
        recurringItems[index] = updated;
        saveState(state);
        return updated as unknown as T;
      }
      if (method === 'DELETE') {
        if (state.invoices.some(invoice => invoice.recurringInvoiceId === id)) throw new Error('Diese Vorlage hat bereits Rechnungen erzeugt. Bitte beenden Sie die Wiederholung.');
        state.recurringInvoices = recurringItems.filter(item => item.id !== id);
        saveState(state);
        return undefined as T;
      }
    }
  }

  if (resource === 'credit-notes') {
    const creditNotes = state.invoices.filter(item => item.documentType === 'credit_note');
    if (method === 'GET' && !id) return creditNotes as unknown as T;
    if (method === 'POST' && !id) {
      const customer = state.customers.find(item => item.id === String(data.customerId));
      if (!customer) throw new Error('Kunde nicht gefunden');
      if (!['draft', 'sent'].includes(String(data.status || 'draft'))) {
        throw new Error('Gutschriften lassen sich hier nur als Entwurf oder versendet führen. Rückzahlung und Verrechnung sind noch nicht verfügbar.');
      }
      if (!String(data.creditNoteReason || '').trim()) throw new Error('Ein Grund ist erforderlich');
      if (!Array.isArray(data.items) || data.items.length === 0 || data.items.some(item => Number(item.quantity) <= 0 || Number(item.unitPrice) <= 0 || Number(item.taxRate) < 0)) throw new Error('Mindestens eine gültige Position ist erforderlich');
      if (data.referenceInvoiceId) {
        const reference = state.invoices.find(item => item.id === String(data.referenceInvoiceId));
        if (!reference || reference.documentType === 'credit_note') throw new Error('Ursprungsrechnung nicht gefunden');
        if (reference.customerId !== customer.id) throw new Error('Die Ursprungsrechnung gehört zu einem anderen Kunden');
      }
      const items = (Array.isArray(data.items) ? data.items : []).map(item => {
        const quantity = Number(item.quantity || 0);
        const unitPrice = -Math.abs(Number(item.unitPrice || 0));
        return { ...item, id: generateUUID(), quantity, unitPrice, total: quantity * unitPrice, order: Number(item.order || 0) };
      });
      const totals = calculateItems(items, 'credit_note', data);
      const record: DemoRecord = {
        ...data,
        id: generateUUID(),
        invoiceNumber: nextDemoInvoiceNumber(state, data.issueDate || isoDate(), 'credit_note'),
        customerId: customer.id,
        customerName: customer.name,
        issueDate: dateOnly(data.issueDate || isoDate()),
        dueDate: dateOnly(data.dueDate || data.issueDate || isoDate()),
        ...totals,
        status: data.status || 'draft',
        documentType: 'credit_note',
        referenceInvoiceNumber: state.invoices.find(item => item.id === data.referenceInvoiceId)?.invoiceNumber,
        createdAt: isoDate(),
      };
      captureDemoInvoice(state, record);
      state.invoices.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (id) {
      const index = state.invoices.findIndex(item => item.id === id && item.documentType === 'credit_note');
      if (index < 0) throw new Error('Gutschrift nicht gefunden');
      if (method === 'GET') return state.invoices[index] as unknown as T;
      if (method === 'PUT') {
        const current = state.invoices[index];
        protectDemoInvoice(current, data);
        protectDemoCreditNoteStatus(current, data);
        const contentUpdate = ['customerId', 'referenceInvoiceId', 'creditNoteReason', 'issueDate', 'dueDate', 'items'].some(field => data[field] !== undefined);
        if (contentUpdate && current.status !== 'draft') throw new Error('Nur Entwürfe können bearbeitet werden');
        const customer = data.customerId ? state.customers.find(item => item.id === String(data.customerId)) : undefined;
        if (data.customerId && !customer) throw new Error('Kunde nicht gefunden');
        if (data.referenceInvoiceId) {
          const reference = state.invoices.find(item => item.id === String(data.referenceInvoiceId));
          if (!reference || reference.documentType === 'credit_note') throw new Error('Ursprungsrechnung nicht gefunden');
          if (reference.customerId !== (customer?.id || current.customerId)) throw new Error('Die Ursprungsrechnung gehört zu einem anderen Kunden');
        }
        if (contentUpdate && data.creditNoteReason !== undefined && !String(data.creditNoteReason).trim()) throw new Error('Ein Grund ist erforderlich');
        if (data.items !== undefined && (!Array.isArray(data.items) || data.items.length === 0 || data.items.some(item => Number(item.quantity) <= 0 || Number(item.unitPrice) <= 0 || Number(item.taxRate) < 0))) throw new Error('Mindestens eine gültige Position ist erforderlich');
        const items = Array.isArray(data.items) ? data.items.map(item => ({
          ...item,
          id: generateUUID(),
          unitPrice: -Math.abs(Number(item.unitPrice || 0)),
          total: Number(item.quantity || 0) * -Math.abs(Number(item.unitPrice || 0)),
          order: Number(item.order || 0),
        })) : current.items;
        const totals = demoMoneyUpdate(current, data, 'credit_note');
        const updated = {
          ...current,
          ...withoutDerivedMoneyFields(data),
          ...(customer ? { customerId: customer.id, customerName: customer.name } : {}),
          ...(data.referenceInvoiceId === null ? { referenceInvoiceNumber: undefined } : data.referenceInvoiceId ? { referenceInvoiceNumber: state.invoices.find(item => item.id === data.referenceInvoiceId)?.invoiceNumber } : {}),
          items,
          ...totals,
          documentType: 'credit_note',
          updatedAt: isoDate(),
        };
        if (current.status === 'draft' && (invoiceContentFields.some(key => data[key] !== undefined) || !current.documentSnapshot)) captureDemoInvoice(state, updated);
        state.invoices[index] = updated;
        saveState(state);
        return updated as unknown as T;
      }
      if (method === 'DELETE') {
        if (state.invoices[index].status !== 'draft') throw new Error('Nur Entwürfe können gelöscht werden');
        state.invoices = state.invoices.filter(item => item.id !== id);
        saveState(state);
        return undefined as T;
      }
    }
  }

  type DemoCollectionKey = Exclude<keyof DemoState, 'company' | 'workspaceSetup' | 'seedProfile' | 'seedVersion' | 'seededAt' | 'touched' | 'financeSeedVersion' | 'importRuns' | 'invoiceOriginals' | 'extensions' | 'taxProfiles' | 'recurringExpenses' | 'recurringExpenseRuns' | 'levyPayments' | 'vatPayments' | 'courses' | 'shop' | 'numberSeries' | 'euerForecasts' | 'euerAllowanceSeries' | 'incomeTaxItems'>;
  const resourceMap: Record<string, DemoCollectionKey> = {
    customers: 'customers', invoices: 'invoices', quotes: 'quotes', jobs: 'jobs',
    'material-templates': 'materialTemplates', 'hourly-rates': 'hourlyRates',
    'yearly-invoice-start-numbers': 'yearlyInvoiceStartNumbers',
    'calendar-events': 'calendarEvents',
  };
  const key = resourceMap[resource];
  if (!key) {
    if (path.startsWith('/reminders/')) {
      const regularInvoices = state.invoices.filter(item => item.documentType !== 'credit_note');
      return (path.includes('history') ? regularInvoices : []) as unknown as T;
    }
    return {} as T;
  }

  const items = state[key] as DemoRecord[];
  if (key === 'yearlyInvoiceStartNumbers') {
    if (method === 'GET' && !id) return collectionResponse<T>(items);
    if (method === 'POST' && !id) {
      const year = Number(data.year);
      const existing = items.find(itemRecord => Number(itemRecord.year) === year);
      const record = {
        ...(existing || {}),
        id: String(year),
        year,
        start_number: Number(data.startNumber),
        created_at: existing?.created_at || isoDate(),
        updated_at: isoDate(),
      };
      if (existing) items[items.indexOf(existing)] = record; else items.push(record);
      saveState(state);
      return record as unknown as T;
    }
    if (method === 'DELETE' && id) {
      state.yearlyInvoiceStartNumbers = items.filter(itemRecord => String(itemRecord.year) !== id);
      saveState(state);
      return undefined as T;
    }
  }
  if (method === 'GET' && !id) {
    const visibleItems = key === 'invoices'
      ? items.filter(item => item.documentType !== 'credit_note')
      : key === 'customers' && queryParams.get('includeArchived') !== 'true'
        ? items.filter(item => item.isActive !== false)
        : items;
    return collectionResponse<T>(key === 'invoices'
      ? visibleItems.map(invoice => withDemoPaymentState(state, invoice))
      : visibleItems);
  }
  if (method === 'POST' && !id) {
    if (key === 'jobs') {
      const recurrence = data.recurrence as JobRecurrenceRule | undefined;
      const occurrenceDates = recurrence
        ? getJobRecurrenceDates(recurrence)
        : [jobDay(data.date || isoDate())];
      if (occurrenceDates.length === 0) throw new Error('Die Wiederholung erzeugt keine Einheiten.');

      const recurrenceId = recurrence ? generateUUID() : undefined;
      const records = occurrenceDates.map((occurrenceDate, index) => ({
        ...data,
        id: generateUUID(),
        jobNumber: data.jobNumber || `AB-${new Date().getFullYear()}-${String(state.jobs.length + index + 1).padStart(3, '0')}`,
        date: occurrenceDate,
        recurrence: recurrence
          ? { ...recurrence, id: recurrenceId, occurrenceIndex: index + 1, totalOccurrences: occurrenceDates.length }
          : undefined,
        createdAt: isoDate(),
        updatedAt: isoDate(),
      })) as DemoRecord[];
      state.jobs.push(...records);
      saveState(state);
      return records[0] as unknown as T;
    }
    const record: DemoRecord = { ...data, id: generateUUID(), createdAt: isoDate(), updatedAt: isoDate() };
    if (key === 'customers') record.customerNumber = String(1001 + items.length);
    if (key === 'invoices' || key === 'quotes') {
      if (key === 'invoices' && data.status === 'paid') throw new Error('Bitte die Rechnung zunächst anlegen und anschließend den Zahlungseingang erfassen.');
      Object.assign(record, calculateItems(data.items as DemoRecord[], key === 'quotes' ? 'quote' : 'invoice', data));
      record.status = data.status || 'draft';
      if (key === 'quotes') {
        const issueDate = data.issueDate ? dateOnly(data.issueDate) : demoDocumentDay(state);
        record.issueDate = issueDate;
        record.validUntil = data.validUntil ? dateOnly(data.validUntil) : quoteValidUntil(issueDate);
        record.quoteNumber = data.quoteNumber || nextDemoDocumentNumber(items.map(quote => quote.quoteNumber), 'AN', issueDate);
      }
    }
    if (key === 'invoices') {
      const sourceQuote = data.sourceQuoteId ? directInvoiceQuote(state, data.sourceQuoteId) : null;
      if (sourceQuote && sourceQuote.customerId !== data.customerId) throw new Error('Das Angebot gehört zu einem anderen Kunden.');
      const dates = demoInvoiceDates(state, data);
      Object.assign(record, dates);
      record.invoiceNumber = resolveDemoInvoiceNumber(state, data.invoiceNumber, dates.issueDate, 'invoice', data.numberSeriesId);
      record.documentType = 'invoice';
      captureDemoInvoice(state, record);
      if (sourceQuote) {
        sourceQuote.convertedToInvoiceId = record.id;
        sourceQuote.status = 'billed';
        sourceQuote.updatedAt = isoDate();
      }
    }
    items.push(record);
    if (key === 'invoices') recordInvoiceHistory(state, record, 'created', null, record);
    saveState(state);
    return (key === 'invoices' ? withDemoPaymentState(state, record) : record) as unknown as T;
  }
  if (id) {
    const index = items.findIndex(itemRecord => itemRecord.id === id);
    if (method === 'GET') {
      if (index < 0) return {} as T;
      const record = items[index];
      return (key === 'invoices' ? withDemoPaymentState(state, record) : record) as unknown as T;
    }
    if (method === 'PUT') {
      if (key === 'quotes' && (items[index]?.convertedToInvoiceId || items[index]?.status === 'billed')) {
        throw new Error('Ein bereits abgerechnetes Angebot kann nicht mehr geändert werden.');
      }
      if (key === 'quotes' && index >= 0 && data.status !== undefined && data.status !== null) {
        const problem = checkManualTransition('quote', String(items[index].status ?? 'draft'), data.status);
        if (problem) throw new Error(problem.message);
      }
      if (key === 'jobs' && index >= 0) {
        const current = items[index];
        const editProblem = jobEditProblem(String(current.status ?? ''));
        if (editProblem) throw new DemoApiError(editProblem.error, editProblem.status, 'JOB_INVOICED');
        const targetStatus = String(data.status ?? current.status ?? 'draft');
        const effectiveCustomerId = data.customerId !== undefined ? data.customerId : current.customerId;
        const effectiveTitle = data.title !== undefined ? data.title : current.title;
        const effectiveDescription = data.description !== undefined ? data.description : current.description;
        if (targetStatus !== 'draft' && (
          !String(effectiveCustomerId || '')
          || !String(effectiveTitle || '').trim()
          || !String(effectiveDescription || '').trim()
        )) {
          throw new Error('Pflichtfelder fehlen: Kunde, Titel und Beschreibung sind vor dem Weiterführen erforderlich.');
        }
        const recurrence = data.recurrence as JobRecurrenceRule | null | undefined;
        const currentRecurrence = current.recurrence as JobRecurrence | undefined;
        if (recurrence !== undefined && currentRecurrence?.id && sameRecurrenceRule(recurrence, currentRecurrence)) {
          data.recurrence = currentRecurrence;
        }

        if (recurrence !== undefined && currentRecurrence?.id && !sameRecurrenceRule(recurrence, currentRecurrence)) {
          const seriesId = currentRecurrence.id;
          const series = state.jobs
            .filter((record) => (record.recurrence as JobRecurrence | undefined)?.id === seriesId)
            .sort((a, b) => (
              ((a.recurrence as JobRecurrence | undefined)?.occurrenceIndex || 0)
              - ((b.recurrence as JobRecurrence | undefined)?.occurrenceIndex || 0)
            ));

          if (series.some((record) => record.status === 'completed' || record.status === 'invoiced')) {
            throw new Error('Diese Kursserie enthält bereits abgeschlossene oder abgerechnete Termine und kann deshalb nicht mehr in ihrer Wiederholung geändert werden.');
          }

          const seriesIds = new Set(series.map((record) => record.id));
          if (recurrence === null) {
            const updated = { ...current, ...data, id, recurrence: undefined, updatedAt: isoDate() } as DemoRecord;
            state.jobs = state.jobs
              .filter((record) => !seriesIds.has(record.id) || record.id === id)
              .map((record) => record.id === id ? updated : record);
            saveState(state);
            return updated as unknown as T;
          }

          const occurrenceDates = getJobRecurrenceDates(recurrence);
          if (occurrenceDates.length === 0) throw new Error('Die Wiederholung erzeugt keine Einheiten.');

          const survivorCount = Math.min(series.length, occurrenceDates.length);
          const survivors = series.slice(0, survivorCount);
          const currentSeriesRow = series.find((record) => record.id === id);
          if (currentSeriesRow && !survivors.some((record) => record.id === id)) {
            survivors[survivors.length - 1] = currentSeriesRow;
          }

          const updatedCurrent = { ...current, ...data, id, updatedAt: isoDate() } as DemoRecord;
          const survivorIds = new Set(survivors.map((record) => record.id));
          const updatedSeries = survivors.map((record, occurrenceIndex) => ({
            ...(record.id === id ? updatedCurrent : record),
            date: occurrenceDates[occurrenceIndex],
            recurrence: {
              ...recurrence,
              id: seriesId,
              occurrenceIndex: occurrenceIndex + 1,
              totalOccurrences: occurrenceDates.length,
            },
            updatedAt: isoDate(),
          })) as DemoRecord[];
          const extraRecords = occurrenceDates.slice(survivors.length).map((occurrenceDate, occurrenceOffset) => ({
            ...updatedCurrent,
            id: generateUUID(),
            jobNumber: `AB-${new Date().getFullYear()}-${String(state.jobs.length + occurrenceOffset + 1).padStart(3, '0')}`,
            date: occurrenceDate,
            recurrence: {
              ...recurrence,
              id: seriesId,
              occurrenceIndex: survivors.length + occurrenceOffset + 1,
              totalOccurrences: occurrenceDates.length,
            },
            createdAt: isoDate(),
            updatedAt: isoDate(),
          })) as DemoRecord[];

          const updatedSeriesById = new Map(updatedSeries.map((record) => [record.id, record]));
          state.jobs = state.jobs
            .filter((record) => !seriesIds.has(record.id) || survivorIds.has(record.id))
            .map((record) => updatedSeriesById.get(record.id) || record);
          state.jobs.push(...extraRecords);
          saveState(state);
          return (updatedSeriesById.get(id) || updatedCurrent) as unknown as T;
        }

        if (recurrence && !current.recurrence) {
          const occurrenceDates = getJobRecurrenceDates(recurrence);
          if (occurrenceDates.length === 0) throw new Error('Die Wiederholung erzeugt keine Einheiten.');
          const recurrenceId = generateUUID();
          const records = occurrenceDates.map((occurrenceDate, occurrenceIndex) => ({
            ...current,
            ...data,
            id: occurrenceIndex === 0 ? id : generateUUID(),
            jobNumber: occurrenceIndex === 0
              ? current.jobNumber
              : `AB-${new Date().getFullYear()}-${String(state.jobs.length + occurrenceIndex).padStart(3, '0')}`,
            date: occurrenceDate,
            recurrence: { ...recurrence, id: recurrenceId, occurrenceIndex: occurrenceIndex + 1, totalOccurrences: occurrenceDates.length },
            createdAt: current.createdAt || isoDate(),
            updatedAt: isoDate(),
          })) as DemoRecord[];
          items[index] = records[0];
          items.push(...records.slice(1));
          saveState(state);
          return records[0] as unknown as T;
        }
      }
      if (key === 'invoices') {
        if (index < 0) throw new Error('Rechnung nicht gefunden.');
        protectDemoInvoice(items[index], data);
        protectDemoCreditNoteStatus(items[index], data);
      }
      const moneyUpdate = (key === 'invoices' || key === 'quotes') && index >= 0
        ? demoMoneyUpdate(items[index], data, key === 'quotes' ? 'quote' : 'invoice') : {};
      if (key === 'invoices' && index >= 0 && data.status === 'paid' && items[index].status !== 'paid') {
        const booked = state.euerEntries
          .filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === id && entry.status !== 'voided')
          .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
        const targetTotal = Number((moneyUpdate as Partial<DemoRecord>).total ?? items[index].total ?? 0);
        if (booked < targetTotal - 0.005) {
          throw new Error('Bitte den Zahlungseingang an der Rechnung erfassen. Der Status wird nach vollständiger Zahlung automatisch gesetzt.');
        }
      }
      const previous = index >= 0 ? { ...items[index] } : null;
      const updated: DemoRecord = { ...(items[index] || { id }),
        ...(key === 'invoices' || key === 'quotes' ? withoutDerivedMoneyFields(data) : data),
        ...moneyUpdate, id, updatedAt: isoDate() };
      if (key === 'invoices' && items[index]?.status === 'draft'
          && (invoiceContentFields.some(field => data[field] !== undefined) || !items[index].documentSnapshot)) captureDemoInvoice(state, updated);
      if (index >= 0) items[index] = updated; else items.push(updated);
      if (key === 'invoices' && state.euerEntries.some(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === id && entry.status !== 'voided')) {
        syncDemoInvoicePaymentStatus(state, id);
      }
      if (key === 'invoices') recordInvoiceHistory(state, updated, previous ? 'updated' : 'created', previous, updated);
      saveState(state);
      return (key === 'invoices' ? withDemoPaymentState(state, updated) : updated) as unknown as T;
    }
    if (method === 'DELETE') {
      if (key === 'jobs' && index >= 0) {
        const deleteProblem = jobDeleteProblem(String(items[index].status ?? ''));
        if (deleteProblem) throw new DemoApiError(deleteProblem.error, deleteProblem.status, 'JOB_INVOICED');
      }
      if (key === 'jobs' && index >= 0) releaseQuotesOfJobs(state, [String(items[index].id)]);
      if (key === 'quotes' && (items[index]?.status !== 'draft' || items[index]?.convertedToInvoiceId)) throw new Error('Nur unabhängige Angebotsentwürfe können gelöscht werden.');
      if (key === 'invoices' && (
        items[index]?.status !== 'draft'
        || items[index]?.recurringInvoiceId
        || items[index]?.sourceQuoteId
        || state.quotes.some(quote => quote.convertedToInvoiceId === id)
      )) throw new Error('Nur unabhängige Entwürfe ohne Dokumentquelle können gelöscht werden.');
      if (key === 'invoices' && Array.isArray(items[index]?.sourceJobIds)) {
        state.jobs.forEach(job => {
          if (((items[index]?.sourceJobIds as string[]) || []).includes(job.id) && job.status === 'invoiced') {
            job.status = 'completed';
            job.updatedAt = isoDate();
          }
        });
      }
      if (key === 'invoices' && index >= 0) {
        recordInvoiceHistory(state, items[index], 'deleted', { ...items[index] }, null);
      }
      const remainingItems = items.filter(itemRecord => itemRecord.id !== id);
      state[key] = remainingItems as DemoState[typeof key];
      saveState(state);
      return undefined as T;
    }
  }
  if (resource === 'jobs' && method === 'DELETE') {
    const ids = Array.isArray(data.ids) ? data.ids as string[] : [];
    const bulkProblem = jobBulkDeleteProblem(state.jobs.filter(job => ids.includes(job.id)).map(job => ({ id: job.id, status: String(job.status ?? '') })));
    if (bulkProblem) throw new DemoApiError(bulkProblem.error, bulkProblem.status, 'JOB_INVOICED');
    const deletedIds = state.jobs.filter(job => ids.includes(job.id)).map(job => job.id);
    releaseQuotesOfJobs(state, deletedIds.map(String));
    state.jobs = state.jobs.filter(job => !ids.includes(job.id));
    saveState(state);
    return {
      message: `${deletedIds.length} Aufträge erfolgreich gelöscht.`,
      deletedIds,
    } as unknown as T;
  }
  return {} as T;
}

export function resetDemoData() {
  localStorage.removeItem(getDemoDataStorageKey());
  demoDataStale = false;
}

export function resetDemoWorkspaceData(options: WorkspaceResetOptions = { companyProfile: true, takeover: true }) {
  const previous = readState();
  const state = createInitialState();
  state.customers = [];
  state.invoices = [];
  state.recurringInvoices = [];
  state.quotes = [];
  state.jobs = [];
  if (!options.companyProfile) {
    state.hourlyRates = previous.hourlyRates;
    state.materialTemplates = previous.materialTemplates;
  }
  state.yearlyInvoiceStartNumbers = options.companyProfile ? [] : (previous.yearlyInvoiceStartNumbers || []);
  state.calendarEvents = [];
  state.workLocationDays = [];
  state.euerEntries = [];
  state.euerForecasts = [];
  state.euerAllowanceSeries = [];
  state.incomeTaxItems = [];
  state.euerEntryHistory = [];
  state.extensions = options.companyProfile
    ? (state.extensions || []).map(extension => extension.id === 'taxes' ? { ...extension, enabled: false, acceptedAt: null } : extension)
    : previous.extensions || state.extensions;
  state.taxProfiles = options.companyProfile ? [] : previous.taxProfiles || [];
  state.recurringExpenses = [];
  state.recurringExpenseRuns = [];
  state.levyPayments = [];
  state.vatPayments = [];
  state.financeSeedVersion = DEMO_FINANCE_SEED_VERSION;
  state.invoiceHistory = [];
  state.fixedAssets = [];
  state.receipts = [];
  state.incomingEInvoices = [];
  state.importRuns = [];
  state.invoiceOriginals = {};
  state.company = options.companyProfile
    ? {
      ...state.company,
      name: 'Demo Workspace', address: '', city: '', postalCode: '', country: 'Deutschland',
      email: '', phone: '', website: '', taxId: '', bankAccount: '', bic: '',
      importCutoverDate: options.takeover ? null : (previous.company.importCutoverDate || null),
    }
    // Firmendaten bleiben; nur der Stichtag gehört zum Umzug.
    : { ...previous.company, ...(options.takeover ? { importCutoverDate: null } : {}) };
  state.workspaceSetup = options.companyProfile
    ? {
      id: 'workspace-setup',
      currentStep: 1, completedAt: null,
      migrationChoice: options.takeover ? 'undecided' : (previous.workspaceSetup?.migrationChoice || 'undecided'),
      setupRequired: true,
      createdAt: isoDate(), updatedAt: isoDate(),
    }
    : {
      ...(previous.workspaceSetup || { id: 'workspace-setup', currentStep: 1, completedAt: null, setupRequired: true, createdAt: isoDate() }),
      ...(options.takeover ? { migrationChoice: 'undecided' } : {}),
      updatedAt: isoDate(),
    };
  localStorage.setItem(getDemoDataStorageKey(), JSON.stringify(state));
  localStorage.removeItem(DEMO_NOTIFICATIONS_STORAGE_KEY);
  // Der Umzugsstatus liegt in der Browser-Sitzung und muss beim Zurücksetzen
  // mitgehen, sonst bliebe der einmalige Start verbraucht.
  if (options.takeover && typeof sessionStorage !== 'undefined') {
    sessionStorage.removeItem(demoTakeoverStorageKey());
    sessionStorage.removeItem(demoTakeoverCategoriesKey());
  }
  demoDataStale = false;
}

export function deleteDemoWorkspaceData(workspaceId: string) {
  localStorage.removeItem(workspaceId === DEMO_DEFAULT_WORKSPACE_ID ? STORAGE_KEY : `${STORAGE_KEY}:${workspaceId}`);
  localStorage.removeItem(`${DEMO_TAKEOVER_STORAGE_KEY}:${workspaceId}`);
  localStorage.removeItem(`${DASHBOARD_PREFERENCES_STORAGE_KEY}:${workspaceId}:demo-user`);
  if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(`${DEMO_TAKEOVER_STORAGE_KEY}:${workspaceId}`);
}

export function seedDemoData(profile: TerminologyProfile = 'customers') {
  localStorage.setItem(getDemoDataStorageKey(), JSON.stringify(createInitialState(profile)));
  demoDataStale = false;
}
