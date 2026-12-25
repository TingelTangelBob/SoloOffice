import { apiService } from './api';
import type {
  ContributionLine, CourseEnrollment, CourseEnrollmentInput, CourseGroup, CourseGroupInput, CourseParticipant, CourseParticipantInput,
  CourseSession, CourseSessionInput, Creditor, MandateInput,
} from '../../backend/shared/courses/index.js';
import type { DirectDebitItemStatus } from '../types';

export interface CourseOverview { today: string; groups: CourseGroup[]; participants: CourseParticipant[]; enrollments: CourseEnrollment[] }
export interface CourseSessionView extends CourseSession { groupName: string; location: string }
export interface ContributionPreview { period: string; creditorId: string | null; lines: ContributionLine[] }
export interface ContributionRun {
  period: string; label: string;
  invoices: Array<{ id: string; invoiceNumber: string; customerName: string; total: number }>;
  failed: Array<{ customerName: string; error: string }>;
}
export interface Mandate {
  id: string; customerId: string; customerName: string; reference: string; signedOn: string; accountHolder: string; ibanLast4: string;
  status: 'active' | 'revoked'; revokedOn: string | null; lastCollectedOn: string | null; expiresOn: string;
}
export interface DebitInvoice { id: string; invoiceNumber: string; customerId: string; customerName: string; dueDate: string; amountCents: number; problem: string | null }
export interface DirectDebitItem {
  id: string; invoiceId: string; invoiceNumber: string; customerName: string; amountCents: number; ibanLast4: string; mandateReference: string;
  status: DirectDebitItemStatus; paidOn: string | null; returnedOn: string | null; returnReason: string;
}
export interface DirectDebitBatch { id: string; messageId: string; collectionDate: string; createdAt: string; items: DirectDebitItem[] }
export interface DirectDebitOverview {
  today: string; creditor: Creditor & { problem: string | null }; encryptionReady: boolean; nextReference: string;
  mandates: Mandate[]; invoices: DebitInvoice[]; batches: DirectDebitBatch[];
}

const send = <T>(path: string, method: string, data?: unknown) => apiService.financeRequest<T>(path, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
/** Zahlungen aus Lastschriften ändern EÜR und Rechnungen. */
async function settle<T>(path: string, data?: unknown) {
  const result = await send<T>(path, 'POST', data ?? {});
  window.dispatchEvent(new Event('solooffice-finance-changed'));
  return result;
}

export const coursesApi = {
  overview: () => apiService.financeRequest<CourseOverview>('/courses'),
  saveGroup: (data: CourseGroupInput, id?: string) => send<CourseGroup>(`/courses/groups${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', data),
  deleteGroup: (id: string) => send<void>(`/courses/groups/${id}`, 'DELETE'),
  saveParticipant: (data: CourseParticipantInput, id?: string) => send<CourseParticipant>(`/courses/participants${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', data),
  removeParticipant: (id: string) => send<{ result: 'deleted' | 'anonymized' }>(`/courses/participants/${id}`, 'DELETE'),
  saveEnrollment: (data: CourseEnrollmentInput, id?: string) => send<CourseEnrollment>(`/courses/enrollments${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', data),
  deleteEnrollment: (id: string) => send<void>(`/courses/enrollments/${id}`, 'DELETE'),
  sessions: (from: string, to: string, groupId?: string) => apiService.financeRequest<CourseSessionView[]>(`/courses/sessions?from=${from}&to=${to}${groupId ? `&groupId=${groupId}` : ''}`),
  saveSession: (groupId: string, date: string, data: CourseSessionInput) => send<CourseSessionView>(`/courses/groups/${groupId}/sessions/${date}`, 'PUT', data),
  deleteExtraSession: (groupId: string, date: string) => send<void>(`/courses/groups/${groupId}/sessions/${date}`, 'DELETE'),
  cancelSessions: (groupId: string, data: { from: string; to: string; note: string }) => send<{ cancelled: number; kept: number }>(`/courses/groups/${groupId}/cancel-sessions`, 'POST', data),
  contributions: (period: string) => apiService.financeRequest<ContributionPreview>(`/courses/contributions?period=${period}`),
  runContributions: (data: { period: string; issueDate: string; collectionDate: string | null; lines: Array<{ enrollmentId: string; amountCents: number }> }) => send<ContributionRun>('/courses/contributions', 'POST', data),
  releaseCharge: (id: string) => send<void>(`/courses/charges/${id}/release`, 'POST', {}),
};

export const directDebitApi = {
  overview: () => apiService.financeRequest<DirectDebitOverview>('/direct-debits'),
  saveCreditorId: (creditorId: string) => send<void>('/direct-debits/creditor-id', 'PUT', { creditorId }),
  createMandate: (data: MandateInput & { customerId: string }) => send<Mandate>('/direct-debits/mandates', 'POST', data),
  revokeMandate: (id: string) => send<void>(`/direct-debits/mandates/${id}/revoke`, 'POST', {}),
  createBatch: (data: { collectionDate: string; invoiceIds: string[] }) => send<{ id: string; messageId: string }>('/direct-debits/batches', 'POST', data),
  file: (id: string) => apiService.financeRequest<{ filename: string; xml: string }>(`/direct-debits/batches/${id}/file`),
  confirmBatch: (id: string, paidOn: string) => settle<{ booked: number; skipped: string[] }>(`/direct-debits/batches/${id}/confirm`, { paidOn }),
  cancelBatch: (id: string) => settle<void>(`/direct-debits/batches/${id}/cancel`),
  returnItem: (id: string, data: { returnedOn: string; reason: string; feeCents: number }) => settle<{ previousYear: boolean }>(`/direct-debits/items/${id}/return`, data),
};
