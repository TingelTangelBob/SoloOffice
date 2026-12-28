import { documentRequestBody } from '../utils/documentPayload';
import { Customer, Invoice, IncomeSource, InvoicePaymentPayload, InvoicePaymentResult, InvoiceBulkPayment, InvoiceBulkPaymentResult, CreditNote, CreditNotePayload, Quote, Company, JobEntry, CalendarEvent, WorkLocationDay, WorkLocationDayType, MaterialTemplate, HourlyRate, YearlyInvoiceStartNumber, InvoiceJournalResponse, ReportingStatistics, ReminderEligibility, RecurringInvoice, RecurringInvoicePayload, RecurringInvoiceRun, EuerEntry, EuerEntryPayload, EuerEntryHistory, InvoiceHistoryEntry, FixedAsset, FixedAssetPayload, Receipt, ReceiptPayload, ReceiptUpdatePayload, ReceiptInvoicePayload, IncomingEInvoice, ImportResource, ImportResponse, ImportOptions, ImportRun, ImportCenterSettings, InvoiceOriginalDocument, AuthResponse, RegistrationPayload, RegistrationResponse, WorkspaceSummary, WorkspaceCapacity, WorkspaceMember, WorkspaceInvitation, SupportStatus, AccountStatus, AuthConfig, SignupConfig, SignupStartPayload, SignupVerifyResult, SignupStatusResult, AccountOverview, AccountBillingProfile, AccountPlan, AccountPayment, SupportTicket, SupportTicketDetail, SupportTicketCategory, NotificationSettings, NotificationSettingsPayload, NotificationPreview, WorkspaceSetup, WorkspaceMigrationChoice, WorkspaceResetOptions, TakeoverStatus, TakeoverScanPayload, TakeoverScanResult, ImportedInvoiceCoursesResponse } from '../types';
import logger from '../utils/logger';
import { demoRequest, getDemoActiveWorkspaceId, isDemoMode } from './demoApi';
import type { DashboardPreferences } from '../utils/dashboardPreferences';
import type { ReminderClaim } from '../../backend/shared/reminderClaim.js';
import { sessionWriteBoundary } from '../utils/sessionWriteBoundary';
import { toJobDayValue } from '../utils/invoicePeriod';
import type { PaymentProviderImportRequest, PaymentProviderImportResponse } from '../types/paymentProviderImport';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const prefix = `${name}=`;
  return document.cookie.split('; ').find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
}

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export class ApiResponseError extends Error {
  constructor(message: string, public readonly status: number, public readonly requestId?: string, public readonly code?: string, public readonly field?: string) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

/** Wird ausgelöst, sobald das Backend einen Schreibzugriff wegen Sperre abweist. */
export const WORKSPACE_SUSPENDED_EVENT = 'solooffice-workspace-suspended';

async function responseError(response: Response, fallback: string): Promise<ApiResponseError> {
  const payload = await response.json().catch(() => ({})) as { error?: unknown; message?: unknown; requestId?: unknown; code?: unknown; field?: unknown };
  const baseMessage = typeof payload.error === 'string'
    ? payload.error
    : typeof payload.message === 'string'
      ? payload.message
      : fallback;
  const requestId = response.headers.get('X-Request-ID')
    || (typeof payload.requestId === 'string' ? payload.requestId : undefined);
  const message = response.status >= 500 && requestId
    ? `${baseMessage} (Referenz: ${requestId})`
    : baseMessage;
  const code = typeof payload.code === 'string' ? payload.code : undefined;
  // Die Sperre kommt aus dem Control Plane und ist beim Laden der Sitzung
  // vielleicht noch nicht bekannt gewesen: Oberfläche sofort informieren,
  // statt bis zum nächsten Neuladen nur die Fehlermeldung zu zeigen.
  if (code === 'WORKSPACE_SUSPENDED' && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(WORKSPACE_SUSPENDED_EVENT));
  }
  return new ApiResponseError(message, response.status, requestId || undefined, code, typeof payload.field === 'string' ? payload.field : undefined);
}

// ============================================================================
// Helper Types
// ============================================================================

interface ApiRequestOptions extends RequestInit {
  skipErrorLogging?: boolean;
  allowPartialStatus?: boolean;
}

export interface EmailDeliveryResult {
  success: boolean;
  message: string;
  simulated?: boolean;
  messageId?: string;
  copyRecipient?: string;
  copyAccepted?: boolean;
  warning?: string;
}

interface EmailAttachment {
  name: string;
  content: string;
  contentType: string;
}

interface BackupInfo {
  filename: string;
  timestamp: string;
  size: number;
  tableCount: number;
  totalRecords: number;
  created: string;
}

// ============================================================================
// API Service Class
// ============================================================================

/** Ein Auftragstag ist ein Kalendertag: als YYYY-MM-DD senden, nie als UTC-Zeitstempel. */
function withJobDay<T extends { date?: unknown }>(job: T): T {
  if (job.date == null) return job;
  const day = toJobDayValue(job.date as Date | string);
  return day ? { ...job, date: day } : job;
}

class ApiService {
  private readonly baseUrl: string;

  constructor(baseUrl: string = API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  // --------------------------------------------------------------------------
  // Core Request Method
  // --------------------------------------------------------------------------

  private async request<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
    const requestSessionScope = sessionWriteBoundary.capture();
    if (isDemoMode) {
      return demoRequest<T>(endpoint, options);
    }

    const url = `${this.baseUrl}${endpoint}`;
    const method = options.method || 'GET';
    const { skipErrorLogging, allowPartialStatus, ...fetchOptions } = options;
    
    const config: RequestInit = {
      ...fetchOptions,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(readCookie('solooffice_csrf') ? { 'X-CSRF-Token': readCookie('solooffice_csrf') as string } : {}),
        ...fetchOptions.headers,
      },
    };

    try {
      const response = await fetch(url, config);

      if (!response.ok && !(allowPartialStatus && response.status === 207)) {
        if (response.status === 401 && typeof window !== 'undefined' && sessionWriteBoundary.isCurrent(requestSessionScope)) {
          window.dispatchEvent(new Event('solooffice-auth-expired'));
        }
        throw await responseError(response, `HTTP error! status: ${response.status}`);
      }

      if (response.status === 204) return undefined as T;
      return response.json();
    } catch (error) {
      if (!skipErrorLogging) {
        logger.api(method, url, error instanceof ApiResponseError ? error.status : undefined, undefined, error as Error);
      }
      throw error;
    }
  }

  // --------------------------------------------------------------------------
  // Identity and workspace API
  // --------------------------------------------------------------------------

  /** Erweiterungen nutzen denselben Auth-/CSRF-/Demo-Pfad. */
  async financeRequest<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(endpoint, options);
  }

  async getAuthSession(): Promise<AuthResponse> {
    return this.request<AuthResponse>('/auth/me', { skipErrorLogging: true });
  }

  async registerAccount(payload: RegistrationPayload): Promise<RegistrationResponse> {
    return this.request<RegistrationResponse>('/auth/register', { method: 'POST', body: JSON.stringify(payload) });
  }

  async loginAccount(payload: { email: string; password: string; workspaceId?: string }): Promise<AuthResponse> {
    return this.request<AuthResponse>('/auth/login', { method: 'POST', body: JSON.stringify(payload) });
  }

  async logoutAccount(): Promise<void> {
    await this.request('/auth/logout', { method: 'POST' });
  }

  async logoutAllSessions(): Promise<void> {
    await this.request('/auth/logout-all', { method: 'POST' });
  }

  async switchWorkspace(workspaceId: string): Promise<AuthResponse> {
    return this.request<AuthResponse>(`/auth/switch-workspace/${workspaceId}`, { method: 'POST' });
  }

  async updateProfile(payload: { firstName: string; lastName: string }): Promise<{ user: AuthResponse['user'] }> {
    return this.request('/auth/profile', { method: 'PATCH', body: JSON.stringify(payload) });
  }

  async changePassword(payload: { currentPassword: string; password: string }): Promise<void> {
    await this.request('/auth/change-password', { method: 'POST', body: JSON.stringify(payload) });
  }

  async deleteAccount(currentPassword: string): Promise<void> {
    await this.request('/auth/account', { method: 'DELETE', body: JSON.stringify({ currentPassword }) });
  }

  async requestPasswordReset(email: string): Promise<{ message: string }> {
    return this.request<{ message: string }>('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
  }

  async resetPassword(payload: { token: string; password: string }): Promise<{ message: string }> {
    return this.request<{ message: string }>('/auth/reset-password', { method: 'POST', body: JSON.stringify(payload) });
  }

  async verifyEmail(token: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(`/auth/verify-email?token=${encodeURIComponent(token)}`);
  }

  async acceptInvitation(payload: { token: string; email: string; password: string; firstName?: string; lastName?: string }): Promise<AuthResponse> {
    return this.request<AuthResponse>('/auth/accept-invitation', { method: 'POST', body: JSON.stringify(payload) });
  }

  async getWorkspaces(): Promise<WorkspaceSummary[]> {
    return this.request<WorkspaceSummary[]>('/workspaces');
  }

  // --------------------------------------------------------------------------
  // Support-Tickets (in der Fachapp, beantwortet im BP-Dashboard) und E-Mail-Benachrichtigungen
  // --------------------------------------------------------------------------

  async getSupportStatus(): Promise<SupportStatus> {
    return this.request<SupportStatus>('/support/status', { skipErrorLogging: true });
  }

  // Öffentliche Registrierung (über das Control Plane, ohne Sitzung)
  async getAuthConfig(): Promise<AuthConfig> {
    if (isDemoMode) return { signupAvailable: false };
    return this.request<AuthConfig>('/auth/config', { skipErrorLogging: true });
  }

  async getSignupConfig(): Promise<SignupConfig> {
    return this.request<SignupConfig>('/signup/config', { skipErrorLogging: true });
  }

  async startSignup(payload: SignupStartPayload): Promise<{ ok: boolean; message: string }> {
    return this.request('/signup/start', { method: 'POST', body: JSON.stringify(payload), skipErrorLogging: true });
  }

  async resendSignup(email: string): Promise<{ ok: boolean; message: string }> {
    return this.request('/signup/resend', { method: 'POST', body: JSON.stringify({ email }), skipErrorLogging: true });
  }

  async verifySignup(token: string): Promise<SignupVerifyResult> {
    return this.request<SignupVerifyResult>('/signup/verify', { method: 'POST', body: JSON.stringify({ token }), skipErrorLogging: true });
  }

  /** Das Fortsetzungs-Token geht im Header, nicht in der Adresse (kein Eintrag in Zugriffsprotokollen). */
  async getSignupStatus(token: string): Promise<SignupStatusResult> {
    return this.request<SignupStatusResult>('/signup/status', { headers: { 'X-Signup-Token': token }, skipErrorLogging: true });
  }

  /** Zahlung nach Abbruch fortsetzen: liefert eine frische Checkout-Adresse. */
  async resumeSignupCheckout(token: string): Promise<SignupStatusResult> {
    return this.request<SignupStatusResult>('/signup/resume-checkout', { method: 'POST', body: JSON.stringify({ token }), skipErrorLogging: true });
  }

  // Tarif und Abrechnung (über das Control Plane, nur Eigentümer)
  async getAccountStatus(): Promise<AccountStatus> {
    return this.request<AccountStatus>('/account/status', { skipErrorLogging: true });
  }

  async getAccountOverview(): Promise<AccountOverview> {
    return this.request<AccountOverview>('/account');
  }

  async saveAccountBillingProfile(profile: AccountBillingProfile): Promise<AccountBillingProfile> {
    const response = await this.request<{ billingProfile: AccountBillingProfile }>('/account/billing-profile', { method: 'PUT', body: JSON.stringify(profile) });
    return response.billingProfile;
  }

  async getAccountPlans(): Promise<AccountPlan[]> {
    const response = await this.request<{ plans: AccountPlan[] }>('/account/plans');
    return response.plans;
  }

  async startAccountCheckout(planId: string): Promise<{ url: string }> {
    return this.request<{ url: string }>('/account/checkout', { method: 'POST', body: JSON.stringify({ planId }) });
  }

  /** `effectiveAt` ist gesetzt, wenn der Wechsel erst zum nächsten Zeitraum gilt. */
  async changeAccountPlan(planId: string): Promise<{ planId: string; effectiveAt?: string | null }> {
    return this.request<{ planId: string; effectiveAt?: string | null }>('/account/plan', { method: 'POST', body: JSON.stringify({ planId }) });
  }

  /** Zusatzfunktion zum laufenden Tarif buchen. */
  async bookExtension(id: string): Promise<{ extensionId: string }> {
    return this.request<{ extensionId: string }>(`/account/extensions/${encodeURIComponent(id)}`, { method: 'POST', body: '{}' });
  }

  /** Kündigung zum Ende des bezahlten Zeitraums (`endsAt`). */
  async cancelExtension(id: string): Promise<{ extensionId: string; endsAt: string | null }> {
    return this.request<{ extensionId: string; endsAt: string | null }>(`/account/extensions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async createReferralLink(): Promise<{ url: string; createdAt: string | null }> {
    return this.request<{ url: string; createdAt: string | null }>('/account/referrals', { method: 'POST', body: '{}' });
  }

  async openAccountPortal(): Promise<{ url: string }> {
    return this.request<{ url: string }>('/account/portal', { method: 'POST', body: '{}' });
  }

  async getAccountBillingHistory(): Promise<AccountPayment[]> {
    const response = await this.request<{ payments: AccountPayment[] }>('/account/billing-history');
    return response.payments;
  }

  async getSupportTickets(): Promise<SupportTicket[]> {
    const response = await this.request<{ tickets: SupportTicket[] }>('/support/tickets');
    return response.tickets;
  }

  async getSupportTicket(id: string): Promise<SupportTicketDetail> {
    return this.request<SupportTicketDetail>(`/support/tickets/${encodeURIComponent(id)}`);
  }

  async createSupportTicket(payload: { subject: string; body: string; category: SupportTicketCategory; page?: string }): Promise<SupportTicketDetail> {
    return this.request<SupportTicketDetail>('/support/tickets', { method: 'POST', body: JSON.stringify(payload) });
  }

  async replySupportTicket(id: string, body: string): Promise<SupportTicketDetail> {
    return this.request<SupportTicketDetail>(`/support/tickets/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ body }) });
  }

  async getNotificationSettings(): Promise<{ settings: NotificationSettings; email: string }> {
    return this.request<{ settings: NotificationSettings; email: string }>('/notification-settings');
  }

  async getMotionPreference(): Promise<boolean> {
    const result = await this.request<{ animationsEnabled: boolean }>('/user-preferences/motion');
    return result.animationsEnabled;
  }

  async updateMotionPreference(animationsEnabled: boolean): Promise<void> {
    await this.request('/user-preferences/motion', { method: 'PUT', body: JSON.stringify({ animationsEnabled }) });
  }

  async getDashboardPreferences(): Promise<DashboardPreferences> {
    const result = await this.request<{ preferences: DashboardPreferences }>('/user-preferences/dashboard');
    return result.preferences;
  }

  async updateDashboardPreferences(preferences: DashboardPreferences): Promise<DashboardPreferences> {
    const result = await this.request<{ preferences: DashboardPreferences }>('/user-preferences/dashboard', {
      method: 'PUT', body: JSON.stringify({ preferences }),
    });
    return result.preferences;
  }

  async updateNotificationSettings(payload: NotificationSettingsPayload): Promise<{ settings: NotificationSettings; email: string }> {
    return this.request<{ settings: NotificationSettings; email: string }>('/notification-settings', { method: 'PUT', body: JSON.stringify(payload) });
  }

  async getNotificationPreview(): Promise<NotificationPreview> {
    return this.request<NotificationPreview>('/notification-settings/preview');
  }

  async sendNotificationDigestNow(): Promise<{ sent: boolean; message: string }> {
    return this.request<{ sent: boolean; message: string }>('/notification-settings/send-now', { method: 'POST' });
  }

  async createWorkspace(name: string): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>('/workspaces', { method: 'POST', body: JSON.stringify({ name }) });
  }

  async getWorkspaceCapacity(): Promise<WorkspaceCapacity> {
    return this.request<WorkspaceCapacity>('/workspaces/limits');
  }

  async sendTelemetry(events: Array<{ name: string; occurredAt: string; props?: { count?: number } }>): Promise<void> {
    await this.request('/telemetry', {
      method: 'POST',
      body: JSON.stringify({ events }),
      skipErrorLogging: true,
    });
  }

  async updateWorkspace(workspaceId: string, name: string): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>(`/workspaces/${workspaceId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
  }

  async resetWorkspace(workspaceId: string, payload: { currentPassword: string; workspaceName: string; resetOptions: WorkspaceResetOptions }): Promise<void> {
    await this.request(`/workspaces/${workspaceId}/reset`, { method: 'POST', body: JSON.stringify(payload) });
  }

  async deleteWorkspace(workspaceId: string, payload: { currentPassword: string; workspaceName: string; deleteAccount?: boolean }): Promise<{ signedOut: boolean; workspace: WorkspaceSummary | null; workspaces: WorkspaceSummary[] }> {
    return this.request(`/workspaces/${workspaceId}`, { method: 'DELETE', body: JSON.stringify(payload) });
  }

  async getWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    return this.request<WorkspaceMember[]>(`/workspaces/${workspaceId}/members`);
  }

  async updateWorkspaceMember(workspaceId: string, userId: string, role: WorkspaceMember['role']): Promise<WorkspaceMember> {
    return this.request<WorkspaceMember>(`/workspaces/${workspaceId}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) });
  }

  async removeWorkspaceMember(workspaceId: string, userId: string): Promise<void> {
    await this.request(`/workspaces/${workspaceId}/members/${userId}`, { method: 'DELETE' });
  }

  async getWorkspaceInvitations(workspaceId: string): Promise<WorkspaceInvitation[]> {
    return this.request<WorkspaceInvitation[]>(`/workspaces/${workspaceId}/invitations`);
  }

  async revokeWorkspaceInvitation(workspaceId: string, invitationId: string): Promise<void> {
    await this.request(`/workspaces/${workspaceId}/invitations/${invitationId}`, { method: 'DELETE' });
  }

  async createWorkspaceInvitation(workspaceId: string, email: string, role: WorkspaceInvitation['role'] = 'member'): Promise<WorkspaceInvitation> {
    return this.request<WorkspaceInvitation>(`/workspaces/${workspaceId}/invitations`, { method: 'POST', body: JSON.stringify({ email, role }) });
  }

  // Helper for file downloads
  private async downloadFile(url: string, filename: string): Promise<void> {
    const response = await fetch(url, { credentials: 'include' });
    
    if (!response.ok) {
      throw await responseError(response, `Fehler beim Download: ${filename}`);
    }
    
    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(downloadUrl);
  }

  // --------------------------------------------------------------------------
  // Customer API
  // --------------------------------------------------------------------------

  async getCustomers(includeArchived = false): Promise<Customer[]> {
    return this.request<Customer[]>(includeArchived ? '/customers?includeArchived=true' : '/customers');
  }

  async getCustomer(id: string): Promise<Customer> {
    return this.request<Customer>(`/customers/${id}`);
  }

  async createCustomer(customer: Omit<Customer, 'id' | 'customerNumber' | 'createdAt'>): Promise<Customer> {
    return this.request<Customer>('/customers', {
      method: 'POST',
      body: JSON.stringify(customer),
    });
  }

  async updateCustomer(id: string, customer: Partial<Customer>): Promise<Customer> {
    return this.request<Customer>(`/customers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(customer),
    });
  }

  async deleteCustomer(id: string): Promise<void> {
    await this.request(`/customers/${id}`, { method: 'DELETE' });
  }

  async archiveCustomer(id: string): Promise<{ id: string; isActive: boolean }> {
    return this.request<{ id: string; isActive: boolean }>(`/customers/${id}/archive`, { method: 'POST' });
  }

  async restoreCustomer(id: string): Promise<{ id: string; isActive: boolean }> {
    return this.request<{ id: string; isActive: boolean }>(`/customers/${id}/restore`, { method: 'POST' });
  }

  // Customer Email Methods
  async addCustomerEmail(customerId: string, email: string, label?: string): Promise<{ id: string; email: string; label?: string; isActive: boolean }> {
    return this.request(`/customers/${customerId}/emails`, {
      method: 'POST',
      body: JSON.stringify({ email, label }),
    });
  }

  async updateCustomerEmail(customerId: string, emailId: string, email: string, label?: string): Promise<{ id: string; email: string; label?: string; isActive: boolean }> {
    return this.request(`/customers/${customerId}/emails/${emailId}`, {
      method: 'PUT',
      body: JSON.stringify({ email, label }),
    });
  }

  async deleteCustomerEmail(customerId: string, emailId: string): Promise<void> {
    await this.request(`/customers/${customerId}/emails/${emailId}`, { method: 'DELETE' });
  }

  // Customer Hourly Rates
  async getCustomerHourlyRates(customerId: string): Promise<HourlyRate[]> {
    return this.request<HourlyRate[]>(`/customers/${customerId}/hourly-rates`);
  }

  async createCustomerHourlyRate(customerId: string, rateData: Omit<HourlyRate, 'id' | 'createdAt' | 'updatedAt'>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/customers/${customerId}/hourly-rates`, {
      method: 'POST',
      body: JSON.stringify(rateData),
    });
  }

  async updateCustomerHourlyRate(customerId: string, rateId: string, rateData: Partial<HourlyRate>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/customers/${customerId}/hourly-rates/${rateId}`, {
      method: 'PUT',
      body: JSON.stringify(rateData),
    });
  }

  async deleteCustomerHourlyRate(customerId: string, rateId: string): Promise<void> {
    await this.request(`/customers/${customerId}/hourly-rates/${rateId}`, { method: 'DELETE' });
  }

  // Customer Materials
  async getCustomerMaterials(customerId: string): Promise<MaterialTemplate[]> {
    return this.request<MaterialTemplate[]>(`/customers/${customerId}/materials`);
  }

  async createCustomerMaterial(customerId: string, materialData: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/customers/${customerId}/materials`, {
      method: 'POST',
      body: JSON.stringify(materialData),
    });
  }

  async updateCustomerMaterial(customerId: string, materialId: string, materialData: Partial<MaterialTemplate>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/customers/${customerId}/materials/${materialId}`, {
      method: 'PUT',
      body: JSON.stringify(materialData),
    });
  }

  async deleteCustomerMaterial(customerId: string, materialId: string): Promise<void> {
    await this.request(`/customers/${customerId}/materials/${materialId}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Invoice API
  // --------------------------------------------------------------------------

  async getInvoices(): Promise<Invoice[]> {
    return this.request<Invoice[]>('/invoices');
  }

  async getInvoice(id: string): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`);
  }

  async createInvoice(invoice: Omit<Invoice, 'id' | 'createdAt'>): Promise<Invoice> {
    return this.request<Invoice>('/invoices', {
      method: 'POST',
      body: documentRequestBody(invoice),
    });
  }

  async createInvoiceFromJobs(invoice: Omit<Invoice, 'id' | 'createdAt' | 'issueDate' | 'dueDate' | 'serviceDate'> & { issueDate: Date | string; dueDate: Date | string; serviceDate?: Date | string | null }, jobIds: string[]): Promise<Invoice> {
    return this.request<Invoice>('/invoices/from-jobs', {
      method: 'POST',
      body: documentRequestBody({ ...invoice, sourceJobIds: jobIds }),
    });
  }

  async updateInvoice(id: string, invoice: Partial<Invoice>): Promise<Invoice> {
    return this.request<Invoice>(`/invoices/${id}`, {
      method: 'PUT',
      body: documentRequestBody(invoice),
    });
  }

  async updateInvoiceStatuses(ids: string[], status: Invoice['status']): Promise<{ updatedIds: string[]; failedIds: string[]; failures: Array<{ ids: string[]; message: string }>; partial: boolean; updatedAt: string | null }> {
    return this.request<{ updatedIds: string[]; failedIds: string[]; failures: Array<{ ids: string[]; message: string }>; partial: boolean; updatedAt: string | null }>('/invoices/bulk-status', {
      method: 'PATCH',
      body: JSON.stringify({ ids, status }),
      allowPartialStatus: true,
    });
  }

  async recordInvoicePayment(id: string, payment: InvoicePaymentPayload): Promise<InvoicePaymentResult> {
    return this.request<InvoicePaymentResult>(`/invoices/${id}/payments`, {
      method: 'POST',
      body: JSON.stringify(payment),
    });
  }

  async recordInvoicePayments(payments: InvoiceBulkPayment[]): Promise<InvoiceBulkPaymentResult> {
    return this.request<InvoiceBulkPaymentResult>('/invoices/bulk-payments', {
      method: 'POST',
      body: JSON.stringify({ payments }),
    });
  }

  async deleteInvoice(id: string): Promise<void> {
    await this.request(`/invoices/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Recurring invoices and credit notes
  // --------------------------------------------------------------------------

  async getRecurringInvoices(): Promise<RecurringInvoice[]> {
    return this.request<RecurringInvoice[]>('/recurring-invoices');
  }

  async createRecurringInvoice(payload: RecurringInvoicePayload): Promise<RecurringInvoice> {
    return this.request<RecurringInvoice>('/recurring-invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateRecurringInvoice(id: string, payload: Partial<RecurringInvoicePayload>): Promise<RecurringInvoice> {
    return this.request<RecurringInvoice>(`/recurring-invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteRecurringInvoice(id: string): Promise<void> {
    await this.request(`/recurring-invoices/${id}`, { method: 'DELETE' });
  }

  async generateRecurringInvoice(id: string, scheduledDate?: string): Promise<Invoice> {
    return this.request<Invoice>(`/recurring-invoices/${id}/generate`, {
      method: 'POST',
      body: JSON.stringify(scheduledDate ? { scheduledDate } : {}),
    });
  }

  async getRecurringInvoiceRuns(id: string): Promise<RecurringInvoiceRun[]> {
    const runs = await this.request<Array<{
      id: string;
      status: 'success' | 'failure';
      scheduledDate: string;
      generatedInvoiceId?: string;
      invoiceNumber?: string;
      error?: string;
      createdAt: string;
    }>>(`/recurring-invoices/${id}/runs`);
    return runs.map(run => ({
      id: run.id,
      recurringInvoiceId: id,
      invoiceId: run.generatedInvoiceId,
      invoiceNumber: run.invoiceNumber,
      scheduledDate: new Date(run.scheduledDate),
      status: run.status,
      errorMessage: run.error,
      createdAt: new Date(run.createdAt),
    }));
  }

  async getCreditNotes(): Promise<CreditNote[]> {
    return this.request<CreditNote[]>('/credit-notes');
  }

  async createCreditNote(payload: CreditNotePayload): Promise<CreditNote> {
    return this.request<CreditNote>('/credit-notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCreditNote(id: string, payload: Partial<CreditNotePayload> & { status?: Invoice['status'] }): Promise<CreditNote> {
    return this.request<CreditNote>(`/credit-notes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteCreditNote(id: string): Promise<void> {
    await this.request(`/credit-notes/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Quote API
  // --------------------------------------------------------------------------

  async getQuotes(): Promise<Quote[]> {
    return this.request<Quote[]>('/quotes');
  }

  async getQuote(id: string): Promise<Quote> {
    return this.request<Quote>(`/quotes/${id}`);
  }

  async createQuote(quote: Omit<Quote, 'id' | 'createdAt'>): Promise<Quote> {
    return this.request<Quote>('/quotes', {
      method: 'POST',
      body: documentRequestBody(quote),
    });
  }

  async updateQuote(id: string, quote: Partial<Quote>): Promise<Quote> {
    return this.request<Quote>(`/quotes/${id}`, {
      method: 'PUT',
      body: documentRequestBody(quote),
    });
  }

  async deleteQuote(id: string): Promise<void> {
    await this.request(`/quotes/${id}`, { method: 'DELETE' });
  }

  async convertQuoteToJob(id: string): Promise<{ job: JobEntry; quote: Quote }> {
    return this.request<{ job: JobEntry; quote: Quote }>(`/quotes/${id}/convert-to-job`, { method: 'POST' });
  }

  async convertQuoteToInvoice(id: string): Promise<Invoice> {
    return this.request<Invoice>(`/quotes/${id}/convert-to-invoice`, { method: 'POST' });
  }

  async sendQuoteEmail(
    quoteId: string,
    customerEmails: string[],
    customText?: string,
    attachments?: EmailAttachment[],
    pdfBuffer?: string
  ): Promise<EmailDeliveryResult> {
    return this.request(`/quotes/${quoteId}/send-email`, {
      method: 'POST',
      body: JSON.stringify({
        customerEmails,
        customText,
        attachments: attachments || [],
        pdfBuffer,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Company API
  // --------------------------------------------------------------------------

  async getCompany(): Promise<Company> {
    return this.request<Company>('/company');
  }

  async updateCompany(company: Partial<Company>, context: { workspaceId: string; userId: string }): Promise<Company> {
    if (!context.workspaceId || !context.userId || (isDemoMode && context.workspaceId !== getDemoActiveWorkspaceId())) {
      throw new ApiResponseError('Die Sitzung oder der Arbeitsbereich wurde gewechselt.', 409, undefined, 'COMPANY_CONTEXT_CHANGED');
    }
    return this.request<Company>('/company', {
      method: 'PUT',
      body: JSON.stringify(company),
      headers: { 'X-SoloOffice-Workspace': context.workspaceId, 'X-SoloOffice-User': context.userId },
    });
  }

  async getWorkspaceSetup(): Promise<WorkspaceSetup> {
    return this.request<WorkspaceSetup>('/workspace-setup');
  }

  async updateWorkspaceSetup(payload: { currentStep?: number; migrationChoice?: WorkspaceMigrationChoice; complete?: boolean }): Promise<WorkspaceSetup> {
    return this.request<WorkspaceSetup>('/workspace-setup', { method: 'PATCH', body: JSON.stringify(payload) });
  }

  async getTakeoverStatus(): Promise<TakeoverStatus> {
    return this.request<TakeoverStatus>('/takeover/status');
  }

  async scanTakeoverFile(payload: TakeoverScanPayload): Promise<TakeoverScanResult> {
    return this.request<TakeoverScanResult>('/takeover/scan', { method: 'POST', body: JSON.stringify(payload) });
  }

  async startTakeover(): Promise<TakeoverStatus> {
    return this.request<TakeoverStatus>('/takeover/start', { method: 'POST', body: JSON.stringify({}) });
  }

  async completeTakeover(sessionId: string): Promise<TakeoverStatus> {
    return this.request<TakeoverStatus>(`/takeover/${encodeURIComponent(sessionId)}/complete`, { method: 'POST', body: JSON.stringify({}) });
  }

  // --------------------------------------------------------------------------
  // Material Templates API
  // --------------------------------------------------------------------------

  async getMaterialTemplates(): Promise<MaterialTemplate[]> {
    return this.request<MaterialTemplate[]>('/material-templates');
  }

  async createMaterialTemplate(template: Omit<MaterialTemplate, 'id' | 'createdAt' | 'updatedAt'>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>('/material-templates', {
      method: 'POST',
      body: JSON.stringify(template),
    });
  }

  async updateMaterialTemplate(id: string, template: Partial<MaterialTemplate>): Promise<MaterialTemplate> {
    return this.request<MaterialTemplate>(`/material-templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(template),
    });
  }

  async deleteMaterialTemplate(id: string): Promise<void> {
    await this.request(`/material-templates/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Hourly Rates API
  // --------------------------------------------------------------------------

  async getHourlyRates(): Promise<HourlyRate[]> {
    return this.request<HourlyRate[]>('/hourly-rates');
  }

  async createHourlyRate(rate: Omit<HourlyRate, 'id' | 'createdAt' | 'updatedAt'>): Promise<HourlyRate> {
    return this.request<HourlyRate>('/hourly-rates', {
      method: 'POST',
      body: JSON.stringify(rate),
    });
  }

  async updateHourlyRate(id: string, rate: Partial<HourlyRate>): Promise<HourlyRate> {
    return this.request<HourlyRate>(`/hourly-rates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(rate),
    });
  }

  async deleteHourlyRate(id: string): Promise<void> {
    await this.request(`/hourly-rates/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Import API
  // --------------------------------------------------------------------------

  async importPaymentProvider(input: PaymentProviderImportRequest): Promise<PaymentProviderImportResponse> {
    return this.request<PaymentProviderImportResponse>('/imports/payment-providers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async importData(
    resource: ImportResource,
    rows: Array<Record<string, unknown>>,
    options: ImportOptions = {}
  ): Promise<ImportResponse> {
    return this.request<ImportResponse>(`/imports/${resource}`, {
      method: 'POST',
      body: JSON.stringify({
        rows,
        dryRun: options.dryRun ?? true,
        duplicateMode: options.duplicateMode ?? 'skip',
        createMissingCustomers: options.createMissingCustomers === true,
        matchOpenInvoices: options.matchOpenInvoices !== false,
        createInvoiceCourses: options.createInvoiceCourses === true,
        ...(options.file ? { file: options.file } : {}),
        ...(options.settings ? { settings: options.settings } : {}),
        ...(options.takeover ? { takeover: options.takeover } : {}),
      }),
    });
  }

  async getImportRuns(): Promise<ImportRun[]> {
    return this.request<ImportRun[]>('/imports/runs');
  }

  async planImportedInvoiceCourses(dryRun = true): Promise<ImportedInvoiceCoursesResponse> {
    return this.request<ImportedInvoiceCoursesResponse>('/imports/invoice-courses', {
      method: 'POST', body: JSON.stringify({ dryRun }),
    });
  }

  async getImportRun(id: string): Promise<ImportRun> {
    return this.request<ImportRun>(`/imports/runs/${id}`);
  }

  async revertImportRun(id: string): Promise<void> {
    await this.request(`/imports/runs/${id}/revert`, { method: 'POST' });
  }

  async confirmImportRun(id: string): Promise<void> {
    await this.request(`/imports/runs/${id}/confirm`, { method: 'POST' });
  }

  async confirmAllImportRuns(): Promise<{ confirmed: number }> {
    return this.request<{ confirmed: number }>('/imports/runs/confirm-all', { method: 'POST' });
  }

  async getImportSettings(): Promise<ImportCenterSettings> {
    return this.request<ImportCenterSettings>('/imports/settings');
  }

  async updateImportSettings(settings: { cutoverDate: string | null }): Promise<{ cutoverDate: string | null }> {
    return this.request<{ cutoverDate: string | null }>('/imports/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  async getInvoiceOriginalDocument(invoiceId: string): Promise<InvoiceOriginalDocument> {
    return this.request<InvoiceOriginalDocument>(`/imports/original-documents/${invoiceId}`);
  }

  async uploadInvoiceOriginalDocument(invoiceId: string, document: Pick<InvoiceOriginalDocument, 'name' | 'content' | 'contentType'>): Promise<InvoiceOriginalDocument> {
    return this.request<InvoiceOriginalDocument>(`/imports/original-documents/${invoiceId}`, {
      method: 'PUT',
      body: JSON.stringify(document),
    });
  }

  async deleteInvoiceOriginalDocument(invoiceId: string): Promise<void> {
    await this.request(`/imports/original-documents/${invoiceId}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Job Entry API
  // --------------------------------------------------------------------------

  async getJobEntries(): Promise<JobEntry[]> {
    return this.request<JobEntry[]>('/jobs');
  }

  async getJobEntry(id: string): Promise<JobEntry> {
    return this.request<JobEntry>(`/jobs/${id}`);
  }

  async createJobEntry(job: Omit<JobEntry, 'id' | 'createdAt' | 'updatedAt'>): Promise<JobEntry> {
    return this.request<JobEntry>('/jobs', {
      method: 'POST',
      body: JSON.stringify(withJobDay(job)),
    });
  }

  async updateJobEntry(id: string, job: Partial<JobEntry>): Promise<JobEntry> {
    return this.request<JobEntry>(`/jobs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(withJobDay(job)),
    });
  }

  async updateJobStatuses(ids: string[], status: JobEntry['status']): Promise<{ updatedIds: string[]; updatedAt: string | null }> {
    return this.request<{ updatedIds: string[]; updatedAt: string | null }>('/jobs/bulk-status', {
      method: 'PATCH',
      body: JSON.stringify({ ids, status }),
    });
  }

  async deleteJobEntry(id: string): Promise<void> {
    await this.request(`/jobs/${id}`, { method: 'DELETE' });
  }

  async deleteJobEntries(ids: string[]): Promise<{ deletedIds: string[] }> {
    return this.request<{ deletedIds: string[] }>('/jobs', {
      method: 'DELETE',
      body: JSON.stringify({ ids }),
    });
  }

  async addJobSignature(id: string, signatureData: string, customerName: string): Promise<{ message: string; job: JobEntry }> {
    return this.request<{ message: string; job: JobEntry }>(`/jobs/${id}/signature`, {
      method: 'POST',
      body: JSON.stringify({ signatureData, customerName }),
    });
  }

  // --------------------------------------------------------------------------
  // Calendar API
  // --------------------------------------------------------------------------

  async getCalendarEvents(): Promise<CalendarEvent[]> {
    return this.request<CalendarEvent[]>('/calendar-events');
  }

  async createCalendarEvent(event: Omit<CalendarEvent, 'id' | 'createdAt' | 'updatedAt'>): Promise<CalendarEvent> {
    return this.request<CalendarEvent>('/calendar-events', {
      method: 'POST',
      body: JSON.stringify(event),
    });
  }

  async deleteCalendarEvent(id: string): Promise<void> {
    await this.request(`/calendar-events/${id}`, { method: 'DELETE' });
  }

  async getWorkLocationDays(from: string, to: string): Promise<WorkLocationDay[]> {
    const params = new URLSearchParams({ from, to });
    return this.request<WorkLocationDay[]>(`/work-location-days?${params}`);
  }

  async saveWorkLocationDay(date: string, dayType: WorkLocationDayType): Promise<WorkLocationDay> {
    return this.request<WorkLocationDay>(`/work-location-days/${encodeURIComponent(date)}`, {
      method: 'PUT',
      body: JSON.stringify({ dayType, reviewed: true }),
    });
  }

  async saveWorkLocationDays(dates: string[], dayType: WorkLocationDayType): Promise<WorkLocationDay[]> {
    return this.request<WorkLocationDay[]>('/work-location-days/bulk', {
      method: 'POST',
      body: JSON.stringify({ dates, dayType, reviewed: true }),
    });
  }

  async deleteWorkLocationDay(date: string): Promise<void> {
    await this.request(`/work-location-days/${encodeURIComponent(date)}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Email API
  // --------------------------------------------------------------------------

  async testEmailConnection(): Promise<{ success: boolean; message: string }> {
    return this.request<{ success: boolean; message: string }>('/email/test');
  }

  async sendInvoiceEmail(
    customerEmail: string,
    invoicePDF: string,
    invoiceData: Invoice,
    format: 'zugferd' | 'xrechnung' = 'zugferd',
    customText?: string,
    attachments?: EmailAttachment[]
  ): Promise<EmailDeliveryResult> {
    return this.request('/email/send-invoice', {
      method: 'POST',
      body: JSON.stringify({
        customerEmail,
        invoicePDF,
        invoiceData,
        format,
        customText,
        attachments,
      }),
    });
  }

  async sendInvoiceEmailMultiFormat(
    customerEmails: string[],
    invoiceFormats: { format: 'zugferd' | 'xrechnung'; content: string }[],
    invoiceData: Invoice,
    customText?: string,
    attachments?: EmailAttachment[]
  ): Promise<EmailDeliveryResult> {
    return this.request('/email/send-invoice-multi', {
      method: 'POST',
      body: JSON.stringify({
        customerEmails,
        invoiceFormats,
        invoiceData,
        customText,
        attachments,
      }),
    });
  }

  async sendReminderEmail(
    invoiceId: string,
    stage: number,
    customerEmails: string[],
    reminderPDF: string,
    invoiceData: Invoice,
    fee: number,
    customText?: string,
    additionalAttachments?: EmailAttachment[],
    claim?: ReminderClaim
  ): Promise<EmailDeliveryResult> {
    return this.request('/email/send-reminder', {
      method: 'POST',
      body: JSON.stringify({
        invoiceId,
        stage,
        customerEmails,
        reminderPDF,
        invoiceData,
        fee,
        claim,
        customText,
        additionalAttachments,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Email Management API
  // --------------------------------------------------------------------------

  async getEmailHistory<T = unknown>(params: { page?: number; limit?: number; filter?: string; search?: string } = {}): Promise<{
    success: boolean;
    emails: T[];
    pagination: {
      currentPage: number;
      totalPages: number;
      totalRecords: number;
      hasMore: boolean;
    };
    message?: string;
  }> {
    const queryParams = new URLSearchParams();
    if (params.page) queryParams.append('page', params.page.toString());
    if (params.limit) queryParams.append('limit', params.limit.toString());
    if (params.filter) queryParams.append('filter', params.filter);
    if (params.search) queryParams.append('search', params.search);

    return this.request(`/email-management/history?${queryParams}`);
  }

  async getEmailDetails<T = unknown>(id: string): Promise<{ success: boolean; email: T; message?: string }> {
    return this.request(`/email-management/history/${id}`);
  }

  async getEmailStatistics<T = unknown>(): Promise<{ success: boolean; statistics: T; message?: string }> {
    return this.request('/email-management/statistics');
  }

  async getSmtpSettings<T = unknown>(): Promise<{ success: boolean; settings: T; message?: string }> {
    return this.request('/email-management/smtp-settings');
  }

  async saveSmtpSettings(settings: Record<string, unknown>): Promise<{ success: boolean; message?: string }> {
    return this.request('/email-management/smtp-settings', {
      method: 'POST',
      body: JSON.stringify(settings),
    });
  }

  async testSmtpConnection(
    useDatabaseSettings = true,
    settings: object | null = null
  ): Promise<{ success: boolean; message: string; suggestion?: { smtp_port: number; smtp_secure: boolean } }> {
    return this.request('/email-management/test-smtp', {
      method: 'POST',
      body: JSON.stringify({
        use_database_settings: useDatabaseSettings,
        settings,
      }),
    });
  }

  async sendTestEmail(recipient: string, subject?: string, message?: string): Promise<EmailDeliveryResult> {
    return this.request('/email-management/send-test-email', {
      method: 'POST',
      body: JSON.stringify({
        recipient_email: recipient,
        custom_subject: subject,
        custom_message: message,
      }),
    });
  }

  // --------------------------------------------------------------------------
  // Yearly Invoice Start Numbers API
  // --------------------------------------------------------------------------

  async getYearlyInvoiceStartNumbers(): Promise<YearlyInvoiceStartNumber[]> {
    return this.request<YearlyInvoiceStartNumber[]>('/yearly-invoice-start-numbers');
  }

  async createOrUpdateYearlyInvoiceStartNumber(year: number, startNumber: number): Promise<YearlyInvoiceStartNumber> {
    return this.request<YearlyInvoiceStartNumber>('/yearly-invoice-start-numbers', {
      method: 'POST',
      body: JSON.stringify({ year, startNumber }),
    });
  }

  async deleteYearlyInvoiceStartNumber(year: number): Promise<void> {
    await this.request(`/yearly-invoice-start-numbers/${year}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Backup API
  // --------------------------------------------------------------------------

  async createBackup(): Promise<{
    success: boolean;
    message: string;
    filename: string;
    timestamp: string;
    tableCount: number;
    totalRecords: number;
  }> {
    return this.request('/backup/create', {
      method: 'POST',
      body: JSON.stringify({ timeZone: getBrowserTimeZone() }),
    });
  }

  async listBackups(): Promise<{ success: boolean; backups: BackupInfo[] }> {
    return this.request('/backup/list');
  }

  async downloadBackup(filename: string): Promise<void> {
    await this.downloadFile(`${this.baseUrl}/backup/download/${filename}`, filename);
  }

  /** `allowWorkspaceTransfer` übernimmt ein Backup aus einem anderen Workspace nach ausdrücklicher Bestätigung. */
  async restoreBackup(backupData: unknown, options: { allowWorkspaceTransfer?: boolean } = {}): Promise<{
    success: boolean;
    message: string;
    restoredTables: number;
    restoredRecords: number;
    timestamp: string;
  }> {
    return this.request('/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ backupData, ...(options.allowWorkspaceTransfer ? { allowWorkspaceTransfer: true } : {}) }),
    });
  }

  async deleteBackup(filename: string): Promise<{ success: boolean; message: string }> {
    return this.request(`/backup/delete/${filename}`, { method: 'DELETE' });
  }

  // ZIP Backup Methods
  async createZipBackup(): Promise<{
    success: boolean;
    message: string;
    filename: string;
    timestamp: string;
    size: number;
    tableCount: number;
    totalRecords: number;
  }> {
    return this.request('/backup/create-zip', {
      method: 'POST',
      body: JSON.stringify({ timeZone: getBrowserTimeZone() }),
    });
  }

  async downloadZipBackup(filename: string): Promise<void> {
    await this.downloadFile(`${this.baseUrl}/backup/download-zip/${filename}`, filename);
  }

  async deleteZipBackup(filename: string): Promise<{ success: boolean; message: string }> {
    return this.request(`/backup/delete-zip/${filename}`, { method: 'DELETE' });
  }

  async restoreZipBackup(file: File, options: { allowWorkspaceTransfer?: boolean } = {}): Promise<{
    success: boolean;
    message: string;
    restoredTables: number;
    restoredRecords: number;
    timestamp: string;
  }> {
    const formData = new FormData();
    if (options.allowWorkspaceTransfer) formData.append('allowWorkspaceTransfer', 'true');
    formData.append('backupFile', file);

    const response = await fetch(`${this.baseUrl}/backup/restore-zip`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...(readCookie('solooffice_csrf') ? { 'X-CSRF-Token': readCookie('solooffice_csrf') as string } : {}) },
      body: formData,
    });

    if (!response.ok) {
      throw await responseError(response, `HTTP error! status: ${response.status}`);
    }

    return response.json();
  }

  async listAllBackups(): Promise<{
    success: boolean;
    backups: (BackupInfo & { type: 'json' })[];
    zipBackups: (BackupInfo & { type: 'zip' })[];
  }> {
    return this.request('/backup/list-all');
  }

  // --------------------------------------------------------------------------
  // Reporting API
  // --------------------------------------------------------------------------

  async getInvoiceJournal(params: { startDate?: string; endDate?: string; customerId?: string } = {}): Promise<InvoiceJournalResponse> {
    const queryParams = new URLSearchParams();
    if (params.startDate) queryParams.append('startDate', params.startDate);
    if (params.endDate) queryParams.append('endDate', params.endDate);
    if (params.customerId) queryParams.append('customerId', params.customerId);

    return this.request<InvoiceJournalResponse>(`/reporting/invoice-journal?${queryParams}`);
  }

  async generateInvoiceJournalPDF(params: {
    startDate?: string;
    endDate?: string;
    customerId?: string;
    title?: string;
  } = {}): Promise<void> {
    const response = await fetch(`${this.baseUrl}/reporting/invoice-journal/pdf`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(readCookie('solooffice_csrf') ? { 'X-CSRF-Token': readCookie('solooffice_csrf') as string } : {}) },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      throw await responseError(response, 'Fehler beim Generieren des Rechnungsjournal-PDFs');
    }

    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = downloadUrl;

    // Generate filename with date range if provided
    let filename = 'rechnungsjournal';
    if (params.startDate && params.endDate) {
      filename += `_${params.startDate}_bis_${params.endDate}`;
    } else if (params.startDate) {
      filename += `_ab_${params.startDate}`;
    } else if (params.endDate) {
      filename += `_bis_${params.endDate}`;
    }
    filename += `_${new Date().toISOString().split('T')[0]}.pdf`;

    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(downloadUrl);
  }

  async getReportingStatistics(year?: number): Promise<ReportingStatistics> {
    const queryParams = new URLSearchParams();
    if (year) queryParams.append('year', year.toString());

    return this.request<ReportingStatistics>(`/reporting/statistics?${queryParams}`);
  }

  // --------------------------------------------------------------------------
  // EÜR API
  // --------------------------------------------------------------------------

  async getEuerEntries(year?: number, sourceTypeOrIncludeVoided?: EuerEntry['sourceType'] | boolean): Promise<EuerEntry[]> {
    const queryParams = new URLSearchParams();
    if (year) queryParams.append('year', year.toString());
    if (typeof sourceTypeOrIncludeVoided === 'string') queryParams.append('sourceType', sourceTypeOrIncludeVoided);
    if (sourceTypeOrIncludeVoided === true) queryParams.append('includeVoided', 'true');
    return this.request<EuerEntry[]>(`/euer-entries?${queryParams}`);
  }

  async createEuerEntry(payload: EuerEntryPayload): Promise<EuerEntry> {
    return this.request<EuerEntry>('/euer-entries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getIncomeSources(): Promise<IncomeSource[]> {
    return this.request<IncomeSource[]>('/income-sources');
  }

  async createIncomeSource(name: string): Promise<IncomeSource> {
    return this.request<IncomeSource>('/income-sources', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  async updateIncomeSource(id: string, name: string): Promise<IncomeSource> {
    return this.request<IncomeSource>(`/income-sources/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  }

  async createEuerEntryFromReceipt(receiptId: string, payload: EuerEntryPayload): Promise<{ entry: EuerEntry; receipt: Receipt }> {
    return this.request<{ entry: EuerEntry; receipt: Receipt }>(`/receipts/${receiptId}/create-euer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateEuerEntry(id: string, payload: Partial<EuerEntryPayload>): Promise<EuerEntry> {
    return this.request<EuerEntry>(`/euer-entries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteEuerEntry(id: string, correctionReason?: string): Promise<void> {
    await this.request(`/euer-entries/${id}`, {
      method: 'DELETE',
      body: correctionReason ? JSON.stringify({ correctionReason }) : undefined,
    });
  }

  async getInvoiceHistory(id: string): Promise<InvoiceHistoryEntry[]> {
    return this.request<InvoiceHistoryEntry[]>(`/invoices/${id}/history`);
  }

  async getEuerEntryHistory(id: string): Promise<EuerEntryHistory[]> {
    return this.request<EuerEntryHistory[]>(`/euer-entries/${id}/history`);
  }

  // --------------------------------------------------------------------------
  // Anlagenverzeichnis API
  // --------------------------------------------------------------------------

  async getFixedAssets(): Promise<FixedAsset[]> {
    return this.request<FixedAsset[]>('/fixed-assets');
  }

  async createFixedAsset(payload: FixedAssetPayload): Promise<FixedAsset> {
    return this.request<FixedAsset>('/fixed-assets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateFixedAsset(id: string, payload: Partial<FixedAssetPayload>): Promise<FixedAsset> {
    return this.request<FixedAsset>(`/fixed-assets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteFixedAsset(id: string): Promise<void> {
    await this.request(`/fixed-assets/${id}`, { method: 'DELETE' });
  }

  // --------------------------------------------------------------------------
  // Belege and local OCR API
  // --------------------------------------------------------------------------

  async getReceipts(): Promise<Receipt[]> {
    return this.request<Receipt[]>('/receipts');
  }

  async getReceipt(id: string): Promise<Receipt> {
    return this.request<Receipt>(`/receipts/${id}`);
  }

  async createReceipt(payload: ReceiptPayload): Promise<Receipt> {
    return this.request<Receipt>('/receipts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async retryReceiptOcr(id: string): Promise<Receipt> {
    return this.request<Receipt>(`/receipts/${id}/ocr`, { method: 'POST' });
  }

  async updateReceipt(id: string, payload: ReceiptUpdatePayload): Promise<Receipt> {
    return this.request<Receipt>(`/receipts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async linkReceiptToEuerEntry(receiptId: string, euerEntryId: string): Promise<Receipt> {
    return this.request<Receipt>(`/receipts/${receiptId}/link-euer`, {
      method: 'POST',
      body: JSON.stringify({ euerEntryId }),
    });
  }

  async createInvoiceFromReceipt(receiptId: string, payload: ReceiptInvoicePayload): Promise<{ invoice: Invoice; receipt: Receipt }> {
    return this.request<{ invoice: Invoice; receipt: Receipt }>(`/receipts/${receiptId}/create-invoice`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async deleteReceipt(id: string): Promise<void> {
    await this.request(`/receipts/${id}`, { method: 'DELETE' });
  }

  // Eingang elektronischer Rechnungen

  async getIncomingEInvoices(): Promise<IncomingEInvoice[]> {
    return this.request<IncomingEInvoice[]>('/e-invoices');
  }

  async getIncomingEInvoice(id: string): Promise<IncomingEInvoice> {
    return this.request<IncomingEInvoice>(`/e-invoices/${id}`);
  }

  async receiveEInvoice(payload: { filename: string; content: string; contentType: string }): Promise<IncomingEInvoice> {
    return this.request<IncomingEInvoice>('/e-invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async linkIncomingEInvoiceCustomer(id: string, customerId: string): Promise<IncomingEInvoice> {
    return this.request<IncomingEInvoice>(`/e-invoices/${id}/link-customer`, {
      method: 'POST',
      body: JSON.stringify({ customerId }),
    });
  }

  // --------------------------------------------------------------------------
  // Reminder API
  // --------------------------------------------------------------------------

  async getEligibleReminders(): Promise<ReminderEligibility[]> {
    return this.request<ReminderEligibility[]>('/reminders/eligible');
  }

  async sendReminder(invoiceId: string, stage: number, updateStatus = true): Promise<{ success: boolean; message: string; invoiceId: string }> {
    return this.request(`/reminders/send/${invoiceId}`, {
      method: 'POST',
      body: JSON.stringify({ stage, updateStatus }),
    });
  }

  async getReminderHistory(): Promise<Invoice[]> {
    return this.request<Invoice[]>('/reminders/history');
  }
}

export const apiService = new ApiService();
