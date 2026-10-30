/**
 * Testnutzer-Szenarien für Pauschalen und EÜR-Prognose. Bezugsdatum ist fest der
 * 30.10.2026. Alle Beträge, Sätze und Grenzen sind von den Testnutzern selbst
 * eingetragene Werte, keine Vorgaben von SoloOffice.
 */
export const TODAY = '2026-10-30';
export const YEAR = 2026;

let counter = 0;
const id = prefix => `${prefix}-${String(++counter).padStart(4, '0')}`;
const monthEnd = month => new Date(Date.UTC(YEAR, month, 0)).toISOString().slice(0, 10);
const pad = value => String(value).padStart(2, '0');

function entry(fields) {
  return { id: id('entry'), entryType: 'expense', category: 'other_expense', taxRate: 0, status: 'active', sourceType: 'manual', notes: '', ...fields };
}

function monthlyExpense(fields) {
  return { id: id('expense'), scope: 'business', interval: 'monthly', intervalCount: 1, intervalUnit: 'months', status: 'active',
    pauses: [], priceChanges: [], endDate: null, cancelledOn: null, taxRate: null, archivedAt: null, ...fields };
}

/** Bestätigte Läufe mit zugehöriger EÜR-Ausgabe (Ist) für die Monate bis einschließlich `untilMonth`. */
function confirmedRuns(expense, day, untilMonth, firstMonth = 1) {
  const runs = [];
  const entries = [];
  for (let month = firstMonth; month <= untilMonth; month += 1) {
    const dueDate = `${YEAR}-${pad(month)}-${pad(day)}`;
    const run = { id: id('run'), expenseId: expense.id, dueDate, status: 'confirmed', amountGross: expense.amountGross };
    runs.push(run);
    entries.push(entry({ entryDate: dueDate, description: expense.name, category: expense.category, amount: expense.amountGross, sourceType: 'recurring_expense', sourceId: run.id }));
  }
  return { runs, entries };
}

/** (a) Solo-Dienstleister mit Homeoffice-Tagen und Fahrten. */
export function scenarioA() {
  const entries = [];
  for (let month = 1; month <= 9; month += 1) {
    entries.push(entry({ entryType: 'income', entryDate: `${YEAR}-${pad(month)}-20`, description: `Honorar ${month}`, category: 'other_income', amount: 4000, sourceType: 'invoice_payment', sourceId: id('invoice') }));
    entries.push(entry({ entryDate: monthEnd(month), description: `Homeoffice-Tagespauschale ${month}/${YEAR}`, category: 'allowance', amount: 72,
      allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month, units: 12, capUnits: 210, lines: [{ key: 'days', label: 'Tage', quantity: 12, rate: 6 }] } }));
  }
  entries.push(entry({ entryType: 'income', entryDate: `${YEAR}-10-15`, description: 'Honorar 10', category: 'other_income', amount: 2500 }));
  entries.push(entry({ entryDate: monthEnd(9), description: `Fahrten Wohnung und Betriebsstätte September ${YEAR}`, category: 'allowance', amount: 45.6,
    allowanceKind: 'commute', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month: 9, units: 15, lines: [{ key: 'km', label: 'Entfernungs-km', quantity: 15, multiplier: 8, rate: 0.38 }] } }));
  entries.push(entry({ entryDate: `${YEAR}-10-03`, description: 'Kilometerpauschale Geschäftsreisen 03.10.2026', category: 'allowance', amount: 36,
    allowanceKind: 'business_trip_km', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'date', units: 120, lines: [{ key: 'km', label: 'Gefahrene km', quantity: 120, rate: 0.3 }] } }));
  const software = monthlyExpense({ name: 'Software-Abo', category: 'software', amountGross: 29.75, taxRate: 19, startDate: `${YEAR}-01-15` });
  const booked = confirmedRuns(software, 15, 10);
  return { year: YEAR, today: TODAY, entries: [...entries, ...booked.entries], recurringExpenses: [software], runs: booked.runs, plans: [], allowanceSeries: [], smallBusiness: false };
}

/** (b) Arbeitszimmer-Jahrespauschale 1.260 € ab 1.7.; Juli bis September sind gebucht. */
export function scenarioB({ bookedMonths = [7, 8, 9] } = {}) {
  const series = { id: id('series'), year: YEAR, allowanceKind: 'work_room_flat', description: `Arbeitszimmer-Jahrespauschale ${YEAR}`, annualAmount: 1260, fromMonth: 7, toMonth: 12, cancelledAt: null, details: { source: 'eigene Aufstellung' } };
  const entries = bookedMonths.map(month => entry({ entryDate: monthEnd(month), description: `${series.description} · Monat ${month}`, category: 'allowance', amount: 105,
    allowanceKind: 'work_room_flat', allowanceMethod: 'time_proportional', allowanceSeriesId: series.id, allowanceDetails: { version: 1, period: 'month', month } }));
  return { year: YEAR, today: TODAY, entries, recurringExpenses: [], runs: [], plans: [], allowanceSeries: [series], smallBusiness: false };
}

/** (c) Kleinunternehmer § 19 mit Fixkosten, Planwerten und Prognose. */
export function scenarioC({ smallBusiness = true } = {}) {
  const rent = monthlyExpense({ name: 'Büromiete', category: 'rent', amountGross: 300, taxRate: 19, startDate: `${YEAR}-01-01` });
  const phone = monthlyExpense({ name: 'Telefon und Internet', category: 'telecommunications', amountGross: 39.9, taxRate: 19, startDate: `${YEAR}-01-01` });
  const rentRuns = confirmedRuns(rent, 1, 10);
  const phoneRuns = confirmedRuns(phone, 1, 10);
  const income = Array.from({ length: 10 }, (_, index) => entry({ entryType: 'income', entryDate: `${YEAR}-${pad(index + 1)}-10`, description: `Kurs ${index + 1}`, category: 'other_income', amount: 1800 }));
  const plans = [
    { id: id('plan'), entryType: 'income', date: `${YEAR}-12-05`, description: 'Workshop Dezember', category: 'other_income', amount: 1200 },
    { id: id('plan'), entryType: 'expense', date: `${YEAR}-11-20`, description: 'Laptop', category: 'office', amount: 899 },
  ];
  return { year: YEAR, today: TODAY, entries: [...income, ...rentRuns.entries, ...phoneRuns.entries], recurringExpenses: [rent, phone],
    runs: [...rentRuns.runs, ...phoneRuns.runs], plans, allowanceSeries: [], smallBusiness };
}

/** (d) Doppelte und ausgeschlossene Pauschalen, wie bei Steffen (Homeoffice monatlich und jährlich je 105 €). */
export function scenarioD() {
  const monthlyHomeOffice = monthlyExpense({ name: 'Homeoffice-Pauschale', category: 'allowance', amountGross: 105, startDate: `${YEAR}-01-31` });
  const yearlyHomeOffice = entry({ entryDate: `${YEAR}-12-31`, description: `Homeoffice-Pauschale ${YEAR}`, category: 'allowance', amount: 105, notes: `Steuerjahr ${YEAR}; Jahresansatz zum 31.12.` });
  const workRoom = { id: id('series'), year: YEAR, allowanceKind: 'work_room_flat', description: `Arbeitszimmer-Jahrespauschale ${YEAR}`, annualAmount: 1260, fromMonth: 7, toMonth: 12, cancelledAt: null };
  const homeDaysMarch = entry({ entryDate: monthEnd(3), description: `Homeoffice-Tagespauschale März ${YEAR}`, category: 'allowance', amount: 720,
    allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month: 3, units: 120, capUnits: 210 } });
  const homeDaysApril = entry({ entryDate: monthEnd(4), description: `Homeoffice-Tagespauschale April ${YEAR}`, category: 'allowance', amount: 660,
    allowanceKind: 'home_office_day', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'month', month: 4, units: 110, capUnits: 210 } });
  const donation = entry({ entryDate: `${YEAR}-05-10`, description: 'Spende Tierheim', category: 'allowance', amount: 50 });
  const tripOne = entry({ entryDate: `${YEAR}-06-03`, description: 'Kilometerpauschale Kunde A', category: 'allowance', amount: 36, allowanceKind: 'business_trip_km', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'date', units: 120 } });
  const tripTwo = entry({ entryDate: `${YEAR}-06-17`, description: 'Kilometerpauschale Kunde B', category: 'allowance', amount: 24, allowanceKind: 'business_trip_km', allowanceMethod: 'per_unit', allowanceDetails: { version: 1, period: 'date', units: 80 } });
  return { year: YEAR, today: TODAY, entries: [yearlyHomeOffice, homeDaysMarch, homeDaysApril, donation, tripOne, tripTwo], recurringExpenses: [monthlyHomeOffice],
    runs: [], plans: [], allowanceSeries: [workRoom], smallBusiness: false };
}

/** (e) Fixkosten mit Vertragsende, Pause, Archiv, übersprungenem und vorab bezahltem Lauf. */
export function scenarioE() {
  const coworking = monthlyExpense({ name: 'Coworking', category: 'rent', amountGross: 250, startDate: `${YEAR}-01-05`, endDate: `${YEAR}-12-01` });
  const cloud = monthlyExpense({ name: 'Cloud-Speicher', category: 'software', amountGross: 50, startDate: `${YEAR}-01-20`, pauses: [{ from: `${YEAR}-11-01`, until: `${YEAR}-11-30` }] });
  const magazine = monthlyExpense({ name: 'Fachzeitschrift', category: 'other_expense', amountGross: 9.9, startDate: `${YEAR}-01-25` });
  const archived = monthlyExpense({ name: 'Altes Hosting', category: 'software', amountGross: 15, startDate: `${YEAR}-01-01`, archivedAt: `${YEAR}-06-30T10:00:00Z`, status: 'ended' });
  const insurance = { ...monthlyExpense({ name: 'Betriebshaftpflicht', category: 'insurance', amountGross: 480, startDate: `${YEAR}-03-01` }), interval: 'yearly', intervalCount: 12 };
  const domain = { ...monthlyExpense({ name: 'Domain', category: 'software', amountGross: 12, startDate: `${YEAR}-12-10` }), interval: 'yearly', intervalCount: 12 };
  const domainRun = { id: id('run'), expenseId: domain.id, dueDate: `${YEAR}-12-10`, status: 'confirmed', amountGross: 12 };
  const plannedCoworking = { id: id('run'), expenseId: coworking.id, dueDate: `${YEAR}-11-05`, status: 'planned', amountGross: 250 };
  const skippedMagazine = { id: id('run'), expenseId: magazine.id, dueDate: `${YEAR}-11-25`, status: 'skipped', amountGross: 9.9 };
  const entries = [entry({ entryDate: `${YEAR}-10-20`, description: 'Domain', category: 'software', amount: 12, sourceType: 'recurring_expense', sourceId: domainRun.id })];
  return { year: YEAR, today: TODAY, entries, recurringExpenses: [coworking, cloud, magazine, archived, insurance, domain],
    runs: [domainRun, plannedCoworking, skippedMagazine], plans: [], allowanceSeries: [], smallBusiness: false };
}
