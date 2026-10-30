/**
 * Zentraler Katalog und Rechenkern für Pauschalen und Abzüge.
 *
 * SoloOffice liefert bewusst keine gesetzlichen Werte vor (docs/steuern-abgaben.md).
 * Jede Definition enthält nur Bezeichnung, Rechenweg, kurzen Hinweis und amtliche
 * Quellen. `suggestions` ist für spätere Vorschlagswerte vorgesehen
 * ({ year, values, source, asOf }) und bleibt leer, bis eine Entscheidung vorliegt.
 */

export const ALLOWANCE_METHODS = Object.freeze(['time_proportional', 'per_unit', 'one_time']);

const law = section => ({ label: `§ ${section} EStG`, url: `https://www.gesetze-im-internet.de/estg/__${section}.html` });
const bmfHandbooks = { label: 'BMF-Handbücher', url: 'https://www.bundesfinanzministerium.de/Web/DE/Service/Publikationen/AMTHB/amthb.htm' };

/** @type {readonly import('./allowances').AllowanceDefinition[]} */
export const ALLOWANCE_CATALOG = Object.freeze([
  {
    kind: 'home_office_day', label: 'Homeoffice-Tagespauschale', scope: 'euer', methods: ['per_unit'],
    calculation: 'Tage × Tagessatz, optional mit Jahresobergrenze',
    hint: 'Für Tage, an denen Sie überwiegend zu Hause arbeiten. Nicht für Monate mit Arbeitszimmer-Pauschale.',
    lines: [{ key: 'days', label: 'Tage', rateLabel: 'Tagessatz (EUR)' }],
    capUnitsLabel: 'Höchstens Tage im Jahr', capAmount: true, singlePerPeriod: true, excludes: ['work_room_flat'],
    keywords: ['homeoffice', 'home-office', 'home office', 'häusliches arbeiten', 'häusliche arbeit'],
    sources: [law(4), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'work_room_flat', label: 'Arbeitszimmer-Jahrespauschale', scope: 'euer', methods: ['time_proportional'],
    calculation: 'Jahresbetrag ÷ 12 × Monate mit Voraussetzungen',
    hint: 'Für ein häusliches Arbeitszimmer als Mittelpunkt der Tätigkeit. Monate ohne Voraussetzungen zählen nicht.',
    lines: [], capAmount: false, singlePerPeriod: true, excludes: ['home_office_day'],
    keywords: ['arbeitszimmer'],
    sources: [law(4), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'commute', label: 'Fahrten Wohnung und Betriebsstätte', scope: 'euer', methods: ['per_unit'],
    calculation: 'Arbeitstage × Entfernungs-km × Satz je km, optional mit Höchstbetrag',
    hint: 'Entfernungspauschale für Fahrten zur ersten Betriebsstätte. Satz und Höchstbetrag selbst prüfen.',
    lines: [{ key: 'km', label: 'Entfernungs-km', multiplierLabel: 'Arbeitstage', rateLabel: 'Satz je km (EUR)' }],
    capAmount: true, singlePerPeriod: true, excludes: [],
    keywords: ['entfernungspauschale', 'pendlerpauschale', 'fahrten wohnung', 'wohnung und betriebsstätte', 'wohnung-betriebsstätte'],
    sources: [law(4), law(9), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'business_trip_km', label: 'Kilometerpauschale Geschäftsreisen', scope: 'euer', methods: ['per_unit'],
    calculation: 'Gefahrene km × Satz je km',
    hint: 'Für betriebliche Fahrten mit dem privaten Fahrzeug, z. B. zu Kunden. Fahrtenaufstellung aufbewahren.',
    lines: [{ key: 'km', label: 'Gefahrene km', rateLabel: 'Satz je km (EUR)' }],
    capAmount: false, singlePerPeriod: false, excludes: [],
    keywords: ['kilometerpauschale', 'dienstreise', 'geschäftsreise', 'reisekilometer'],
    sources: [law(9), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'meals', label: 'Verpflegungsmehraufwand', scope: 'euer', methods: ['per_unit'],
    calculation: 'Tage je Stufe × Satz der Stufe',
    hint: 'Für betrieblich veranlasste Abwesenheiten. Sätze je Stufe aus der amtlichen Übersicht selbst eintragen.',
    lines: [
      { key: 'partial', label: 'Tage über 8 Std. sowie An- und Abreisetage', rateLabel: 'Satz je Tag (EUR)' },
      { key: 'full', label: 'Tage mit 24 Std. Abwesenheit', rateLabel: 'Satz je Tag (EUR)' },
    ],
    capAmount: false, singlePerPeriod: false, excludes: [],
    keywords: ['verpflegung'],
    sources: [law(4), law(9), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'custom', label: 'Eigene Pauschale', scope: 'euer', methods: ['time_proportional', 'per_unit', 'one_time'],
    calculation: 'zeitanteilig, pro Einheit oder einmalig',
    hint: 'Für weitere Pauschalen mit eigener Bezeichnung. Grundlage und Nachweis selbst prüfen.',
    lines: [{ key: 'units', label: 'Anzahl', rateLabel: 'Satz je Einheit (EUR)' }],
    capAmount: true, singlePerPeriod: false, excludes: [], keywords: [],
    sources: [law(4), bmfHandbooks], suggestions: [],
  },
  {
    kind: 'provision', label: 'Weitere Vorsorgeaufwendungen', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Gezahlter Betrag',
    hint: 'Z. B. Rürup- oder Haftpflichtbeiträge. Kranken-, Pflege-, Renten- und Arbeitslosenversicherung stehen unter Private Abgaben.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [],
    keywords: ['krankenversicherung', 'pflegeversicherung', 'rentenversicherung', 'arbeitslosenversicherung', 'rürup', 'vorsorge'],
    sources: [law(10)], suggestions: [],
  },
  {
    kind: 'donations', label: 'Spenden und Mitgliedsbeiträge', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Gezahlter Betrag', hint: 'Zuwendungsbestätigung aufbewahren.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [], keywords: ['spende'],
    sources: [law('10b')], suggestions: [],
  },
  {
    kind: 'church_tax', label: 'Kirchensteuer', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Gezahlter Betrag', hint: 'Gezahlte abzüglich erstatteter Kirchensteuer.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [], keywords: ['kirchensteuer'],
    sources: [law(10)], suggestions: [],
  },
  {
    kind: 'childcare', label: 'Kinderbetreuungskosten', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Gezahlter Betrag', hint: 'Nur unbar gezahlte Beträge mit Rechnung.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [], keywords: ['kinderbetreuung', 'kita'],
    sources: [law(10)], suggestions: [],
  },
  {
    kind: 'household_services', label: 'Haushaltsnahe Dienst- und Handwerkerleistungen', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Arbeitskosten laut Rechnung', hint: 'Steuerermäßigung, kein Abzug vom Gewinn. Nur Arbeitskosten, unbar gezahlt.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [], keywords: ['haushaltsnah', 'handwerkerleistung'],
    sources: [law('35a')], suggestions: [],
  },
  {
    kind: 'other_income_tax', label: 'Sonstiges für die Einkommensteuer', scope: 'income_tax', methods: ['one_time'],
    calculation: 'Gezahlter Betrag', hint: 'Für weitere private Posten, die nicht in die EÜR gehören.',
    lines: [], capAmount: false, singlePerPeriod: false, excludes: [], keywords: [],
    sources: [law(10)], suggestions: [],
  },
]);

const catalogByKind = new Map(ALLOWANCE_CATALOG.map(item => [item.kind, item]));
export const EUER_ALLOWANCE_KINDS = Object.freeze(ALLOWANCE_CATALOG.filter(item => item.scope === 'euer').map(item => item.kind));
export const INCOME_TAX_ITEM_KINDS = Object.freeze(ALLOWANCE_CATALOG.filter(item => item.scope === 'income_tax').map(item => item.kind));

export function getAllowanceDefinition(kind) {
  return catalogByKind.get(kind) || null;
}

const toCents = value => Math.round((Number(value) + Number.EPSILON) * 100);
const fromCents = cents => cents / 100;
const pad = value => String(value).padStart(2, '0');

export function monthEndDate(year, month) {
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
}

function validMonth(value) {
  return Number.isInteger(value) && value >= 1 && value <= 12;
}

/**
 * Teilt einen Jahresbetrag zeitanteilig auf die Monate fromMonth..toMonth auf.
 * Anteiliger Betrag = Jahresbetrag × Monate / 12 (auf Cent gerundet). Jeder Monat
 * erhält den abgerundeten Centbetrag, Restcents gehen in den letzten Monat.
 */
export function splitAnnualAmount(annualAmount, fromMonth, toMonth) {
  const annualCents = toCents(annualAmount);
  if (!Number.isFinite(annualCents) || annualCents <= 0) throw new RangeError('Der Jahresbetrag muss größer als 0 sein.');
  if (!validMonth(fromMonth) || !validMonth(toMonth) || toMonth < fromMonth) throw new RangeError('Der Zeitraum ist ungültig.');
  const count = toMonth - fromMonth + 1;
  const totalCents = Math.round(annualCents * count / 12);
  const baseCents = Math.floor(totalCents / count);
  const months = [];
  for (let month = fromMonth; month <= toMonth; month += 1) {
    const cents = month === toMonth ? totalCents - baseCents * (count - 1) : baseCents;
    months.push({ month, amount: fromCents(cents) });
  }
  return { total: fromCents(totalCents), monthCount: count, months };
}

/**
 * Pro-Einheit-Berechnung. Die Jahresobergrenze für Einheiten gilt nur bei genau
 * einer Position; `usedUnits`/`usedAmount` sind bereits erfasste Werte desselben
 * Jahres, damit Grenzen über mehrere Monatsposten hinweg wirken.
 */
export function calculatePerUnit({ lines = [], capUnits = null, capAmount = null, usedUnits = 0, usedAmount = 0 } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) throw new RangeError('Mindestens eine Position ist erforderlich.');
  const normalized = lines.map(line => {
    const quantity = Number(line.quantity);
    const multiplier = line.multiplier == null || line.multiplier === '' ? 1 : Number(line.multiplier);
    const rate = Number(line.rate);
    if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(multiplier) || multiplier < 0 || !Number.isFinite(rate) || rate < 0) {
      throw new RangeError('Anzahl und Satz müssen Zahlen ab 0 sein.');
    }
    return { ...line, quantity, multiplier, rate };
  });
  const rawUnits = normalized.reduce((sum, line) => sum + line.quantity, 0);
  let countedUnits = rawUnits;
  let cappedByUnits = false;
  if (capUnits != null && capUnits !== '') {
    if (normalized.length !== 1) throw new RangeError('Eine Tagesgrenze ist nur bei einer Position möglich.');
    const available = Math.max(0, Number(capUnits) - Math.max(0, Number(usedUnits) || 0));
    if (rawUnits > available) { countedUnits = available; cappedByUnits = true; }
  }
  const rawCents = normalized.reduce((sum, line) => sum + Math.round(line.quantity * line.multiplier * line.rate * 100), 0);
  let cents = normalized.length === 1 && cappedByUnits
    ? Math.round(countedUnits * normalized[0].multiplier * normalized[0].rate * 100)
    : rawCents;
  let cappedByAmount = false;
  if (capAmount != null && capAmount !== '') {
    const availableCents = Math.max(0, toCents(capAmount) - Math.max(0, toCents(usedAmount || 0)));
    if (cents > availableCents) { cents = availableCents; cappedByAmount = true; }
  }
  return { rawUnits, countedUnits, rawAmount: fromCents(rawCents), amount: fromCents(cents), cappedByUnits, cappedByAmount };
}

const normalizeText = value => String(value || '').toLocaleLowerCase('de-DE');

/** Ordnet ältere oder frei benannte Posten anhand der Bezeichnung einer Art zu. */
export function inferAllowanceKind(item) {
  if (item?.allowanceKind && catalogByKind.has(item.allowanceKind) && item.allowanceKind !== 'custom') return item.allowanceKind;
  const text = normalizeText(item?.description ?? item?.name);
  const match = ALLOWANCE_CATALOG.find(definition => definition.keywords.some(word => text.includes(word)));
  return match?.kind || item?.allowanceKind || null;
}

function dateKey(value) {
  if (value instanceof Date) return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  return String(value || '').slice(0, 10);
}

/** Monate einer zeitanteiligen Reihe, für die noch keine Buchung (aktiv oder storniert) existiert. */
export function openSeriesMonths(series, entries = []) {
  if (!series || series.cancelledAt) return [];
  const split = splitAnnualAmount(series.annualAmount, series.fromMonth, series.toMonth);
  const booked = new Set(entries
    .filter(entry => entry.allowanceSeriesId === series.id)
    .map(entry => Number(dateKey(entry.entryDate).slice(5, 7))));
  return split.months
    .filter(item => !booked.has(item.month))
    .map(item => ({ ...item, date: monthEndDate(series.year, item.month) }));
}

/** Offene Monate, deren Monatsende erreicht ist und die deshalb gebucht werden können. */
export function dueSeriesMonths(series, entries, today) {
  return openSeriesMonths(series, entries).filter(item => item.date <= today);
}

const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/** Formatiert eine Monatsmenge kompakt, z. B. „Juli bis Dezember“ oder „März, Mai“. */
export function formatMonthSet(months) {
  const sorted = [...new Set(months)].sort((a, b) => a - b);
  const ranges = [];
  for (const month of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === month - 1) last[1] = month; else ranges.push([month, month]);
  }
  return ranges.map(([from, to]) => from === to ? MONTH_NAMES[from - 1]
    : to === from + 1 ? `${MONTH_NAMES[from - 1]}, ${MONTH_NAMES[to - 1]}` : `${MONTH_NAMES[from - 1]} bis ${MONTH_NAMES[to - 1]}`).join(', ');
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

function entryCoverage(entry, year) {
  const date = dateKey(entry.entryDate);
  if (Number(date.slice(0, 4)) !== year && Number(entry.euerYear) !== year) return [];
  const details = entry.allowanceDetails || null;
  const month = Number(date.slice(5, 7));
  if (details?.period === 'year') {
    const from = Number(String(details.from || '').slice(5, 7)) || 1;
    const to = Number(String(details.to || '').slice(5, 7)) || 12;
    return range(from, Math.max(from, to));
  }
  if (details?.period === 'month' || details?.period === 'date' || entry.allowanceSeriesId) return [month];
  // Ältere Jahresposten stehen zum 31.12. und gelten für das ganze Jahr bzw. den
  // in der Tagesberechnung gespeicherten Zeitraum.
  if (date.endsWith('-12-31') && /Jahresansatz|Steuerjahr/.test(entry.notes || '')) {
    const basis = /Tagesberechnung \(SoloOffice\): (\{.*\})/.exec(entry.notes || '');
    if (basis) {
      try {
        const parsed = JSON.parse(basis[1]);
        if (parsed.mode === 'weekly') return range(Number(parsed.from.slice(5, 7)), Number(parsed.to.slice(5, 7)));
      } catch { /* ungültige Altangabe: ganzes Jahr */ }
    }
    return range(1, 12);
  }
  return [month];
}

function entryUnits(entry) {
  const details = entry.allowanceDetails;
  if (details && Number.isFinite(Number(details.units))) return Number(details.units);
  const basis = /Tagesberechnung \(SoloOffice\): (\{.*\})/.exec(entry.notes || '');
  if (basis) {
    try { return Number(JSON.parse(basis[1]).days) || 0; } catch { return 0; }
  }
  return 0;
}

const defaultFormatAmount = amount => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(amount);

/**
 * Erzeugt ruhige Prüfhinweise (keine Sperre) für Pauschalen eines Jahres:
 * Ausschlüsse, doppelte Erfassung, überschrittene Obergrenzen und Posten, die
 * nur in die Einkommensteuer gehören.
 */
export function detectAllowanceIssues({ year, entries = [], series = [], recurringExpenses = [], runs = [], plans = [], formatAmount = defaultFormatAmount } = {}) {
  const sources = [];
  const runExpense = new Map(runs.map(run => [run.id, run.expenseId]));
  const activeSeries = series.filter(item => Number(item.year) === year && !item.cancelledAt);
  for (const item of activeSeries) {
    sources.push({ key: `series:${item.id}`, kind: item.allowanceKind === 'custom' ? inferAllowanceKind(item) || 'custom' : item.allowanceKind,
      label: `„${item.description}“ (${item.labelSuffix || 'zeitanteilig'})`, months: range(item.fromMonth, item.toMonth), description: item.description, monthly: true });
  }
  for (const entry of entries) {
    if ((entry.status || 'active') !== 'active' || entry.entryType !== 'expense' || entry.category !== 'allowance') continue;
    if (entry.allowanceSeriesId) continue; // über die Reihe abgedeckt
    const months = entryCoverage(entry, year);
    if (!months.length) continue;
    const fromExpense = entry.sourceType === 'recurring_expense' ? runExpense.get(entry.sourceId) : null;
    if (fromExpense) {
      continue; // als Fixkostenvorlage unten erfasst
    }
    sources.push({ key: `entry:${entry.id}`, kind: inferAllowanceKind(entry), label: `„${entry.description}“ (${entry.labelSuffix || (months.length === 12 ? 'Jahresposten' : 'Buchung')})`,
      months, description: entry.description, amount: Number(entry.amount), entry });
  }
  for (const expense of recurringExpenses) {
    if ((expense.scope || 'business') !== 'business') continue;
    const kind = inferAllowanceKind({ description: expense.name, allowanceKind: null });
    if (expense.category !== 'allowance' && !kind) continue;
    const months = new Set();
    const start = dateKey(expense.startDate);
    const end = expense.endDate ? dateKey(expense.endDate) : null;
    for (let month = 1; month <= 12; month += 1) {
      const first = `${year}-${pad(month)}-01`;
      const last = monthEndDate(year, month);
      if (start <= last && (!end || end > first) && !expense.archivedAt) months.add(month);
    }
    for (const run of runs) {
      if (run.expenseId === expense.id && run.status === 'confirmed' && dateKey(run.dueDate).startsWith(`${year}-`)) months.add(Number(dateKey(run.dueDate).slice(5, 7)));
    }
    if (!months.size) continue;
    sources.push({ key: `expense:${expense.id}`, kind: kind || 'custom', label: `„${expense.name}“ (Fixkosten)`, months: [...months], description: expense.name, monthly: true });
  }
  for (const plan of plans) {
    if (plan.entryType !== 'expense') continue;
    const kind = inferAllowanceKind(plan);
    if (plan.category !== 'allowance' && !kind) continue;
    const date = dateKey(plan.date);
    if (!date.startsWith(`${year}-`)) continue;
    sources.push({ key: `plan:${plan.id}`, kind: kind || 'custom', label: `„${plan.description}“ (Planwert)`, months: [Number(date.slice(5, 7))], description: plan.description, amount: Number(plan.amount) });
  }

  const issues = [];
  const seen = new Set();
  const push = issue => { if (!seen.has(issue.id)) { seen.add(issue.id); issues.push(issue); } };

  // Ausschlüsse, z. B. Homeoffice-Tagespauschale neben Arbeitszimmer im selben Monat.
  for (const definition of ALLOWANCE_CATALOG) {
    for (const excluded of definition.excludes) {
      if (definition.kind > excluded) continue;
      const left = sources.filter(source => source.kind === definition.kind);
      const right = sources.filter(source => source.kind === excluded);
      const overlap = new Set();
      const keys = new Set();
      left.forEach(a => right.forEach(b => a.months.filter(month => b.months.includes(month)).forEach(month => { overlap.add(month); keys.add(a.key); keys.add(b.key); })));
      if (overlap.size) {
        push({ id: `exclusion:${definition.kind}:${excluded}:${[...keys].sort().join(':')}`, type: 'exclusion', kinds: [definition.kind, excluded], months: [...overlap].sort((a, b) => a - b),
          message: `${definition.label} und ${getAllowanceDefinition(excluded).label} überschneiden sich (${formatMonthSet([...overlap])}). Für denselben Zeitraum kommt in der Regel nur eine der beiden in Betracht.` });
      }
    }
  }

  // Doppelte Erfassung: Arten mit einem Ansatz je Zeitraum dürfen je Monat nur aus
  // einer Quelle stammen; ein Hinweis je Art fasst alle beteiligten Posten zusammen.
  const listLabels = labels => labels.length <= 1 ? labels.join('')
    : labels.length <= 4 ? `${labels.slice(0, -1).join(', ')} und ${labels.at(-1)}`
      : `${labels.slice(0, 3).join(', ')} und ${labels.length - 3} weitere`;
  for (const definition of ALLOWANCE_CATALOG.filter(item => item.singlePerPeriod)) {
    const ofKind = sources.filter(source => source.kind === definition.kind);
    const involved = new Set();
    const months = new Set();
    for (let month = 1; month <= 12; month += 1) {
      const covering = ofKind.filter(source => source.months.includes(month));
      if (covering.length < 2) continue;
      months.add(month);
      covering.forEach(source => involved.add(source));
    }
    if (!involved.size) continue;
    const labels = [...involved].map(source => source.label);
    push({ id: `duplicate:${definition.kind}:${[...involved].map(source => source.key).sort().join(':')}`, type: 'duplicate', kinds: [definition.kind], months: [...months],
      message: `${definition.label} ist mehrfach erfasst: ${listLabels(labels)}. Für ${formatMonthSet([...months])} würde sie dadurch doppelt zählen. Bitte prüfen, welcher Posten bleiben soll.` });
  }
  // Übrige Arten: gleiche Bezeichnung und gleicher Betrag im selben Monat aus zwei Quellen.
  for (let i = 0; i < sources.length; i += 1) {
    for (let j = i + 1; j < sources.length; j += 1) {
      const a = sources[i];
      const b = sources[j];
      if (a.kind !== b.kind || getAllowanceDefinition(a.kind)?.singlePerPeriod) continue;
      const overlap = a.months.filter(month => b.months.includes(month));
      const sameText = normalizeText(a.description).replace(/\d{4}/g, '').trim() === normalizeText(b.description).replace(/\d{4}/g, '').trim();
      const sameAmount = a.amount != null && b.amount != null && Math.abs(a.amount - b.amount) < 0.005;
      if (!overlap.length || !sameText || !sameAmount) continue;
      push({ id: `duplicate:${[a.key, b.key].sort().join(':')}`, type: 'duplicate', kinds: [a.kind || 'custom'], months: overlap,
        message: `${a.label} und ${b.label} sind mit gleichem Betrag im selben Zeitraum erfasst (${formatMonthSet(overlap)}). Bitte prüfen, ob ein Posten doppelt zählt.` });
    }
  }

  // Jahresobergrenzen, die der Nutzer selbst eingetragen hat.
  const capped = new Map();
  for (const source of sources) {
    const details = source.entry?.allowanceDetails;
    if (!source.entry || !source.kind) continue;
    const current = capped.get(source.kind) || { units: 0, amount: 0, capUnits: null, capAmount: null };
    current.units += entryUnits(source.entry);
    current.amount += Number(source.entry.amount) || 0;
    if (details?.capUnits != null) current.capUnits = Math.max(current.capUnits ?? 0, Number(details.capUnits));
    if (details?.capAmount != null) current.capAmount = Math.max(current.capAmount ?? 0, Number(details.capAmount));
    capped.set(source.kind, current);
  }
  for (const [kind, value] of capped) {
    const label = getAllowanceDefinition(kind)?.label || 'Pauschale';
    if (value.capUnits != null && value.units > value.capUnits) {
      push({ id: `cap-units:${kind}`, type: 'cap', kinds: [kind], months: [],
        message: `${label}: Für ${year} sind ${value.units} Tage erfasst, Ihre eingetragene Obergrenze liegt bei ${value.capUnits} Tagen.` });
    }
    if (value.capAmount != null && value.amount > value.capAmount + 0.005) {
      push({ id: `cap-amount:${kind}`, type: 'cap', kinds: [kind], months: [],
        message: `${label}: Für ${year} sind ${formatAmount(value.amount)} erfasst, Ihr eingetragener Höchstbetrag liegt bei ${formatAmount(value.capAmount)}.` });
    }
  }

  // Private Posten, die versehentlich als EÜR-Pauschale erfasst wurden.
  for (const source of sources) {
    if (getAllowanceDefinition(source.kind)?.scope !== 'income_tax') continue;
    push({ id: `income-tax:${source.key}`, type: 'income_tax_only', kinds: [source.kind], months: source.months,
      message: `${source.label} steht in der EÜR. Posten wie „${getAllowanceDefinition(source.kind).label}“ gehören in der Regel nur in die Einkommensteuererklärung, nicht zu den Betriebsausgaben.` });
  }
  return issues;
}
