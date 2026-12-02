import { assertDateOnly } from '../recurrence.js';
import { dueDates, expensePrice } from './schedule.js';
import { getAllowanceDefinition, monthEndDate, openSeriesMonths } from '../allowances.js';

/**
 * EÜR-Jahresprognose mit drei getrennten Teilen:
 * - Ist: aktive EÜR-Buchungen des Jahres (unverändert, wie Summen und Exporte),
 * - automatisch: künftige Fixkostenfälligkeiten, offene Monate zeitanteiliger
 *   Pauschalen und optional eine Einnahmen-Hochrechnung,
 * - manuell: frei erfasste Planwerte.
 * Automatische Posten entstehen nur für noch nicht Gebuchtes; dadurch gibt es
 * keine Doppelzählung zwischen Ist und Prognose.
 *
 * Besteuerungsart (`smallBusiness`, Firmeneinstellung „Kleinunternehmer“):
 * - Regelbesteuerung: automatische Fixkosten zählen netto (Vorsteuer wird über die
 *   Umsatzsteuer erstattet und gehört nicht in die EÜR); `grossAmount` hält den
 *   Bruttobetrag. Fixkosten ohne Steuersatz bleiben unverändert.
 * - Kleinunternehmer (§ 19 UStG): brutto, da keine Vorsteuer abziehbar ist.
 * - Pauschalen haben keine Umsatzsteuer und zählen immer mit ihrem Betrag.
 * Die Ist-Buchungen (`entries`) rechnet der Aufrufer auf dieselbe Basis um
 * (Aufstellung: netto bei Regelbesteuerung); Planwerte gelten, wie erfasst.
 */

const datePart = value => value instanceof Date ? assertDateOnly(value) : String(value || '').slice(0, 10);
const cents = value => Math.round((Number(value) + Number.EPSILON) * 100) || 0;
const euros = value => value / 100;
const emptyPart = () => ({ income: 0, expense: 0 });
const MONTH_LABELS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function referenceMonth(year, today) {
  const todayYear = Number(today.slice(0, 4));
  if (year < todayYear) return 12;
  if (year > todayYear) return -1;
  return Number(today.slice(5, 7)) - 1;
}

function vatSplit(gross, taxRate, smallBusiness) {
  if (smallBusiness || taxRate == null || !(Number(taxRate) > 0)) return { netAmount: gross, vatAmount: 0 };
  const vat = Math.round(gross * Number(taxRate) / (100 + Number(taxRate)) * 100) / 100;
  return { netAmount: Math.round((gross - vat) * 100) / 100, vatAmount: vat };
}

/**
 * @param {import('./euerProjection').EuerProjectionInput} input
 * @returns {import('./euerProjection').EuerProjection}
 */
export function projectEuerYear({
  year, today, entries = [], recurringExpenses = [], runs = [], plans = [], allowanceSeries = [],
  smallBusiness = false, incomeProjection = { enabled: false, months: 3 },
}) {
  const todayKey = assertDateOnly(today, 'Bezugsdatum');
  const current = referenceMonth(year, todayKey);
  const months = Array.from({ length: 12 }, (_, month) => ({ month, actual: emptyPart(), auto: emptyPart(), manual: emptyPart() }));
  const autoItems = [];
  const notes = [];

  // Ist wie in der EÜR-Ansicht: Jahr über euerYear bzw. Buchungsdatum, Monat über das Buchungsdatum.
  for (const entry of entries) {
    if ((entry.status || 'active') !== 'active') continue;
    const date = datePart(entry.entryDate);
    const attributed = entry.euerYear == null ? Number(date.slice(0, 4)) : Number(entry.euerYear);
    if (attributed !== year) continue;
    const month = Number(date.slice(5, 7)) - 1;
    if (month < 0 || month > 11) continue;
    months[month].actual[entry.entryType === 'income' ? 'income' : 'expense'] += cents(entry.amount);
  }

  // Künftige Fixkostenfälligkeiten: nur betrieblich, nicht archiviert, nach heute,
  // ohne bestätigte oder übersprungene Läufe (bestätigte stehen bereits im Ist).
  for (const expense of recurringExpenses) {
    if ((expense.scope || 'business') !== 'business' || expense.archivedAt) continue;
    for (const dueDate of dueDates(expense, year, `${year}-01-01`)) {
      if (dueDate <= todayKey) continue;
      const run = runs.find(item => item.expenseId === expense.id && datePart(item.dueDate) === dueDate);
      if (run && run.status !== 'planned') continue;
      const price = expensePrice(expense, dueDate);
      const grossCents = cents(price.amount);
      if (grossCents <= 0) continue;
      const month = Number(dueDate.slice(5, 7)) - 1;
      // Regelbesteuerung: Vorsteuer gehört nicht in die EÜR, es zählt der Nettobetrag.
      // Kleinunternehmer und Fixkosten ohne Steuersatz: Bruttobetrag unverändert.
      const split = vatSplit(euros(grossCents), price.taxRate, smallBusiness);
      const amountCents = cents(split.netAmount);
      months[month].auto.expense += amountCents;
      autoItems.push({ id: `recurring:${expense.id}:${dueDate}`, source: 'recurring_expense', sourceId: expense.id, entryType: 'expense', date: dueDate, month,
        description: expense.name, category: expense.category || null, amount: euros(amountCents), grossAmount: euros(grossCents), due: false, ...split });
    }
  }

  // Zeitanteilige Pauschalen: Monate ohne Buchung (aktiv oder storniert) der Reihe.
  for (const series of allowanceSeries) {
    if (Number(series.year) !== year || series.cancelledAt) continue;
    if (getAllowanceDefinition(series.allowanceKind)?.scope === 'income_tax') continue;
    for (const item of openSeriesMonths(series, entries)) {
      const month = item.month - 1;
      const amountCents = cents(item.amount);
      months[month].auto.expense += amountCents;
      autoItems.push({ id: `allowance:${series.id}:${item.month}`, source: 'allowance', sourceId: series.id, entryType: 'expense', date: item.date, month,
        description: series.description, category: 'allowance', amount: euros(amountCents), due: item.date <= todayKey, netAmount: euros(amountCents), vatAmount: 0 });
    }
  }

  // Optionale Einnahmen-Hochrechnung aus abgeschlossenen Ist-Monaten des Jahres.
  let incomeBasis = null;
  const sampleSize = Math.max(1, Math.min(12, Number(incomeProjection?.months) || 3));
  if (incomeProjection?.enabled) {
    const completed = Math.min(current, 12);
    if (current < 0 || current >= 12) {
      notes.push(current < 0 ? 'Für ein künftiges Jahr gibt es noch keine Ist-Monate für eine Hochrechnung.' : 'Das Jahr ist abgeschlossen; es wird nichts hochgerechnet.');
    } else if (completed === 0) {
      notes.push('Im Januar gibt es noch keinen abgeschlossenen Monat für eine Hochrechnung.');
    } else {
      const sample = months.slice(Math.max(0, completed - sampleSize), completed);
      const averageCents = Math.round(sample.reduce((sum, item) => sum + item.actual.income, 0) / sample.length);
      incomeBasis = { months: sample.map(item => item.month), average: euros(averageCents), requestedMonths: sampleSize };
      for (let month = current; month < 12; month += 1) {
        // Laufender Monat: nur der noch fehlende Teil bis zum Durchschnitt.
        const value = month === current ? Math.max(0, averageCents - months[month].actual.income) : averageCents;
        if (value <= 0) continue;
        months[month].auto.income += value;
        autoItems.push({ id: `income-average:${month}`, source: 'income_average', sourceId: null, entryType: 'income', date: monthEndDate(year, month + 1), month,
          description: month === current ? `Hochrechnung ${MONTH_LABELS[month]} (Rest bis Durchschnitt)` : `Hochrechnung ${MONTH_LABELS[month]}`,
          category: 'other_income', amount: euros(value), due: false, netAmount: smallBusiness ? euros(value) : null, vatAmount: smallBusiness ? 0 : null });
      }
    }
  }

  const manualItems = [];
  for (const plan of plans) {
    const date = datePart(plan.date);
    if (Number(date.slice(0, 4)) !== year) continue;
    const month = Number(date.slice(5, 7)) - 1;
    const type = plan.entryType === 'income' ? 'income' : 'expense';
    months[month].manual[type] += cents(plan.amount);
    manualItems.push({ ...plan, date, month });
  }

  // Planwerte, die einem automatischen Posten im selben Monat entsprechen, würden doppelt zählen.
  const overlaps = [];
  for (const plan of manualItems) {
    const match = autoItems.find(item => item.month === plan.month && item.entryType === plan.entryType
      && cents(item.amount) === cents(plan.amount) && item.source !== 'income_average');
    if (match) overlaps.push({ planId: plan.id, autoId: match.id,
      message: `Planwert „${plan.description}“ entspricht im ${MONTH_LABELS[plan.month]} dem automatisch berücksichtigten Posten „${match.description}“ und zählt dadurch doppelt.` });
  }

  const sumPart = key => months.reduce((total, item) => ({ income: total.income + item[key].income, expense: total.expense + item[key].expense }), emptyPart());
  const finalize = part => ({ income: euros(part.income), expense: euros(part.expense), profit: euros(part.income - part.expense) });
  const actual = sumPart('actual');
  const auto = sumPart('auto');
  const manual = sumPart('manual');
  const total = { income: actual.income + auto.income + manual.income, expense: actual.expense + auto.expense + manual.expense };

  return {
    year, today: todayKey, currentMonth: current,
    months: months.map(item => {
      const sum = { income: item.actual.income + item.auto.income + item.manual.income, expense: item.actual.expense + item.auto.expense + item.manual.expense };
      return { month: item.month, actual: finalize(item.actual), auto: finalize(item.auto), manual: finalize(item.manual), total: finalize(sum) };
    }),
    totals: { actual: finalize(actual), auto: finalize(auto), manual: finalize(manual), total: finalize(total) },
    autoItems: autoItems.sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description, 'de')),
    manualItems,
    incomeBasis,
    overlaps,
    notes,
  };
}
