export type VatMode = 'exempt' | 'small_business' | 'standard' | 'reduced';
export type AttendanceState = 'present' | 'absent' | 'excused';

export interface CourseGroupInput {
  name: string; location: string; startsOn: string; endsOn: string | null; weekday: number | null;
  startTime: string | null; endTime: string | null; intervalWeeks: number; capacity: number | null; feeCents: number;
  billingMode: 'monthly' | 'once'; vatMode: VatMode; status: 'active' | 'archived'; notes: string;
}
export interface CourseGroup extends CourseGroupInput { id: string }
export interface CourseParticipantInput { customerId: string; name: string; birthYear: number | null; notes: string }
export interface CourseParticipant extends CourseParticipantInput { id: string; customerName?: string; anonymized?: boolean }
export interface CourseEnrollmentInput {
  groupId: string; participantId: string; startsOn: string; endsOn: string | null; feeCents: number | null; status: 'active' | 'waitlist';
}
export interface CourseEnrollment extends CourseEnrollmentInput { id: string; createdAt?: string }
export interface AttendanceEntry { participantId: string; state: AttendanceState }
export interface CourseSessionInput { status: 'planned' | 'cancelled'; note: string; startTime: string | null; endTime: string | null; attendance: AttendanceEntry[] }
export interface CourseSession extends CourseSessionInput { id: string | null; groupId: string; date: string; extra: boolean }
export interface CourseCharge {
  id: string; enrollmentId: string; period: string; billedPeriod: string; amountCents: number; invoiceId: string;
  invoiceNumber?: string; invoiceStatus?: string; credited?: boolean;
}
export interface ContributionLine {
  enrollmentId: string; period: string; groupId: string; groupName: string; participantId: string; participantName: string;
  customerId: string; customerName?: string; vatMode: VatMode; amountCents: number; charge: CourseCharge | null; directDebit?: boolean;
}
export interface ContributionDraft {
  customerId: string; vatMode: VatMode; lines: ContributionLine[]; totalCents: number; vatTreatment: 'exempt' | null;
  items: Array<{ description: string; quantity: number; unitPrice: number; taxRate: number; order: number }>;
}
export interface MandateInput { iban: string; accountHolder: string; reference: string; signedOn: string }
export interface Creditor { name: string; iban: string; bic: string; creditorId: string }
export interface DirectDebitXmlInput {
  messageId: string; createdAt: string | Date; collectionDate: string; creditor: Creditor;
  items: Array<{ endToEndId: string; amountCents: number; mandateReference: string; mandateSignedOn: string; accountHolder: string; iban: string; invoiceNumber: string }>;
}
type Checked<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

export const COURSE_ID: RegExp;
export const VAT_MODES: Readonly<Record<VatMode, { label: string; taxRate: number; vatTreatment: 'exempt' | null }>>;
export const ATTENDANCE_STATES: Readonly<Record<AttendanceState, string>>;
export const DIRECT_DEBIT_NAMESPACE: string;

export function isDay(value: unknown): value is string;
export function addDays(day: string, count: number): string;
export function isoWeekday(day: string): number;
export function monthRange(period: string): { from: string; to: string } | null;
export function regularDates(group: CourseGroup, from: string, to: string): string[];
export function groupSessions(group: CourseGroup, stored: CourseSession[], from: string, to: string): CourseSession[];
export function enrolledOn(enrollment: CourseEnrollment, day: string): boolean;
export function isBankDay(day: string): boolean;
export function bankDayAfter(day: string, count: number): string;
export function nextBankDay(day: string): string;

export function periodLabel(period: string): string;
export function planContributions(data: { groups: CourseGroup[]; participants: CourseParticipant[]; enrollments: CourseEnrollment[]; charges: CourseCharge[] }, period: string): ContributionLine[];
export function netPrices(grossCents: number[], taxRate: number): number[];
export function contributionInvoices(lines: ContributionLine[], period: string): ContributionDraft[];
export function selectContributions(plan: ContributionLine[], selection: unknown): { lines: ContributionLine[]; error?: undefined } | { lines?: undefined; error: string };
export function collectionNotice(data: { collectionDate: string; mandateReference: string; creditorId: string }): string;

export function validateGroup(input: unknown): Checked<CourseGroupInput>;
export function validateParticipant(input: unknown, today: string): Checked<CourseParticipantInput>;
export function validateEnrollment(input: unknown): Checked<CourseEnrollmentInput>;
export function validateSession(input: unknown): Checked<CourseSessionInput>;
export function takenPlaces(enrollments: CourseEnrollment[], groupId: string, today: string, exceptId?: string | null): number;
export function enrollmentProblem(data: CourseEnrollmentInput, context: { group: CourseGroup; enrollments: CourseEnrollment[]; today: string; exceptId?: string | null }): string | null;

export function creditorIdError(value: unknown): string | null;
export function validateMandate(input: unknown, today: string): Checked<MandateInput>;
export function nextMandateReference(references: string[], year: string): string;
export function mandateExpiresOn(mandate: { signedOn: string; lastCollectedOn: string | null }): string;
export function mandateProblem(mandate: { signedOn: string; lastCollectedOn: string | null; status: string } | undefined | null, collectionDate: string): string | null;
export function collectionDateError(day: unknown, today: string): string | null;
export function sepaText(value: unknown, max: number): string;
export function creditorProblem(creditor: Creditor): string | null;
export function buildDirectDebitXml(batch: DirectDebitXmlInput): string;
