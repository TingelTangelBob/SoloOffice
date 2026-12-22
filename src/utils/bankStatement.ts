import type { ParsedImportFile } from './importParser';

/** Eine Zeile des Kontoauszugs. Eingänge sind positiv, Abgänge negativ. */
export interface BankTransaction {
  id: string;
  /** ISO-Datum (JJJJ-MM-TT). */
  date: string;
  amount: number;
  counterparty: string;
  purpose: string;
}

export interface BankStatementResult {
  transactions: BankTransaction[];
  warnings: string[];
  /** Erkannte Spalten, damit die Oberfläche zeigen kann, was gelesen wurde. */
  columns: { date: string; amount: string; counterparty?: string; purpose?: string };
}

const fold = (value: string) => value
  .toLocaleLowerCase('de-DE')
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const DATE_HEADERS = ['buchungstag', 'buchungsdatum', 'datum', 'booking date', 'date', 'valuta', 'wertstellung'];
const AMOUNT_HEADERS = ['betrag', 'umsatz', 'amount', 'betrag eur', 'betrag in eur'];
const DEBIT_HEADERS = ['soll', 'belastung', 'ausgang', 'debit', 'ausgaben'];
const CREDIT_HEADERS = ['haben', 'gutschrift', 'eingang', 'credit', 'einnahmen'];
const COUNTERPARTY_HEADERS = ['name zahlungsbeteiligter', 'zahlungsbeteiligter', 'beguenstigter zahlungspflichtiger', 'beguenstigter', 'auftraggeber', 'empfaenger', 'gegenkonto', 'payee', 'counterparty', 'name', 'partnername'];
const ACCOUNT_HEADERS = ['eigene iban', 'konto iban', 'kontoinhaber iban', 'kontonummer', 'eigene kontonummer', 'account iban', 'account number'];
const TYPE_HEADERS = ['art', 'typ', 'buchungsart', 'einnahme ausgabe', 'einnahme oder ausgabe', 'richtung', 'type'];
const PURPOSE_HEADERS = ['verwendungszweck', 'buchungstext', 'beschreibung', 'details', 'purpose', 'description', 'reference', 'text'];

function findHeader(headers: string[], wanted: string[], exclude: string[] = []) {
  const folded = headers.map(header => [header, fold(header)] as const);
  for (const word of wanted) {
    const exact = folded.find(([header, key]) => key === word && !exclude.includes(header));
    if (exact) return exact[0];
  }
  for (const word of wanted) {
    const partial = folded.find(([header, key]) => key.includes(word) && !exclude.includes(header));
    if (partial) return partial[0];
  }
  return undefined;
}

/** Liest Beträge wie „-1.234,56“, „1,234.56“, „12,00 €“, „12,00-“ oder Zahlen aus Excel. */
export function parseBankAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let text = value.replace(/−/g, '-').replace(/[€\s]|eur/gi, '').replace(/^\+/, '');
  if (!text) return null;
  let negative = false;
  if (text.endsWith('-')) { negative = true; text = text.slice(0, -1); }
  else if (/[sd]$/i.test(text) && /\d/.test(text)) { negative = true; text = text.slice(0, -1); }
  else if (/h$/i.test(text) && /\d/.test(text)) text = text.slice(0, -1);
  if (text.startsWith('-')) { negative = !negative; text = text.slice(1); }
  if (!/^\d[\d.,]*$/.test(text)) return null;
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    normalized = text.replace(/\./g, '');
  } else {
    normalized = text;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Math.round((negative ? -parsed : parsed) * 100) / 100;
}

/** Liest eine Art-Spalte („Einnahme“, „Ausgabe“ …): true = Ausgabe, false = Einnahme, null = unklar. */
function isExpenseLabel(value: unknown): boolean | null {
  const text = fold(String(value ?? ''));
  if (!text) return null;
  if (/^(ausgabe|ausgaben|aufwand|kosten|betriebsausgabe|belastung|soll|expense|debit|s)$/.test(text) || text.startsWith('ausgabe')) return true;
  if (/^(einnahme|einnahmen|ertrag|erloes|betriebseinnahme|gutschrift|haben|income|credit|h)$/.test(text) || text.startsWith('einnahme')) return false;
  return null;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Liest TT.MM.JJJJ, TT.MM.JJ, JJJJ-MM-TT, TT/MM/JJJJ und Excel-Seriennummern. */
export function parseBankDate(value: unknown): string | null {
  if (typeof value === 'number') {
    if (value > 20000 && value < 80000) {
      const date = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
      return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
    }
    return null;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?!\d)/);
  if (match) {
    const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    return validDate(year, Number(match[2]), Number(match[1]));
  }
  return null;
}

function validDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function hashText(text: string) {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  return hash.toString(36);
}

/** Wandelt eine eingelesene Tabelle in Kontoumsätze um. Wirft einen verständlichen Fehler, wenn Spalten fehlen. */
export function parseBankStatement(parsed: Pick<ParsedImportFile, 'headers' | 'rows'>): BankStatementResult {
  const headers = parsed.headers;
  const dateHeader = findHeader(headers, DATE_HEADERS);
  const amountHeader = findHeader(headers, AMOUNT_HEADERS);
  const debitHeader = amountHeader ? undefined : findHeader(headers, DEBIT_HEADERS);
  const creditHeader = amountHeader ? undefined : findHeader(headers, CREDIT_HEADERS, debitHeader ? [debitHeader] : []);
  if (!dateHeader) throw new Error('In der Datei wurde keine Datumsspalte gefunden (z. B. „Buchungstag“).');
  if (!amountHeader && !debitHeader && !creditHeader) throw new Error('In der Datei wurde keine Betragsspalte gefunden (z. B. „Betrag“ oder „Soll“/„Haben“).');
  // Eine Tabelle „Einnahmen und Ausgaben“ (z. B. Barzahlungen) hat oft nur positive Beträge und eine Art-Spalte.
  const typeHeader = headers.find(header => TYPE_HEADERS.includes(fold(header)) && header !== dateHeader && header !== amountHeader);
  // Nur explizit als eigenes Konto bezeichnete Spalten nutzen, niemals die IBAN der Gegenstelle.
  const accountHeader = headers.find(header => ACCOUNT_HEADERS.includes(fold(header)));
  const counterpartyHeader = findHeader(headers, COUNTERPARTY_HEADERS, [dateHeader, ...(typeHeader ? [typeHeader] : []), ...(accountHeader ? [accountHeader] : [])]);
  const purposeHeader = findHeader(headers, PURPOSE_HEADERS, [dateHeader, ...(typeHeader ? [typeHeader] : []), ...(counterpartyHeader ? [counterpartyHeader] : [])]);

  const warnings: string[] = [];
  const seen = new Map<string, number>();
  const transactions: BankTransaction[] = [];
  let skipped = 0;
  parsed.rows.forEach(row => {
    const date = parseBankDate(row[dateHeader]);
    let amount: number | null;
    if (amountHeader) amount = parseBankAmount(row[amountHeader]);
    else {
      const debit = debitHeader ? parseBankAmount(row[debitHeader]) : null;
      const credit = creditHeader ? parseBankAmount(row[creditHeader]) : null;
      amount = credit ? Math.abs(credit) : debit ? -Math.abs(debit) : null;
    }
    if (amount !== null && typeHeader) {
      const expense = isExpenseLabel(row[typeHeader]);
      if (expense !== null) amount = expense ? -Math.abs(amount) : Math.abs(amount);
    }
    if (!date || amount === null || amount === 0) { skipped += 1; return; }
    const counterparty = counterpartyHeader ? String(row[counterpartyHeader] ?? '').trim() : '';
    const purpose = purposeHeader ? String(row[purposeHeader] ?? '').replace(/\s+/g, ' ').trim() : '';
    const account = accountHeader ? String(row[accountHeader] ?? '').replace(/\s+/g, '').toUpperCase() : '';
    const base = `${date}|${amount}|${counterparty}|${purpose}${account ? `|account:${account}` : ''}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    transactions.push({ id: hashText(`${base}|${occurrence}`), date, amount, counterparty, purpose });
  });
  if (skipped) warnings.push(`${skipped} ${skipped === 1 ? 'Zeile' : 'Zeilen'} ohne gültiges Datum oder Betrag wurden übersprungen.`);
  if (!transactions.length) throw new Error('Es wurden keine Umsätze erkannt. Bitte prüfen, ob die Datei Datum und Betrag je Zeile enthält.');
  transactions.sort((left, right) => left.date.localeCompare(right.date));
  return { transactions, warnings, columns: { date: dateHeader, amount: amountHeader || [debitHeader, creditHeader].filter(Boolean).join(' / '), counterparty: counterpartyHeader, purpose: purposeHeader } };
}

/* ------------------------------------------------------------------ */
/* Zuordnung                                                           */
/* ------------------------------------------------------------------ */

export interface MatchInvoice { id: string; invoiceNumber: string; customerName: string; remaining: number }
export interface MatchReceipt { id: string; vendor?: string; name: string; gross?: number; documentDate?: string; documentNumber?: string }
export interface MatchEntry { entryType: 'income' | 'expense'; entryDate: string; amount: number; bankTransactionId?: string }

export type MatchConfidence = 'high' | 'medium' | 'low';

/** Zahlungsdienstleister, deren Umsätze über einen eigenen Import in die EÜR kommen. */
export type PaymentProvider = 'stripe';

export type BankSuggestion =
  | { kind: 'invoice'; invoiceId: string; confidence: MatchConfidence; reason: string }
  | { kind: 'receipt'; receiptId: string; confidence: MatchConfidence; reason: string }
  | { kind: 'booked'; reason: string }
  /** Geldtransit: Auszahlung oder Abbuchung eines Zahlungsdienstleisters, die nicht noch einmal gebucht wird. */
  | { kind: 'transit'; provider: PaymentProvider; confidence: MatchConfidence; reason: string };

/**
 * Erkennungsmerkmale je Zahlungsdienstleister, geprüft als ganzes Wort im vereinfachten Text
 * (Kleinbuchstaben, Satzzeichen als Leerzeichen). „Stripes“ oder „Pinstripe“ zählen deshalb nicht.
 * Weitere Anbieter (etwa PayPal) brauchen hier einen eigenen Eintrag und einen eigenen Import.
 */
const PAYMENT_PROVIDER_PATTERNS: Array<{ provider: PaymentProvider; pattern: RegExp }> = [
  { provider: 'stripe', pattern: /(?:^| )stripe(?: |$)/ },
];

export const PAYMENT_PROVIDER_LABELS: Record<PaymentProvider, string> = { stripe: 'Stripe' };

/**
 * Erkennt Überweisungen eines Zahlungsdienstleisters an Gegenstelle oder Verwendungszweck, zum Beispiel
 * eine Stripe-Auszahlung („Stripe Payments Europe Ltd“, „STRIPE PAYOUT“) oder eine Abbuchung durch Stripe.
 */
export function isPaymentProviderTransfer(transaction: Pick<BankTransaction, 'counterparty' | 'purpose'>): { provider: PaymentProvider } | null {
  const text = fold(`${transaction.counterparty || ''} ${transaction.purpose || ''}`);
  const hit = PAYMENT_PROVIDER_PATTERNS.find(({ pattern }) => pattern.test(text));
  return hit ? { provider: hit.provider } : null;
}

function transitSuggestion(transaction: BankTransaction, provider: PaymentProvider): BankSuggestion {
  const name = PAYMENT_PROVIDER_LABELS[provider];
  // Auszahlungen sind eindeutig; Abbuchungen können auch Käufe bei Händlern sein, die über den Anbieter abrechnen.
  return transaction.amount > 0
    ? { kind: 'transit', provider, confidence: 'high', reason: `${name}-Auszahlung: Die Umsätze kommen über den ${name}-Import. Hier nicht noch einmal buchen.` }
    : { kind: 'transit', provider, confidence: 'medium', reason: `${name}-Abbuchung: Gehört sie zum ${name}-Konto, ist sie Geldtransit und wird nicht gebucht. Bei einer Rechnung den Beleg zuordnen.` };
}

const compact = (value: string) => fold(value).replace(/ /g, '');
const sameMoney = (left: number, right: number) => Math.abs(Math.round(left * 100) - Math.round(right * 100)) <= 1;
const confidenceOf = (score: number, high: number, medium: number): MatchConfidence => (score >= high ? 'high' : score >= medium ? 'medium' : 'low');
const dayNumber = (isoDate: string) => Math.floor(Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) / 86400000);

/** Wörter eines Namens, die lang genug sind, um sie in einem Verwendungszweck zu suchen. */
function nameTokens(name: string | undefined) {
  const stop = new Set(['gmbh', 'mbh', 'ohne', 'und', 'the', 'ag', 'kg', 'ug', 'ltd', 'inc', 'co', 'e.k', 'ek']);
  return fold(name || '').split(' ').filter(token => token.length >= 4 && !stop.has(token));
}

function mentionsName(name: string | undefined, haystack: string) {
  const text = fold(haystack);
  return nameTokens(name).some(token => text.includes(token));
}

/**
 * Schlägt für jeden Umsatz eine Rechnung (Eingang) oder einen Beleg (Abgang) vor. Überweisungen eines
 * Zahlungsdienstleisters (Stripe) werden vorher als Geldtransit erkannt. Jede Rechnung
 * und jeder Beleg wird höchstens einmal vorgeschlagen, die besten Treffer zuerst. Eine Buchung
 * gilt nur mit ausdrücklicher Umsatzreferenz als bereits gebucht; Datum und Betrag belegen keine Identität.
 */
export function suggestBankMatches(
  transactions: BankTransaction[],
  context: { invoices: MatchInvoice[]; receipts: MatchReceipt[]; entries: MatchEntry[] },
): Map<string, BankSuggestion> {
  const result = new Map<string, BankSuggestion>();

  const unusedEntries = context.entries.slice();
  transactions.forEach(transaction => {
    const type = transaction.amount > 0 ? 'income' : 'expense';
    const index = unusedEntries.findIndex(entry => entry.bankTransactionId === transaction.id && entry.entryType === type
      && entry.entryDate.slice(0, 10) === transaction.date && sameMoney(Math.abs(entry.amount), Math.abs(transaction.amount)));
    if (index >= 0) {
      unusedEntries.splice(index, 1);
      result.set(transaction.id, { kind: 'booked', reason: 'Gleiche Buchung steht bereits in der EÜR.' });
    }
  });

  // Überweisungen eines Zahlungsdienstleisters sind Geldtransit: Die Umsätze kommen über dessen Import.
  transactions.forEach(transaction => {
    if (result.has(transaction.id)) return;
    const transfer = isPaymentProviderTransfer(transaction);
    if (transfer) result.set(transaction.id, transitSuggestion(transaction, transfer.provider));
  });

  type Candidate = { transactionId: string; score: number; suggestion: BankSuggestion; key: string };
  const candidates: Candidate[] = [];

  transactions.forEach(transaction => {
    if (result.has(transaction.id)) return;
    const text = `${transaction.counterparty} ${transaction.purpose}`;
    const compactText = compact(text);
    if (transaction.amount > 0) {
      context.invoices.forEach(invoice => {
        const number = compact(invoice.invoiceNumber);
        const numberHit = number.length >= 3 && compactText.includes(number);
        const amountHit = sameMoney(invoice.remaining, transaction.amount);
        const nameHit = mentionsName(invoice.customerName, text);
        const partial = numberHit && transaction.amount < invoice.remaining;
        const score = (numberHit ? 50 : 0) + (amountHit ? 30 : 0) + (nameHit ? 20 : 0);
        if (score < 30 || (!numberHit && !amountHit) || (transaction.amount > invoice.remaining + 0.01 && !numberHit)) return;
        const parts = [numberHit && `Rechnungsnummer ${invoice.invoiceNumber} im Verwendungszweck`, amountHit && 'Betrag passt', partial && 'Teilzahlung', nameHit && 'Kunde passt'].filter(Boolean);
        candidates.push({
          transactionId: transaction.id, score, key: `invoice-${invoice.id}`,
          suggestion: { kind: 'invoice', invoiceId: invoice.id, confidence: confidenceOf(score, 80, 50), reason: parts.join(' · ') },
        });
      });
    } else {
      const paid = Math.abs(transaction.amount);
      context.receipts.forEach(receipt => {
        if (receipt.gross === undefined) return;
        const amountHit = sameMoney(Number(receipt.gross), paid);
        if (!amountHit) return;
        const vendorHit = mentionsName(receipt.vendor, text);
        const number = compact(receipt.documentNumber || '');
        const numberHit = number.length >= 4 && compactText.includes(number);
        const near = receipt.documentDate ? dayNumber(transaction.date) - dayNumber(receipt.documentDate) : null;
        const dateHit = near !== null && near >= -3 && near <= 60;
        const score = 40 + (vendorHit ? 30 : 0) + (numberHit ? 30 : 0) + (dateHit ? 10 : 0);
        const parts = ['Betrag passt', vendorHit && 'Aussteller passt', numberHit && 'Belegnummer im Verwendungszweck', dateHit && 'Datum passt'].filter(Boolean);
        candidates.push({
          transactionId: transaction.id, score, key: `receipt-${receipt.id}`,
          suggestion: { kind: 'receipt', receiptId: receipt.id, confidence: confidenceOf(score, 80, 50), reason: parts.join(' · ') },
        });
      });
    }
  });

  const usedKeys = new Set<string>();
  candidates.sort((left, right) => right.score - left.score);
  candidates.forEach(candidate => {
    if (usedKeys.has(candidate.key) || result.has(candidate.transactionId)) return;
    usedKeys.add(candidate.key);
    // Bei konkurrierenden gleich guten oder besseren Treffern ist keine automatische
    // Sammelbuchung sicher, selbst wenn der Punktwert für sich genommen hoch ist.
    const ambiguous = candidates.some(other => other !== candidate && other.score >= candidate.score
      && (other.transactionId === candidate.transactionId || other.key === candidate.key));
    const suggestion = candidate.suggestion;
    if (ambiguous && (suggestion.kind === 'invoice' || suggestion.kind === 'receipt') && suggestion.confidence === 'high') {
      result.set(candidate.transactionId, { ...suggestion, confidence: 'medium', reason: `${suggestion.reason} · Mehrere mögliche Zuordnungen` });
    } else result.set(candidate.transactionId, suggestion);
  });
  return result;
}
