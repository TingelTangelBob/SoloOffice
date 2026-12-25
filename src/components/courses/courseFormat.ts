import { useCompany } from '../../context/CompanyContext';
import { formatCurrency, formatDate, getCurrencySymbol } from '../../utils/formatters';
import type { CourseEnrollment, CourseGroup, CourseSession } from '../../../backend/shared/courses/index.js';
import type { CourseOverview } from '../../services/coursesApi';

export const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const inputClass = 'form-input form-input-compact mt-1.5 w-full';
export const labelClass = 'block min-w-0 text-sm font-medium text-gray-700';
export const cardClass = 'overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm';
export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Das hat nicht geklappt. Bitte noch einmal versuchen.';

export interface CourseTabProps {
  data: CourseOverview;
  reload: () => Promise<void>;
  writable: boolean;
  onNavigate: (page: string, filter?: string) => void;
}

/** Datum und Betrag im Format der Firma. */
export function useCourseFormat() {
  const { company } = useCompany();
  const locale = company?.locale || 'de-DE';
  return {
    locale, company,
    currency: getCurrencySymbol(locale, company?.numberFormat, company?.currency),
    date: (day: string | null | undefined) => day ? formatDate(`${day}T12:00:00`, locale, company?.dateFormat) : '–',
    money: (cents: number) => formatCurrency(cents / 100, locale, company?.numberFormat, company?.currency),
    shortDay: (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(locale, { weekday: 'short', day: '2-digit', month: '2-digit' }),
  };
}

export const timeRange = (item: Pick<CourseSession, 'startTime' | 'endTime'>) => [item.startTime, item.endTime].filter(Boolean).join('–');
export function groupSchedule(group: CourseGroup) {
  if (!group.weekday) return 'Ohne festen Wochentag';
  const rhythm = group.intervalWeeks > 1 ? `alle ${group.intervalWeeks} Wochen ` : '';
  return [`${rhythm}${WEEKDAYS[group.weekday - 1]}`, timeRange(group)].filter(Boolean).join(', ');
}
export const running = (enrollment: CourseEnrollment, today: string) => !enrollment.endsOn || enrollment.endsOn >= today;
export const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, 'de');
