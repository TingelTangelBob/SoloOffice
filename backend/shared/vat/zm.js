/**
 * Zusammenfassende Meldung (§ 18a UStG) aus Ausgangsrechnungen (SO-104).
 *
 * - Sonstige Leistungen an EU-Unternehmen (§ 3a Abs. 2) werden je Kalendervierteljahr gemeldet,
 *   Abgabe bis zum 25. Tag nach Quartalsende, ohne Bagatellgrenze (§ 18a Abs. 2).
 * - Innergemeinschaftliche Lieferungen ebenfalls, ab 50.000 € im Quartal aber monatlich (§ 18a Abs. 1).
 * - Kleinunternehmer nach § 19 melden nicht (§ 18a Abs. 4).
 * - Je USt-IdNr. und Art der Leistung die Summe der Bemessungsgrundlagen (§ 18a Abs. 7) in vollen Euro;
 *   Gutschriften mindern im Quartal ihrer Ausstellung (eine Berichtigung früherer Quartale bleibt Handarbeit).
 *
 * CSV-Format der BZSt-Importfunktion: CSV-Version 3.0, UTF-8, Komma als Trennzeichen,
 * USt-IdNr. mit Länderpräfix (Griechenland „EL“), Summe als ganze Zahl, Art D/L/S.
 */
import { calculateDocumentMoney } from '../../utils/documentMoney.js';
import { countryCodeOf, invoiceVatTreatmentInfo, splitVatId } from './treatment.js';

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
/** Kaufmännisch auf volle Euro, symmetrisch für negative Beträge. */
const wholeEuro = value => Math.sign(value) * Math.round(Math.abs(Number(value)) + Number.EPSILON);
const pad = value => String(value).padStart(2, '0');
const GOODS_MONTHLY_LIMIT = 50000;

export const ZM_CSV_VERSION = '3.0';

function quarterOf(date) {
  const month = Number(date.slice(5, 7));
  return Math.floor((month - 1) / 3) + 1;
}

/** 25. Tag nach Ablauf des Quartals (ohne Verschiebung auf Werktage). */
export function zmDueDate(year, quarter) {
  const endMonth = quarter * 3;
  const nextYear = endMonth === 12 ? year + 1 : year;
  const nextMonth = endMonth === 12 ? 1 : endMonth + 1;
  return `${nextYear}-${pad(nextMonth)}-25`;
}

function zeroNet(invoice) {
  try {
    const money = calculateDocumentMoney({ ...invoice, items: Array.isArray(invoice.items) ? invoice.items : [] },
      { documentType: invoice.documentType || 'invoice', allowIncomplete: true });
    const bucket = money.taxBreakdown['0'] ?? money.taxBreakdown[0];
    return bucket ? round2(bucket.taxableAmount) : 0;
  } catch {
    return null;
  }
}

/**
 * Baut die Meldezeilen eines Jahres. `invoices` sind ausgestellte Rechnungen und Gutschriften
 * mit aufgelöstem `vatTreatment` und `customer` (aus dem Dokument-Snapshot).
 */
export function computeZm({ year, invoices = [], vatStatus = null, now = new Date() } = {}) {
  const today = typeof now === 'string' ? now.slice(0, 10) : now.toISOString().slice(0, 10);
  const quarters = [1, 2, 3, 4].map(quarter => ({
    key: `${year}-Q${quarter}`, quarter, label: `${quarter}. Quartal ${year}`, dueDate: zmDueDate(year, quarter),
    start: `${year}-${pad(quarter * 3 - 2)}-01`, rows: [], invoiceCount: 0, problems: [], warnings: [], state: 'future',
  }));
  for (const quarter of quarters) {
    const end = `${year}-${pad(quarter.quarter * 3)}-31`;
    quarter.state = quarter.start > today ? 'future' : end < today ? 'closed' : 'running';
  }
  if (vatStatus === 'small_business') {
    return { year, applicable: false, reason: 'Als Kleinunternehmer (§ 19 UStG) gibst du keine Zusammenfassende Meldung ab.', quarters, csvVersion: ZM_CSV_VERSION };
  }
  const rowsByQuarter = new Map(quarters.map(quarter => [quarter.quarter, new Map()]));
  for (const invoice of invoices) {
    if (!invoice || invoice.status === 'draft') continue;
    const info = invoiceVatTreatmentInfo(invoice.vatTreatment);
    if (!info?.zmType) continue;
    const credit = invoice.documentType === 'credit_note';
    const date = String((credit ? invoice.issueDate : invoice.serviceDate || invoice.issueDate) || '').slice(0, 10);
    if (!date.startsWith(String(year))) continue;
    const quarter = quarters[quarterOf(date) - 1];
    const label = invoice.invoiceNumber || (credit ? 'Gutschrift' : 'Rechnung');
    const vat = splitVatId(invoice.customer?.taxId);
    const country = countryCodeOf(invoice.customer?.country);
    if (!vat) { quarter.problems.push({ invoiceId: String(invoice.id), invoiceNumber: label, message: 'Beim Kunden fehlt eine gültige EU-USt-IdNr.' }); continue; }
    if (vat.country === 'DE') { quarter.problems.push({ invoiceId: String(invoice.id), invoiceNumber: label, message: 'Eine deutsche USt-IdNr. gehört nicht in die Zusammenfassende Meldung.' }); continue; }
    if (country && country !== vat.country && vat.prefix !== 'XI') quarter.problems.push({ invoiceId: String(invoice.id), invoiceNumber: label, message: `USt-IdNr. (${vat.prefix}) und Land der Anschrift passen nicht zusammen.` });
    const net = zeroNet(invoice);
    if (net === null) { quarter.problems.push({ invoiceId: String(invoice.id), invoiceNumber: label, message: 'Der Rechnungsbetrag lässt sich nicht berechnen.' }); continue; }
    const key = `${vat.formatted}|${info.zmType}`;
    const rows = rowsByQuarter.get(quarter.quarter);
    const row = rows.get(key) || { vatId: vat.formatted, countryCode: vat.prefix, number: vat.number, type: info.zmType,
      customerName: invoice.customer?.name || '', amountExact: 0, amount: 0, invoiceIds: [], invoiceNumbers: [] };
    row.amountExact = round2(row.amountExact + net);
    row.invoiceIds.push(String(invoice.id));
    row.invoiceNumbers.push(label);
    rows.set(key, row);
    quarter.invoiceCount += 1;
  }
  for (const quarter of quarters) {
    quarter.rows = [...rowsByQuarter.get(quarter.quarter).values()]
      .map(row => ({ ...row, amount: wholeEuro(row.amountExact) }))
      .sort((left, right) => left.vatId.localeCompare(right.vatId) || left.type.localeCompare(right.type));
    const goods = quarter.rows.filter(row => row.type === 'L').reduce((sum, row) => sum + row.amountExact, 0);
    if (goods > GOODS_MONTHLY_LIMIT) quarter.warnings.push('Die innergemeinschaftlichen Lieferungen liegen über 50.000 €. Ab dem Monat der Überschreitung ist die Meldung monatlich abzugeben (§ 18a Abs. 1 UStG).');
    if (quarter.rows.some(row => row.amount < 0)) quarter.warnings.push('Negative Summen entstehen durch Gutschriften. Betrifft eine Gutschrift ein früheres Quartal, ist stattdessen die Meldung dieses Quartals zu berichtigen.');
  }
  return { year, applicable: true, reason: null, quarters, csvVersion: ZM_CSV_VERSION };
}

/** CSV für die Importfunktion im BZStOnline-Portal (CSV-Version 3.0). */
export function zmCsv(quarter) {
  const lines = [`#v${ZM_CSV_VERSION}`, 'Umsatzsteuer-Identifikationsnummer (USt-IdNr.),Summe (Euro),Art der Leistung'];
  for (const row of quarter?.rows || []) lines.push(`${row.vatId},${row.amount},${row.type}`);
  return `${lines.join('\r\n')}\r\n`;
}
