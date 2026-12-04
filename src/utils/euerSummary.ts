/**
 * EÜR-Aufstellung nach dem Zufluss-Abfluss-Prinzip (§ 4 Abs. 3 EStG).
 *
 * Gespeichert wird je Buchung der Bruttobetrag (`amount`). Daran ändert sich
 * nichts. Diese Funktion zerlegt die Summen nur für die Darstellung:
 *
 * - Regelbesteuerung: Einnahmen und Ausgaben netto; vereinnahmte Umsatzsteuer,
 *   gezahlte Vorsteuer, an das Finanzamt gezahlte und erstattete Umsatzsteuer
 *   erscheinen als eigene Positionen. Der Überschuss enthält alle Positionen:
 *   Einnahmen netto + vereinnahmte USt + Erstattungen − Ausgaben netto
 *   − Vorsteuer − USt-Zahlungen (= alle Zuflüsse minus alle Abflüsse).
 * - Kleinunternehmer (§ 19 UStG): keine Umsatzsteuer auf Einnahmen, kein
 *   Vorsteuerabzug; Ausgaben zählen brutto.
 */
export interface EuerSummaryEntry {
  entryType: 'income' | 'expense';
  category?: string;
  amount: number;
  taxRate?: number | null;
  vatTreatment?: string | null;
  netAmount?: number | null;
  vatAmount?: number | null;
  inputTaxDeductible?: boolean | null;
  status?: string;
  /** Mit einer Anlage verknüpfte Kaufbuchung: Die Anschaffungskosten zählen nur über die AfA. */
  assetPurchase?: boolean;
}

export interface EuerSummary {
  smallBusiness: boolean;
  /** Regelbesteuerung: netto ohne Umsatzsteuer. Kleinunternehmer: Summe der Einnahmen. */
  income: number;
  /** Regelbesteuerung: vereinnahmte Umsatzsteuer aus Einnahmen. */
  vatCollected: number;
  /** Vom Finanzamt erstattete Umsatzsteuer. */
  vatRefunded: number;
  /** Regelbesteuerung: netto ohne abziehbare Vorsteuer. Kleinunternehmer: brutto. */
  expenses: number;
  /** Gezahlte abziehbare Vorsteuer. */
  inputTax: number;
  /** An das Finanzamt gezahlte Umsatzsteuer. */
  vatPaid: number;
  /** Alle Einnahmen einschließlich Umsatzsteuer (Bruttosumme). */
  totalIncome: number;
  /** Aus den Betriebsausgaben herausgenommene Anschaffungskosten verknüpfter Anlagenkäufe (laufen über die AfA). */
  assetPurchases: number;
  /** Abschreibungen (AfA) aus dem Anlagenverzeichnis; nicht in `expenses` enthalten, aber in `totalExpenses` und `profit`. */
  depreciation: number;
  /** Alle Ausgaben einschließlich Vorsteuer, Umsatzsteuerzahlungen und AfA. */
  totalExpenses: number;
  profit: number;
  count: number;
}

const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Kennzeichnet Beträge, deren steuerliche Aufteilung noch nicht sicher feststeht. */
export function hasIncompleteEuerVat(entry: EuerSummaryEntry): boolean {
  if (entry.category === 'vat_payment' || entry.category === 'vat_refund') return false;
  if (!entry.vatTreatment) return true;
  if (entry.vatTreatment === 'exempt' || entry.vatTreatment === 'no_vat') return false;
  if (entry.entryType === 'expense' && entry.inputTaxDeductible == null) return true;
  if (entry.vatTreatment === 'reverse_charge_eu' || entry.vatTreatment === 'reverse_charge_domestic') return false;
  if (entry.vatTreatment !== 'taxable' || entry.netAmount == null || entry.vatAmount == null) return true;
  const net = Number(entry.netAmount);
  const vat = Number(entry.vatAmount);
  return !Number.isFinite(net) || !Number.isFinite(vat) || net < 0 || vat < 0
    || Math.abs(Math.round(net * 100) + Math.round(vat * 100) - Math.round(Number(entry.amount) * 100)) > 1;
}

/** Nur ausdrücklich erfasste und stimmige USt-Werte aufteilen. Ungeklärte Beträge bleiben vorläufig brutto. */
export function splitEuerEntryVat(entry: EuerSummaryEntry): { net: number; vat: number } {
  const gross = cents(Number(entry.amount) || 0);
  if (entry.vatTreatment !== 'taxable' || hasIncompleteEuerVat(entry)) {
    return { net: gross, vat: 0 };
  }
  if (entry.netAmount == null || entry.vatAmount == null) return { net: gross, vat: 0 };
  const net = Number(entry.netAmount);
  const vat = Number(entry.vatAmount);
  if (!Number.isFinite(net) || !Number.isFinite(vat) || net < 0 || vat < 0
    || Math.abs(Math.round(net * 100) + Math.round(vat * 100) - Math.round(gross * 100)) > 1) {
    return { net: gross, vat: 0 };
  }
  return { net: cents(net), vat: cents(gross - cents(net)) };
}

export function summarizeEuer(entries: readonly EuerSummaryEntry[], options: { smallBusiness: boolean; depreciation?: number }): EuerSummary {
  const result: EuerSummary = {
    smallBusiness: options.smallBusiness, income: 0, vatCollected: 0, vatRefunded: 0, expenses: 0, inputTax: 0, vatPaid: 0,
    totalIncome: 0, totalExpenses: 0, assetPurchases: 0, depreciation: 0, profit: 0, count: 0,
  };
  // AfA ist eine Betriebsausgabe ohne Zahlungsfluss (§ 7 EStG) und mindert den Überschuss in beiden Besteuerungsarten.
  result.depreciation = Math.max(0, Number(options.depreciation) || 0);
  result.totalExpenses = result.depreciation;
  for (const entry of entries) {
    if (entry.status === 'voided') continue;
    const gross = Number(entry.amount) || 0;
    result.count += 1;
    if (entry.entryType === 'expense' && entry.assetPurchase && entry.category !== 'vat_payment' && entry.category !== 'vat_refund') {
      // Verknüpfter Anlagenkauf: Nur der Anschaffungskostenanteil fällt heraus (er läuft über die AfA);
      // abziehbare Vorsteuer bleibt Betriebsausgabe im Zahlungsjahr. Kleinunternehmer und nicht abziehbare Vorsteuer: alles.
      const { net } = splitEuerEntryVat(entry);
      const excluded = options.smallBusiness || entry.inputTaxDeductible !== true ? gross : net;
      result.assetPurchases += excluded;
      result.totalExpenses += gross - excluded;
      if (options.smallBusiness) continue;
      if (entry.inputTaxDeductible === true) result.inputTax += cents(gross - excluded);
      continue;
    }
    if (entry.entryType === 'income') result.totalIncome += gross; else result.totalExpenses += gross;
    if (options.smallBusiness) {
      if (entry.entryType === 'income') result.income += gross; else result.expenses += gross;
      continue;
    }
    if (entry.category === 'vat_payment') { result.vatPaid += gross; continue; }
    if (entry.category === 'vat_refund') { result.vatRefunded += gross; continue; }
    const { net, vat } = splitEuerEntryVat(entry);
    if (entry.entryType === 'income') {
      result.income += net;
      result.vatCollected += vat;
    } else if (entry.inputTaxDeductible === false) {
      // Nicht abziehbare Vorsteuer ist Teil der Betriebsausgabe.
      result.expenses += net + vat;
    } else {
      result.expenses += net;
      result.inputTax += vat;
    }
  }
  for (const key of ['income', 'vatCollected', 'vatRefunded', 'expenses', 'inputTax', 'vatPaid', 'totalIncome', 'totalExpenses', 'depreciation', 'assetPurchases'] as const) {
    result[key] = cents(result[key]);
  }
  // Der Gewinn nach § 4 Abs. 3 EStG ist für beide Besteuerungsarten Zufluss minus Abfluss (Bruttomethode):
  // Bei Regelbesteuerung sind vereinnahmte USt und Erstattungen Betriebseinnahmen, gezahlte Vorsteuer und
  // USt-Zahlungen Betriebsausgaben (Anlage EÜR). Die Nettodarstellung oben ist nur eine Aufteilung derselben Summe.
  result.profit = cents(result.totalIncome - result.totalExpenses);
  return result;
}
