/**
 * Zeitreihen und Kategorien für Dashboard und Auswertungen.
 *
 * Alle Funktionen sind reine Rechenlogik. Beträge sind Brutto-Zahlungen nach Zahlungsdatum
 * (Zufluss-Abfluss-Prinzip wie in der EÜR), Teilzahlungen zählen einzeln.
 */

export type ChartResolution = 'month' | 'quarter' | 'year';
export type ChartResolutionPreference = 'auto' | ChartResolution;

export interface DatedAmount {
  date: Date;
  amount: number;
  /** Zugeordnetes EÜR-Jahr (§ 11 EStG), falls es vom Zahlungsjahr abweicht. */
  year?: number;
}

export interface TimeSeriesPoint {
  key: string;
  /** Vollständige Beschriftung für Kurzinfo und Vorlesehilfe. */
  label: string;
  /** Kurzform für die Achse. */
  shortLabel: string;
  value: number;
}

/** Bis zu dieser Zahl Monate ist die Monatsansicht lesbar; darüber wird gebündelt. */
export const MAX_MONTHLY_POINTS = 36;
/** Bis zu dieser Zahl Monate reichen Quartale (40 Punkte); darüber nur noch Jahre. */
export const MAX_QUARTERLY_MONTHS = 120;

const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const EUER_ENTRY_TYPES = ['income', 'expense'];

export function parseResolutionPreference(value: unknown): ChartResolutionPreference {
  return value === 'month' || value === 'quarter' || value === 'year' ? value : 'auto';
}

/** Wählt die Auflösung aus der Zahl der Monate des Zeitraums, außer der Nutzer hat eine feste gewählt. */
export function resolveChartResolution(preference: ChartResolutionPreference, monthCount: number): ChartResolution {
  if (preference !== 'auto') return preference;
  if (monthCount <= MAX_MONTHLY_POINTS) return 'month';
  if (monthCount <= MAX_QUARTERLY_MONTHS) return 'quarter';
  return 'year';
}

export function recordYear(record: DatedAmount) {
  return record.year ?? record.date.getFullYear();
}

/** Vom ersten Januar des frühesten bis zum 31. Dezember des spätesten Jahres, in dem Buchungen liegen. */
export function dataYearRange(...lists: DatedAmount[][]): { firstYear: number; lastYear: number } | null {
  let first = Infinity;
  let last = -Infinity;
  for (const list of lists) {
    for (const record of list) {
      const year = record.date.getFullYear();
      first = Math.min(first, year, recordYear(record));
      last = Math.max(last, year, recordYear(record));
    }
  }
  return Number.isFinite(first) ? { firstYear: first, lastYear: last } : null;
}

function bucketKey(date: Date, resolution: ChartResolution) {
  const year = date.getFullYear();
  if (resolution === 'year') return String(year);
  if (resolution === 'quarter') return `${year}-Q${Math.floor(date.getMonth() / 3) + 1}`;
  return `${year}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** Leere Behälter über den ganzen Zeitraum, damit Monate ohne Buchungen als Null erscheinen. */
export function buildTimeBuckets(range: { firstYear: number; lastYear: number }, resolution: ChartResolution, locale = 'de-DE'): TimeSeriesPoint[] {
  const multiYear = range.lastYear > range.firstYear;
  const points: TimeSeriesPoint[] = [];
  for (let year = range.firstYear; year <= range.lastYear; year += 1) {
    if (resolution === 'year') {
      points.push({ key: String(year), label: String(year), shortLabel: String(year), value: 0 });
      continue;
    }
    if (resolution === 'quarter') {
      for (let quarter = 1; quarter <= 4; quarter += 1) {
        points.push({
          key: `${year}-Q${quarter}`,
          label: `${quarter}. Quartal ${year}`,
          shortLabel: multiYear ? `Q${quarter} ${String(year).slice(2)}` : `Q${quarter}`,
          value: 0,
        });
      }
      continue;
    }
    for (let month = 0; month < 12; month += 1) {
      const date = new Date(year, month, 1);
      const short = new Intl.DateTimeFormat(locale, { month: 'short' }).format(date).replace('.', '');
      points.push({
        key: bucketKey(date, 'month'),
        label: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(date),
        shortLabel: multiYear ? `${short} ${String(year).slice(2)}` : short,
        value: 0,
      });
    }
  }
  return points;
}

/** Summiert Buchungen in die Behälter. Jahre folgen dem EÜR-Jahr, Monate und Quartale dem Zahlungsdatum. */
export function fillTimeBuckets(buckets: TimeSeriesPoint[], records: DatedAmount[], resolution: ChartResolution): TimeSeriesPoint[] {
  const sums = new Map(buckets.map(bucket => [bucket.key, 0]));
  for (const record of records) {
    const key = resolution === 'year' ? String(recordYear(record)) : bucketKey(record.date, resolution);
    if (sums.has(key)) sums.set(key, (sums.get(key) ?? 0) + record.amount);
  }
  return buckets.map(bucket => ({ ...bucket, value: cents(sums.get(bucket.key) ?? 0) }));
}

/**
 * Zeitreihen für „Gesamter Zeitraum“: Alle Reihen teilen sich Behälter und Auflösung, damit ihre Punkte
 * auf derselben Achse liegen.
 */
export function buildAllTimeSeries(
  seriesRecords: DatedAmount[][],
  preference: ChartResolutionPreference,
  locale = 'de-DE',
): { resolution: ChartResolution; series: TimeSeriesPoint[][] } {
  const range = dataYearRange(...seriesRecords);
  if (!range) return { resolution: resolveChartResolution(preference, 0), series: seriesRecords.map(() => []) };
  const months = (range.lastYear - range.firstYear + 1) * 12;
  const resolution = resolveChartResolution(preference, months);
  const buckets = buildTimeBuckets(range, resolution, locale);
  return { resolution, series: seriesRecords.map(records => fillTimeBuckets(buckets, records, resolution)) };
}

/** Zwölf Monate eines EÜR-Jahres; Monate ohne Buchung sind Null. */
export function buildYearSeries(records: DatedAmount[], year: number, locale = 'de-DE'): TimeSeriesPoint[] {
  const buckets = buildTimeBuckets({ firstYear: year, lastYear: year }, 'month', locale);
  return fillTimeBuckets(buckets, records.filter(record => recordYear(record) === year).map(record => ({
    ...record, date: new Date(year, record.date.getMonth(), 1),
  })), 'month');
}

export const RESOLUTION_LABELS: Record<ChartResolutionPreference, string> = {
  auto: 'Automatisch', month: 'Monate', quarter: 'Quartale', year: 'Jahre',
};

export const RESOLUTION_UNIT: Record<ChartResolution, string> = { month: 'Monat', quarter: 'Quartal', year: 'Jahr' };

/* ------------------------------------------------------------------------
 * Ausgaben und Kategorien aus den EÜR-Buchungen
 * ---------------------------------------------------------------------- */

export interface CategoryEntry {
  entryType: string;
  category?: string;
  sourceType?: string;
  entryDate: Date | string;
  euerYear?: number | null;
  amount: number | string;
  status?: string;
}

function toLocalDate(value: Date | string) {
  if (value instanceof Date) return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? new Date(`${text.slice(0, 10)}T00:00:00`) : new Date(text);
}

function isActiveFlow(entry: CategoryEntry) {
  return entry.status !== 'voided' && EUER_ENTRY_TYPES.includes(entry.entryType) && Number.isFinite(Number(entry.amount));
}

/** Aktive EÜR-Buchungen einer Art als datierte Beträge, im Jahr der Zahlung bzw. im zugeordneten EÜR-Jahr. */
export function entriesToRecords(entries: CategoryEntry[], entryType: 'income' | 'expense'): DatedAmount[] {
  return entries.filter(entry => isActiveFlow(entry) && entry.entryType === entryType).map(entry => {
    const date = toLocalDate(entry.entryDate);
    const year = entry.euerYear ?? undefined;
    return { date, amount: Number(entry.amount), ...(year && year !== date.getFullYear() ? { year } : {}) };
  });
}

export interface CategoryShare {
  key: string;
  label: string;
  amount: number;
  /** Anteil an der Summe, 0 bis 1. */
  share: number;
  count: number;
}

export interface CategoryBreakdown {
  total: number;
  count: number;
  rows: CategoryShare[];
}

/**
 * Aufteilung nach Kategorie, größte zuerst. Zeitraum: EÜR-Jahr, optional ein einzelner Monat (`YYYY-MM`
 * nach Zahlungsdatum). Negative Summen (Erstattungen) bleiben sichtbar, zählen aber nicht in den Anteil.
 */
export function breakdownByCategory(
  entries: CategoryEntry[],
  options: { entryType: 'income' | 'expense'; year: number | 'all'; month?: string | null; labels: Record<string, string>; fallbackLabel?: string },
): CategoryBreakdown {
  const sums = new Map<string, { amount: number; count: number }>();
  for (const entry of entries) {
    if (!isActiveFlow(entry) || entry.entryType !== options.entryType) continue;
    const date = toLocalDate(entry.entryDate);
    if (options.month) {
      if (`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` !== options.month) continue;
    } else if (options.year !== 'all' && (entry.euerYear ?? date.getFullYear()) !== options.year) continue;
    // Zahlungen auf Rechnungen zählen immer als Betriebseinnahmen, auch wenn die Buchung eine andere Kategorie trägt.
    const key = options.entryType === 'income' && entry.sourceType === 'invoice_payment'
      ? 'operating_income'
      : entry.category || (options.entryType === 'income' ? 'other_income' : 'other_expense');
    const current = sums.get(key) ?? { amount: 0, count: 0 };
    current.amount += Number(entry.amount);
    current.count += 1;
    sums.set(key, current);
  }
  const positiveTotal = [...sums.values()].reduce((sum, item) => sum + Math.max(0, item.amount), 0);
  const rows = [...sums.entries()]
    .map(([key, item]) => ({
      key,
      label: options.labels[key] ?? options.fallbackLabel ?? key,
      amount: cents(item.amount),
      share: positiveTotal > 0 ? Math.max(0, item.amount) / positiveTotal : 0,
      count: item.count,
    }))
    .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label, 'de'));
  return { total: cents([...sums.values()].reduce((sum, item) => sum + item.amount, 0)), count: rows.reduce((sum, row) => sum + row.count, 0), rows };
}

/** Fasst alles jenseits der größten `limit` Kategorien zu „Weitere“ zusammen. */
export function limitCategoryRows(rows: CategoryShare[], limit: number, otherLabel = 'Weitere'): CategoryShare[] {
  if (rows.length <= limit) return rows;
  const rest = rows.slice(limit - 1);
  return [...rows.slice(0, limit - 1), {
    key: '__other',
    label: otherLabel,
    amount: cents(rest.reduce((sum, row) => sum + row.amount, 0)),
    share: rest.reduce((sum, row) => sum + row.share, 0),
    count: rest.reduce((sum, row) => sum + row.count, 0),
  }];
}

export interface IncomeExpenseSeriesPoint { key: string; label: string; shortLabel: string; income: number; expenses: number }

/** Einnahmen und Ausgaben je Behälter für „Gesamter Zeitraum“, mit derselben Auflösung wie der Umsatzverlauf. */
export function buildAllIncomeExpensePoints(
  entries: CategoryEntry[],
  preference: ChartResolutionPreference,
  locale = 'de-DE',
): { resolution: ChartResolution; points: IncomeExpenseSeriesPoint[] } {
  const { resolution, series } = buildAllTimeSeries([entriesToRecords(entries, 'income'), entriesToRecords(entries, 'expense')], preference, locale);
  const points = series[0].map((point, index) => ({
    key: point.key, label: point.label, shortLabel: point.shortLabel, income: point.value, expenses: series[1][index]?.value ?? 0,
  }));
  return { resolution, points };
}
