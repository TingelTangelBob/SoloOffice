import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import logger from '../utils/logger.js';

const execFileAsync = promisify(execFile);
const MAX_OCR_OUTPUT = 8 * 1024 * 1024;
const MAX_PDF_PAGES = 50;
const DEFAULT_OCR_CONCURRENCY_LIMIT = 2;
const DEFAULT_OCR_MAX_PENDING = 32;
const DEFAULT_OCR_WORKSPACE_LIMIT = 4;
const DEFAULT_OCR_TIMEOUT_MS = 120_000;

const extensionByMimeType = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const datePattern = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b|\b(20\d{2})-(\d{2})-(\d{2})\b/g;
const dateHintPattern = /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b20\d{2}-\d{2}-\d{2}\b/;

function positiveIntegerFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function getOcrConcurrencyLimit() {
  return positiveIntegerFromEnv('OCR_CONCURRENCY_LIMIT', DEFAULT_OCR_CONCURRENCY_LIMIT);
}

export function getOcrMaxPending() {
  return positiveIntegerFromEnv('OCR_MAX_PENDING', DEFAULT_OCR_MAX_PENDING);
}

export function getOcrWorkspaceLimit() {
  return positiveIntegerFromEnv('OCR_WORKSPACE_LIMIT', DEFAULT_OCR_WORKSPACE_LIMIT);
}

export function getOcrTimeoutMs() {
  return positiveIntegerFromEnv('OCR_TIMEOUT_MS', DEFAULT_OCR_TIMEOUT_MS);
}

function getOcrRetryAfterSeconds() {
  return Math.max(1, Math.ceil(getOcrTimeoutMs() / 1000));
}

function execFileOptions(maxBuffer = MAX_OCR_OUTPUT) {
  return {
    maxBuffer,
    timeout: getOcrTimeoutMs(),
  };
}

function isProcessTimeout(error) {
  return error?.code === 'ETIMEDOUT' || error?.killed === true;
}

function timeoutMessage(name) {
  return `Die lokale Belegerkennung für „${name || 'Beleg'}“ hat das Zeitlimit von ${Math.round(getOcrTimeoutMs() / 1000)} Sekunden überschritten.`;
}

export class OcrQueueLimitError extends Error {
  constructor(scope, limit) {
    super(scope === 'workspace'
      ? `Für diesen Workspace sind höchstens ${limit} laufende oder wartende OCR-Aufträge zulässig.`
      : `Die globale OCR-Warteschlange nimmt höchstens ${limit} wartende Aufträge auf.`);
    this.name = 'OcrQueueLimitError';
    this.code = 'OCR_QUEUE_OVERLOADED';
    this.statusCode = 429;
    this.scope = scope;
    this.limit = limit;
    this.retryAfterSeconds = getOcrRetryAfterSeconds();
  }
}

export function isOcrQueueOverloaded(error) {
  return error?.code === 'OCR_QUEUE_OVERLOADED';
}

class OcrQueue {
  active = 0;
  pending = [];
  workspaceLoads = new Map();
  lastScheduledWorkspaceId;

  release(item) {
    this.active -= 1;
    const workspaceLoad = this.workspaceLoads.get(item.workspaceId) || 1;
    if (workspaceLoad <= 1) this.workspaceLoads.delete(item.workspaceId);
    else this.workspaceLoads.set(item.workspaceId, workspaceLoad - 1);
    this.drain();
  }

  takeNext() {
    if (!this.pending.length) return undefined;
    const nextDifferentIndex = this.pending.findIndex(item => item.workspaceId !== this.lastScheduledWorkspaceId);
    const nextIndex = nextDifferentIndex >= 0 ? nextDifferentIndex : 0;
    const [item] = this.pending.splice(nextIndex, 1);
    this.lastScheduledWorkspaceId = item.workspaceId;
    return item;
  }

  run(task, name, workspaceId = 'global') {
    const queueWorkspaceId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId : 'global';
    const workspaceLimit = getOcrWorkspaceLimit();
    const workspaceLoad = this.workspaceLoads.get(queueWorkspaceId) || 0;
    if (workspaceLoad >= workspaceLimit) {
      return Promise.reject(new OcrQueueLimitError('workspace', workspaceLimit));
    }

    const maxPending = getOcrMaxPending();
    if (this.pending.length >= maxPending) {
      return Promise.reject(new OcrQueueLimitError('global', maxPending));
    }

    const position = this.pending.length + 1;
    const limit = getOcrConcurrencyLimit();
    if (this.active >= limit) {
      logger.warn(`Lokales OCR für „${name || 'Beleg'}“ wartet in der Warteschlange (Position ${position}; ${this.active}/${limit} Vorgänge aktiv).`);
    }

    this.workspaceLoads.set(queueWorkspaceId, workspaceLoad + 1);
    return new Promise((resolve, reject) => {
      this.pending.push({ task, resolve, reject, workspaceId: queueWorkspaceId });
      this.drain();
    });
  }

  drain() {
    while (this.active < getOcrConcurrencyLimit() && this.pending.length) {
      const item = this.takeNext();
      this.active += 1;
      Promise.resolve()
        .then(item.task)
        .then(
          value => {
            this.release(item);
            item.resolve(value);
          },
          error => {
            this.release(item);
            item.reject(error);
          },
        );
    }
  }

  snapshot() {
    return {
      active: this.active,
      pending: this.pending.length,
      limit: getOcrConcurrencyLimit(),
      maxPending: getOcrMaxPending(),
      workspaceLimit: getOcrWorkspaceLimit(),
      workspaceLoads: Object.fromEntries(this.workspaceLoads),
    };
  }
}

const ocrQueue = new OcrQueue();

/** Queue a complete local OCR operation and expose its current load for diagnostics/tests. */
export function runWithOcrConcurrency(task, name, workspaceId) {
  return ocrQueue.run(task, name, workspaceId);
}

export function getOcrQueueStatus() {
  return ocrQueue.snapshot();
}

export function decodeBase64Content(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Der Beleginhalt fehlt.');
  }

  const base64 = content.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  if (!base64 || base64.length % 4 === 1 || !/^[a-z0-9+/]*={0,2}$/i.test(base64)) {
    throw new Error('Der Beleginhalt ist leer oder ungültig.');
  }
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length) throw new Error('Der Beleginhalt ist leer oder ungültig.');
  return buffer;
}

function parseNumber(value) {
  const normalized = String(value).replace(/[^\d,.-]/g, '').replace(/\s/g, '');
  if (!normalized) return NaN;

  if (normalized.includes(',')) {
    return Number(normalized.replace(/\./g, '').replace(',', '.'));
  }

  if (/^\d{1,3}\.\d{3}$/.test(normalized)) {
    return Number(normalized.replace('.', ''));
  }

  const dotParts = normalized.split('.');
  if (dotParts.length > 2) {
    return Number(dotParts.slice(0, -1).join('') + '.' + dotParts.at(-1));
  }
  return Number(normalized);
}

function roundAmount(value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined;
}

/** Schrägstrich-Datum mit beiden Zahlen bis 12 (03/04/2026): Tag und Monat sind nicht unterscheidbar. */
function isAmbiguousSlashDate(match) {
  return !match[4] && match[0].includes('/') && Number(match[1]) <= 12 && Number(match[2]) <= 12 && Number(match[1]) !== Number(match[2]);
}

/**
 * Punkt und Bindestrich lesen wir immer als Tag.Monat.Jahr. Bei „/“ entscheidet eine Zahl über 12 (25/03 oder 03/25);
 * sind beide Zahlen bis 12, gilt die eingestellte Reihenfolge (`monthFirst`, aus dem Datumsformat der Firma).
 */
function parseDateCandidate(match, monthFirst = false) {
  if (match[4]) {
    return `${match[4]}-${match[5]}-${match[6]}`;
  }

  let day = Number(match[1]);
  let month = Number(match[2]);
  if (match[0].includes('/') && (month > 12 || (monthFirst && isAmbiguousSlashDate(match)))) [day, month] = [month, day];
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const germanMonths = { januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
const writtenDatePattern = /\b(\d{1,2})\.\s*(januar|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(20\d{2})\b/gi;

// Englische Rechnungen (häufig bei Software-Diensten): „March 3, 2026“, „3 March 2026“, „Mar 3, 2026“.
const englishMonths = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sept: 9, sep: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12 };
const englishMonthNames = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
const englishDatePattern = new RegExp(`\\b(?:(${englishMonthNames})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})|(\\d{1,2})(?:st|nd|rd|th)?\\s+(${englishMonthNames})\\.?,?\\s+(20\\d{2}))\\b`, 'gi');
/** Zahlungs- und Fälligkeitsdaten sind kein Belegdatum, auch auf englischen Belegen. */
const paymentDateLabelPattern = /(?:bezahlt\s+am|zahlungsdatum|zahlungsziel|zahlungsfrist|zahlbar\s+bis|fällig(?:keit|\s+am)?|date\s+paid|paid\s+on|payment\s+date|date\s+due|due\s+date|due\s+on|payable\s+by|billing\s+period|service\s+period)/i;
const issueDateLabelPattern = /(?:rechnungsdatum|belegdatum|ausstellungsdatum|invoice\s+date|date\s+of\s+issue|issue\s+date|date\s+issued|\bissued\b|receipt\s+date|order\s+date)/i;

function parseEnglishDate(match) {
  const monthName = (match[1] || match[5]).toLowerCase();
  const month = englishMonths[monthName];
  const day = Number(match[2] || match[4]);
  const year = Number(match[3] || match[6]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!month || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Ordnet nebeneinander gedruckte Kopfspalten nur bei eindeutig gleicher Spaltenzahl zu. */
function extractInvoiceTableFields(rawLines, monthFirst = false) {
  for (let index = 0; index < rawLines.length - 1; index += 1) {
    const headers = rawLines[index].trim().split(/\s{2,}/).map(value => value.trim());
    const dateColumn = headers.findIndex(value => /^(?:rechnungsdatum|belegdatum|ausstellungsdatum)$/i.test(value));
    const numberColumn = headers.findIndex(value => /^(?:rechnungsnummer|belegnummer)$/i.test(value));
    if (dateColumn < 0 && numberColumn < 0) continue;
    if (headers.length < 2) continue;
    const cells = rawLines[index + 1].trim().split(/\s{2,}/).map(value => value.trim());
    if (cells.length !== headers.length) continue;
    const result = {};
    if (dateColumn >= 0) {
      const matches = [...cells[dateColumn].matchAll(datePattern)];
      if (matches.length === 1) result.date = parseDateCandidate(matches[0], monthFirst);
    }
    if (numberColumn >= 0 && /^[a-z0-9][a-z0-9./_-]{2,}$/i.test(cells[numberColumn]) && /\d/.test(cells[numberColumn])) result.number = cells[numberColumn];
    if (result.date || result.number) return result;
  }
  return {};
}

function extractDocumentDate(lines, tableFields, monthFirst = false, notes = []) {
  if (tableFields.date) return tableFields.date;
  const candidates = [];
  lines.forEach((line, lineIndex) => {
    // Ein Tabellenkopf mit mehreren Datumsarten darf seine Wertezeile nicht als Belegdatum ausgeben.
    if (lineIndex > 0 && /rechnungsdatum/i.test(lines[lineIndex - 1]) && /(?:zahlungsziel|fällig|leistungszeitraum)/i.test(lines[lineIndex - 1])) return;
    // Zahlungs-, Zahlungsziel- und Fälligkeitsdaten sind kein Belegdatum.
    if (paymentDateLabelPattern.test(line) && !issueDateLabelPattern.test(line)) return;
    for (const match of line.matchAll(datePattern)) {
      const date = parseDateCandidate(match, monthFirst);
      if (date) {
        const labelScore = issueDateLabelPattern.test(line)
          ? 20
          : /datum|\bdate\b/i.test(line) ? 10 : 0;
        candidates.push({ date, score: labelScore, lineIndex, ambiguous: isAmbiguousSlashDate(match) ? match[0] : undefined });
      }
    }
    for (const match of line.matchAll(writtenDatePattern)) {
      const date = parseDateCandidate([match[0], match[1], String(germanMonths[match[2].toLowerCase()]), match[3]]);
      if (date) candidates.push({ date, score: /(?:rechnungsdatum|belegdatum|ausstellungsdatum)/i.test(line) ? 20 : /(?:bezahlt am|zahlungsdatum|datum)/i.test(line) ? 10 : 0, lineIndex });
    }
    for (const match of line.matchAll(englishDatePattern)) {
      const date = parseEnglishDate(match);
      if (date) candidates.push({ date, score: issueDateLabelPattern.test(line) ? 20 : /\bdate\b/i.test(line) ? 10 : 0, lineIndex });
    }
  });

  // Wenn nur Zahlungsdaten genannt sind, nicht eine unbeschriftete Tabellenzeile als Belegdatum ausgeben.
  if (lines.some(line => /(?:bezahlt\s+am|zahlungsdatum|date\s+paid|paid\s+on|payment\s+date)/i.test(line)) && !candidates.some(candidate => candidate.score >= 20)) return undefined;
  candidates.sort((left, right) => right.score - left.score || left.lineIndex - right.lineIndex);
  if (candidates[0]?.ambiguous) {
    notes.push(`Das Datum ${candidates[0].ambiguous} lässt Tag und Monat offen. Es wurde als ${monthFirst ? 'Monat/Tag/Jahr' : 'Tag/Monat/Jahr'} gelesen (Einstellung Datumsformat). Bitte prüfen.`);
  }
  return candidates[0]?.date;
}

// ---------------------------------------------------------------------------
// Betragserkennung
//
// Geldbeträge sind nur Zahlen mit Cent (5,80 / 1.234,56 / 1,234.56) oder ganze
// Zahlen direkt vor €/EUR. Lange Ziffernfolgen ohne Cent (Rechnungsnummer,
// USt-IdNr., Kundennummer, IBAN) sind damit nie Beträge. Zeilen mit
// Kennungen werden zusätzlich ganz übergangen.
//
// Reihenfolge der Quellen:
//  1. Zeilen mit drei Beträgen, bei denen Netto + Steuer = Brutto gilt und der
//     Steuersatz plausibel ist (Summenzeile, Steuerkennzeichen-Tabelle). Die
//     Zeile mit dem größten Brutto ist die Gesamtsumme; Positionen sind kleiner.
//  2. Einzeln beschriftete Zeilen (Gesamtbetrag, Netto, MwSt.), nur übernommen,
//     wenn sie zueinander passen.
// Was nicht sicher passt, bleibt leer und wird in `warnings` begründet.
// ---------------------------------------------------------------------------

const MAX_PLAUSIBLE_AMOUNT = 10_000_000;
const KNOWN_TAX_RATES = [0, 5, 7, 10, 13, 16, 19, 20, 21, 22, 23, 25];
const moneyTokenPattern = /(?<![\p{L}\d.,/-])(-?)(\d{1,3}(?:[.,\u00a0\u202f']\d{3})+[.,]\d{2}|\d+[.,]\d{2}|\d+(?=\s?(?:€|eur\b)))(?![\p{L}\d]|[.,]\d)/giu;
const percentPattern = /(?<![\d.,])(\d{1,2}(?:[,.]\d{1,2})?)\s*%/g;
const identifierLinePattern = /ust[-.\s]*id|ust[-.\s]*nr|steuer[-\s]*nr|steuernummer|\biban\b|\bbic\b|\bswift\b|\bhr[ab]\b|amtsgericht|registergericht|kunden[-\s]*n(?:r|ummer)|vertragsn|mandatsref|gläubiger|telefon|\btel\b|\bfax\b|vat\s*(?:id|no|number|reg)|tax\s*id/i;
const totalLabelPattern = /gesamtbetrag|gesamtsumme|rechnungsbetrag|rechnungssumme|endbetrag|zahlbetrag|zu\s+zahlen|zahlbar|bruttobetrag|summe\s+brutto|brutto\s*summe|\bsumme\b|\bgesamt\b|\btotal\b|amount\s+due|amount\s+paid|\bbrutto\b/i;
const subtotalLabelPattern = /zwischensumme|subtotal|\bnetto\b|nettobetrag|nettosumme|summe\s+netto|net\s+amount/i;
const taxLabelPattern = /\bmwst\b|\bust\b|umsatzsteuer|mehrwertsteuer|\bvat\b|\btax\b|vorsteuer/i;
const exclTaxPattern = /\bexcl\.?\s*(?:tax|vat)\b|\bexcluding\s+(?:tax|vat)\b/i;
const smallBusinessPattern = /§\s*19\s*(?:abs\.?\s*\d\s*)?ustg|kleinunternehmer/i;

function parseMoneyToken(digits) {
  const decimalMatch = digits.match(/[.,](\d{2})$/);
  const integral = (decimalMatch ? digits.slice(0, -3) : digits).replace(/\D/g, '');
  if (!integral) return NaN;
  return Number(`${integral}.${decimalMatch ? decimalMatch[1] : '00'}`);
}

function analyzeLine(text) {
  const rates = [];
  for (const match of text.matchAll(percentPattern)) {
    const rate = parseNumber(match[1]);
    if (Number.isFinite(rate) && rate <= 100) rates.push(rate);
  }
  const amounts = [];
  if (!identifierLinePattern.test(text)) {
    for (const match of text.matchAll(moneyTokenPattern)) {
      const after = text.slice(match.index + match[0].length);
      if (/^\s*%/.test(after)) continue;
      const value = parseMoneyToken(match[2]);
      if (Number.isFinite(value)) amounts.push(roundAmount(match[1] ? -value : value));
    }
  }
  return { text, amounts, rates };
}

function nearlyEqual(left, right, tolerance = 0.015) {
  return Math.abs(left - right) <= tolerance;
}

function snapTaxRate(net, tax) {
  if (!net) return undefined;
  const ratio = (tax / net) * 100;
  const tolerance = Math.max(0.3, (0.05 / Math.abs(net)) * 100);
  const candidates = KNOWN_TAX_RATES
    .map(rate => ({ rate, distance: Math.abs(rate - ratio) }))
    .filter(candidate => candidate.distance <= tolerance)
    .sort((left, right) => left.distance - right.distance);
  return candidates[0]?.rate;
}

/** Netto + Steuer = Brutto auf einer Zeile, Satz plausibel (aus Zeile oder errechnet). */
function findConsistentTriple(line, isTotalLine = false) {
  const { amounts, rates } = line;
  let best;
  for (let i = 0; i < amounts.length; i += 1) {
    for (let j = i + 1; j < amounts.length; j += 1) {
      for (let k = j + 1; k < amounts.length; k += 1) {
        const [net, tax, gross] = [amounts[i], amounts[j], amounts[k]];
        if (!net || !nearlyEqual(net + tax, gross)) continue;
        if (Math.abs(tax) > Math.abs(net)) continue;
        const lineRate = rates.find(rate => nearlyEqual(net * rate / 100, tax, Math.max(0.05, Math.abs(net) * 0.005)));
        const taxRate = lineRate ?? snapTaxRate(net, tax);
        // Summenzeilen über mehrere Steuersätze haben keinen glatten Satz.
        if (taxRate === undefined && !(isTotalLine && tax >= 0 && tax <= net * 0.3)) continue;
        if (!best || Math.abs(gross) > Math.abs(best.gross)) best = { net, tax, gross, taxRate };
      }
    }
  }
  return best;
}

function plausibleAmount(value) {
  return value !== undefined && Number.isFinite(value) && Math.abs(value) < MAX_PLAUSIBLE_AMOUNT;
}

function lastAmount(lines) {
  const amounts = lines.flatMap(line => line.amounts);
  return amounts.length ? amounts.at(-1) : undefined;
}

export function extractAmounts(rawLines) {
  const lines = rawLines.map(analyzeLine);
  const warnings = [];

  // 1. Stimmige Dreiergruppen (Summenzeile, Steuertabelle, Positionen).
  const triples = lines
    .map((line, index) => ({ line, index, triple: findConsistentTriple(line, totalLabelPattern.test(line.text)) }))
    .filter(entry => entry.triple);
  const labeledTotals = lines.filter(line => totalLabelPattern.test(line.text) && !subtotalLabelPattern.test(line.text) && line.amounts.length);
  const largestLabeledTotal = labeledTotals.length
    ? labeledTotals.flatMap(line => line.amounts).reduce((max, value) => (Math.abs(value) > Math.abs(max) ? value : max))
    : undefined;

  if (triples.length) {
    const best = triples.reduce((winner, entry) => (Math.abs(entry.triple.gross) > Math.abs(winner.triple.gross) ? entry : winner));
    const { net, tax, gross } = best.triple;
    // Mehrere Steuersätze: Zeilen mit eigenem Prozentsatz, deren Summe das Brutto ergibt.
    const rateRows = triples.filter(entry => entry.line.rates.length && entry !== best);
    const distinctRates = [...new Set(rateRows.map(entry => entry.triple.taxRate))];
    let taxRate = best.triple.taxRate;
    if (distinctRates.length > 1) {
      taxRate = undefined;
      warnings.push(`Der Beleg enthält mehrere Steuersätze (${distinctRates.map(rate => `${String(rate).replace('.', ',')} %`).join(', ')}). Bitte die Aufteilung prüfen.`);
    } else if (distinctRates.length === 1 && distinctRates[0] !== taxRate) {
      taxRate = distinctRates[0];
    } else if (taxRate === undefined) {
      warnings.push('Der Steuersatz wurde nicht sicher erkannt. Bitte eintragen.');
    }
    if (largestLabeledTotal !== undefined && Math.abs(largestLabeledTotal) > Math.abs(gross) + 0.01) {
      warnings.push(`Neben der Summe ${String(gross.toFixed(2)).replace('.', ',')} steht auf dem Beleg ein höherer Betrag (${String(largestLabeledTotal.toFixed(2)).replace('.', ',')}). Bitte den Gesamtbetrag prüfen.`);
    }
    if (plausibleAmount(gross)) {
      return { netAmount: net, taxAmount: tax, grossAmount: gross, taxRate, amountCheck: 'consistent', warnings };
    }
  }

  // 2. Einzeln beschriftete Werte.
  let grossAmount = largestLabeledTotal;
  let netAmount = lastAmount(lines.filter(line => subtotalLabelPattern.test(line.text)));
  const taxLines = lines.filter(line => taxLabelPattern.test(line.text) && !subtotalLabelPattern.test(line.text) && !totalLabelPattern.test(line.text));
  let taxAmount = lastAmount(taxLines);
  const lineRates = [...new Set(taxLines.flatMap(line => line.rates))];
  const allRates = [...new Set(lines.flatMap(line => line.rates).filter(rate => KNOWN_TAX_RATES.includes(rate)))];
  let taxRate = lineRates.length === 1 ? lineRates[0] : allRates.length === 1 ? allRates[0] : undefined;

  for (const [label, value] of [['Gesamtbetrag', grossAmount], ['Nettobetrag', netAmount], ['Steuerbetrag', taxAmount]]) {
    if (value !== undefined && !plausibleAmount(value)) {
      warnings.push(`Der erkannte ${label} ist unplausibel hoch und wurde nicht übernommen.`);
    }
  }
  if (!plausibleAmount(grossAmount)) grossAmount = undefined;
  if (!plausibleAmount(netAmount)) netAmount = undefined;
  if (!plausibleAmount(taxAmount)) taxAmount = undefined;

  if (grossAmount === undefined && netAmount !== undefined && taxAmount !== undefined && Math.abs(taxAmount) < Math.abs(netAmount)) {
    grossAmount = roundAmount(netAmount + taxAmount);
  }

  if (grossAmount === undefined) {
    warnings.push('Kein Gesamtbetrag sicher erkannt. Bitte Brutto, Netto und Steuer aus dem Beleg eintragen.');
    return { netAmount: undefined, taxAmount: undefined, grossAmount: undefined, taxRate, amountCheck: 'missing', warnings };
  }

  // Preise „excl. tax“ und nirgends eine Steuerzeile oder ein Satz: Es wurde keine Umsatzsteuer berechnet
  // (zum Beispiel Lieferung aus einem Drittland). Der Rest zwischen Zwischensumme und Gesamtbetrag sind Versand und Gebühren.
  if (taxAmount === undefined && allRates.length === 0 && exclTaxPattern.test(lines.map(line => line.text).join('\n'))) {
    warnings.push('Der Beleg weist keine Umsatzsteuer aus (Preise „excl. tax“). Netto wurde dem Gesamtbetrag gleichgesetzt. Bitte prüfen, ob Einfuhrumsatzsteuer oder Reverse-Charge zu beachten ist.');
    return { netAmount: grossAmount, taxAmount: 0, grossAmount, taxRate: 0, amountCheck: 'consistent', warnings };
  }

  if (netAmount !== undefined && taxAmount !== undefined) {
    if (nearlyEqual(netAmount + taxAmount, grossAmount) && snapTaxRate(netAmount, taxAmount) !== undefined) {
      return { netAmount, taxAmount, grossAmount, taxRate: taxRate ?? snapTaxRate(netAmount, taxAmount), amountCheck: 'consistent', warnings };
    }
  }
  // Eine der beiden Angaben fehlt oder passt nicht: aus Brutto ableiten, wenn der Satz dann stimmt.
  const derivedFromNet = netAmount !== undefined ? { net: netAmount, tax: roundAmount(grossAmount - netAmount) } : undefined;
  const derivedFromTax = taxAmount !== undefined ? { net: roundAmount(grossAmount - taxAmount), tax: taxAmount } : undefined;
  for (const derived of [derivedFromTax, derivedFromNet]) {
    if (!derived || Math.abs(derived.tax) > Math.abs(derived.net)) continue;
    const rate = snapTaxRate(derived.net, derived.tax);
    if (rate !== undefined && (taxRate === undefined || rate === taxRate)) {
      return { netAmount: derived.net, taxAmount: derived.tax, grossAmount, taxRate: rate, amountCheck: 'consistent', warnings };
    }
  }

  if (smallBusinessPattern.test(lines.map(line => line.text).join('\n')) && taxAmount === undefined) {
    warnings.push('Der Beleg weist keine Umsatzsteuer aus (Kleinunternehmerregelung).');
    return { netAmount: grossAmount, taxAmount: 0, grossAmount, taxRate: 0, amountCheck: 'consistent', warnings };
  }

  if (netAmount !== undefined || taxAmount !== undefined) {
    warnings.push('Netto und Steuer passen nicht zum Gesamtbetrag und wurden nicht übernommen. Bitte aus dem Beleg eintragen.');
  } else {
    warnings.push('Netto und Steuer wurden nicht sicher erkannt. Bitte aus dem Beleg eintragen.');
  }
  return { netAmount: undefined, taxAmount: undefined, grossAmount, taxRate, amountCheck: 'partial', warnings };
}

function extractDocumentNumber(lines, tableFields) {
  if (tableFields.number) return tableFields.number;
  // „Ihre Rechnung #…“ ist eine klare Kopfzeile, kein Fließtext mit dem Wort Rechnungsnummer.
  for (const line of lines) {
    const match = line.match(/\brechnung\s*#\s*([a-z0-9][a-z0-9./_-]{2,})/i);
    if (match?.[1] && /\d/.test(match[1])) return match[1].trim();
  }
  for (const line of lines) {
    // Ein Zahlungsziel („Zahlungsziel 14 Tage“) ist keine Belegnummer.
    const withoutPaymentTerms = line.replace(/\bzahlungs(?:ziel|frist)\b.*$/i, '');
    const match = withoutPaymentTerms.match(/(?:rechnungsnummer|rechnungs-nr\.?|rechnung\s*nr\.?|belegnummer|beleg\s*nr\.?|invoice\s*(?:no\.?|number|#)|receipt\s*(?:no\.?|number|#))\s*[:#-]?\s*([a-z0-9][a-z0-9./_-]{2,})/i);
    if (match?.[1] && /\d/.test(match[1])) return match[1].trim();
  }
  // Marktplatz-Quittungen (Alibaba, AliExpress) tragen nur eine Bestellnummer: „Order number: #2411…“.
  for (const line of lines) {
    const match = line.match(/\border\s*(?:no\.?|number|#)\s*(?:[:#-]\s*)*([a-z0-9][a-z0-9./_-]{5,})/i);
    if (match?.[1] && /\d/.test(match[1])) return match[1].trim();
  }
  // Bei Mahnschreiben kann die Rechnungsnummer in einer Tabelle ohne Doppelpunkt stehen.
  const tableIndex = lines.findIndex(line => /^rechnung\b.*\bdatum\b.*\bfällig\b/i.test(line));
  if (tableIndex >= 0) {
    const numbers = [];
    for (const line of lines.slice(tableIndex + 1)) {
      const match = line.match(/^([a-z0-9]+(?:[-/][a-z0-9]+)+)\s+\d+\s+\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/i);
      if (match) numbers.push(match[1]);
      else if (numbers.length) break;
    }
    if (new Set(numbers).size === 1) return numbers[0];
  }
  return undefined;
}

/** „Sold by:“ steht über der Spalte mit dem Verkäufer; daneben stehen oft Käufer und Lieferadresse. */
function extractLabeledSeller(rawLines) {
  for (let index = 0; index < rawLines.length; index += 1) {
    const header = rawLines[index].trim().match(/^(?:sold\s+by|seller|verkäufer|verkauft\s+von)\s*:\s*(.*)$/i);
    if (!header) continue;
    const sameLine = header[1].split(/\s{2,}/)[0].trim();
    if (sameLine.length >= 2 && !/^[a-zäöü' ]+:$/i.test(sameLine)) return sameLine;
    const next = rawLines.slice(index + 1, index + 3).find(line => line.trim());
    const name = next?.trim().split(/\s{2,}/)[0].trim();
    if (name && name.length >= 2 && name.length <= 120 && !/:\s*$/.test(name)) return name;
  }
  return undefined;
}

function extractVendorName(lines) {
  const ignored = /^(?:rechnung|invoice|beleg|zahlungsbeleg|quittung|mahnung|mahnschreiben|gutschrift|datum|rechnungsnummer|belegnummer|seite|tel\.?|telefon|e-?mail|www\.|the global language of business)\b/i;
  const candidates = lines.slice(0, 15).map(line => line
    .replace(/^[|•*]+|[|•*]+$/g, '')
    .split(/\s[|•·]\s/)[0]
    .split(/\s{2,}/)[0]
    .split(/,\s*(?:postfach|\d)/i)[0]
    .replace(/\s+rechnungsempfänger\b.*$/i, '')
    .trim())
    .filter(candidate => candidate.length >= 2 && candidate.length <= 120 && !ignored.test(candidate)
      && !/^[-+]?\d[\d\s.,€$]*$/.test(candidate) && !dateHintPattern.test(candidate) && !candidate.match(writtenDatePattern)
      && !/^(?:netto|brutto|mwst\.?|ust\.?|gesamt|summe|total|betrag)\b/i.test(candidate)
      && !/:$/.test(candidate));
  // Den ersten plausiblen Absender verwenden; spätere Firmennamen können Empfänger sein.
  return candidates[0];
}

function suggestCategory(text) {
  const rules = [
    ['software', /software|cloud|hosting|webspace|lizenz|saas|\b(?:ai|ki)\b/i],
    ['telecommunications', /telefon|internet|mobilfunk|telekommunikation/i],
    ['office', /\bbüro(?:bedarf|material|artikel)?\b|papier|drucker|schreibwaren|toner/i],
    ['materials', /material|ware|rohstoff|ersatzteil/i],
    ['travel', /bahn|hotel|reise|flug|taxi|übernacht/i],
    ['vehicle', /\btank(?:stelle|en|karte)?\b|diesel|benzin|\bparkgebühr|\bparkplatz|\bparkhaus|\bparkticket|fahrzeug|\bkfz\b/i],
    ['marketing', /werbung|anzeige|marketing|druck/i],
    ['professional_services', /beratung|steuerberater|anwalt|fremdleistung/i],
    ['insurance', /versicherung|beitrag/i],
    ['bank_fees', /bankgebühr|bankentgelt|kontoführungsgebühr|kontoführung|transaktionsgebühr/i],
  ];
  return rules.find(([, pattern]) => pattern.test(text))?.[0] || 'other_expense';
}

const paidLinePattern = /\bamount\s+paid\b|\bpaid\s+on\b|\btotal\s+paid\b|gezahlter\s+betrag|\bbezahlt\s+am\b/i;
const usdMarkerPattern = /\bUSD\b|\$/i;
const eurMarkerPattern = /€|\bEUR\b/i;

/** Erste genannte Währung einer Zeile; „Amount paid EUR 38,95 (USD 40,33)“ führt mit EUR. */
function leadingCurrency(line) {
  const usd = line.search(usdMarkerPattern);
  const eur = line.search(eurMarkerPattern);
  if (usd < 0 && eur < 0) return undefined;
  if (usd < 0) return 'EUR';
  if (eur < 0) return 'USD';
  return eur < usd ? 'EUR' : 'USD';
}

/** Klammerwerte in der anderen Währung („(USD 40.33)“) entfernen. */
function stripOtherCurrency(line, keep) {
  const other = keep === 'EUR' ? /\(\s*(?:USD|\$)[^)]*\)/gi : /\(\s*(?:EUR|€)[^)]*\)/gi;
  return line.replace(other, '').trim();
}

/**
 * @param {string} text
 * @param {{ dateFormat?: string }} [options] `dateFormat` ist das Datumsformat der Firma („MM/DD/YYYY“ liest mehrdeutige Daten als Monat/Tag).
 */
export function parseExtractedData(text, options = {}) {
  const monthFirst = options.dateFormat === 'MM/DD/YYYY';
  const dateNotes = [];
  const rawLines = text.split(/\r?\n/);
  const tableFields = extractInvoiceTableFields(rawLines, monthFirst);
  const lines = rawLines
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const normalizedText = lines.join('\n');

  const hasUsd = /\bUSD\b|(?:\$\s*\d|\d\s*\$)/i.test(normalizedText);
  const hasEur = /€|\bEUR\b/i.test(normalizedText);
  // Nennt ein Beleg beide Währungen, entscheidet die Währung der Zahlung („Amount paid EUR …“); Vergleichswerte in der anderen Währung zählen nicht.
  let amountLines = lines;
  let paidCurrency;
  if (hasUsd && hasEur) {
    const paidLines = lines.filter(line => paidLinePattern.test(line) && analyzeLine(line).amounts.length);
    const leading = paidLines.map(leadingCurrency);
    if (leading.length && leading.every(currency => currency === 'EUR')) paidCurrency = 'EUR';
    else if (leading.length && leading.every(currency => currency === 'USD')) paidCurrency = 'USD';
    if (paidCurrency) amountLines = lines.filter(line => leadingCurrency(line) !== (paidCurrency === 'EUR' ? 'USD' : 'EUR')).map(line => stripOtherCurrency(line, paidCurrency));
  }
  let amounts = extractAmounts(amountLines);
  if (paidCurrency) amounts = { ...amounts, warnings: [...amounts.warnings, `Der Beleg nennt EUR und USD. Verwendet wurden die Beträge in ${paidCurrency}, in dieser Währung wurde gezahlt.`] };
  // Eine Forderungsübersicht mit Mahngebühren ist keine einzelne steuerliche Rechnung.
  const collectionHeader = lines.findIndex(line => /restforderung/i.test(line) && /mahngebühr/i.test(line) && /gesamtforderung/i.test(line));
  if (collectionHeader >= 0 && lines[collectionHeader + 1]) {
    const values = analyzeLine(lines[collectionHeader + 1]).amounts;
    if (values.length === 3 && nearlyEqual(values[0] + values[1], values[2])) {
      amounts = { grossAmount: values[2], netAmount: undefined, taxAmount: undefined, taxRate: undefined, amountCheck: 'partial', warnings: ['Die Gesamtforderung enthält Mahngebühren. Rechnungsbetrag und Gebühren bitte getrennt prüfen.'] };
    }
  }
  if (hasUsd && hasEur && !paidCurrency) {
    amounts = { ...amounts, netAmount: undefined, taxAmount: undefined, grossAmount: undefined, taxRate: undefined, amountCheck: 'missing', warnings: [...amounts.warnings, 'Mehrere Währungen erkannt. Betrag und Währung bitte anhand des Belegs und der Zahlung prüfen.'] };
  }

  return {
    vendorName: extractLabeledSeller(rawLines) || extractVendorName(lines),
    documentDate: extractDocumentDate(lines, tableFields, monthFirst, dateNotes),
    documentNumber: extractDocumentNumber(lines, tableFields),
    netAmount: amounts.netAmount,
    taxAmount: amounts.taxAmount,
    grossAmount: amounts.grossAmount,
    taxRate: amounts.taxRate,
    amountCheck: amounts.amountCheck,
    warnings: amounts.warnings.length || dateNotes.length ? [...amounts.warnings, ...dateNotes] : undefined,
    suggestedCategory: suggestCategory(lines.filter(line => !/^(?:telefon|tel\.?|fax|e-?mail|www\.|kontakt)\b/i.test(line) && !/\b(?:iban|bic|volksbank|sparkasse)\b/i.test(line) && !/\b(?:telefon|tel\.?|fax)\s*[:.]?\s*(?:\+|0)\d/i.test(line)).join('\n')),
    currency: paidCurrency || (hasUsd && !hasEur ? 'USD' : hasEur && !hasUsd ? 'EUR' : undefined),
  };
}

export function parseTesseractTsv(tsv) {
  const rows = String(tsv || '').split(/\r?\n/).filter(Boolean);
  if (!rows.length) return { text: '', confidence: undefined };

  const header = rows[0].split('\t');
  const confidenceIndex = header.indexOf('conf') >= 0 ? header.indexOf('conf') : 10;
  const textIndex = header.indexOf('text') >= 0 ? header.indexOf('text') : 11;
  const lineIndexes = ['page_num', 'block_num', 'par_num', 'line_num']
    .map(column => header.indexOf(column));
  const textLines = [];
  const confidences = [];
  let currentLineKey;
  let currentWords = [];

  const flushLine = () => {
    if (currentWords.length) textLines.push(currentWords.join(' '));
    currentWords = [];
  };

  for (const row of rows.slice(1)) {
    const columns = row.split('\t');
    const confidence = Number(columns[confidenceIndex]);
    if (Number.isFinite(confidence) && confidence >= 0) confidences.push(confidence);

    // TSV level 5 contains one row per recognized word. Its text is the same
    // recognition result that the plain Tesseract output exposes.
    if (columns[0] !== '5' || textIndex >= columns.length) continue;
    const lineKey = lineIndexes.every(index => index >= 0)
      ? lineIndexes.map(index => columns[index]).join('\t')
      : 'line';
    if (currentLineKey !== undefined && lineKey !== currentLineKey) flushLine();
    currentLineKey = lineKey;
    const word = columns[textIndex].trim();
    if (word) currentWords.push(word);
  }
  flushLine();

  return {
    text: textLines.join('\n').trim(),
    confidence: confidences.length
      ? Math.round((confidences.reduce((sum, value) => sum + value, 0) / confidences.length) * 100) / 100
      : undefined,
  };
}

async function runTesseract(inputPath, name) {
  try {
    const { stdout } = await execFileAsync('tesseract', [inputPath, 'stdout', '-l', 'deu+eng', '--psm', '6', 'tsv'], execFileOptions());
    return parseTesseractTsv(stdout);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('Lokales OCR ist im Backend nicht installiert. Bitte das Backend-Image neu bauen.');
    }
    if (isProcessTimeout(error)) throw new Error(timeoutMessage(name));
    throw new Error(`Lokales OCR konnte „${name || 'Beleg'}“ nicht lesen.`);
  }
}

async function extractPdfText(inputPath, name) {
  try {
    const { stdout } = await execFileAsync('pdftotext', ['-layout', inputPath, '-'], execFileOptions());
    return String(stdout || '').trim();
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('Die PDF-Verarbeitung ist im Backend nicht installiert. Bitte das Backend-Image neu bauen.');
    }
    if (isProcessTimeout(error)) throw new Error(timeoutMessage(name));
    throw new Error(`Die PDF „${name || 'Beleg'}“ konnte nicht gelesen werden.`);
  }
}

async function getPdfPageCount(inputPath, name) {
  try {
    const { stdout } = await execFileAsync('pdfinfo', [inputPath], execFileOptions(1024 * 1024));
    const pageMatch = String(stdout || '').match(/^Pages:\s+(\d+)$/m);
    const pageCount = Number(pageMatch?.[1]);
    if (!Number.isInteger(pageCount) || pageCount < 1) throw new Error('Keine PDF-Seiten gefunden.');
    if (pageCount > MAX_PDF_PAGES) throw new Error(`PDF-Belege dürfen höchstens ${MAX_PDF_PAGES} Seiten enthalten.`);
    return pageCount;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('Die PDF-Verarbeitung ist im Backend nicht installiert. Bitte das Backend-Image neu bauen.');
    }
    if (isProcessTimeout(error)) throw new Error(timeoutMessage(name));
    if (error instanceof Error && error.message.includes('höchstens')) throw error;
    throw new Error(`Die PDF „${name || 'Beleg'}“ konnte nicht gelesen werden.`);
  }
}

async function runScannedPdfOcr(inputPath, tempDirectory, name) {
  await getPdfPageCount(inputPath, name);
  const pagePrefix = path.join(tempDirectory, 'page');
  try {
    await execFileAsync('pdftoppm', ['-png', '-r', '180', inputPath, pagePrefix], execFileOptions());
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error('Die PDF-Verarbeitung ist im Backend nicht installiert. Bitte das Backend-Image neu bauen.');
    }
    if (isProcessTimeout(error)) throw new Error(timeoutMessage(name));
    throw new Error(`Die eingescannte PDF „${name || 'Beleg'}“ konnte nicht verarbeitet werden.`);
  }

  const pageFiles = (await fs.readdir(tempDirectory))
    .filter(fileName => /^page-\d+\.png$/i.test(fileName))
    .sort((left, right) => Number(left.match(/-(\d+)\.png$/i)?.[1]) - Number(right.match(/-(\d+)\.png$/i)?.[1]));
  if (!pageFiles.length) throw new Error(`Die eingescannte PDF „${name || 'Beleg'}“ enthält keine lesbaren Seiten.`);

  const pageTexts = [];
  const confidences = [];
  for (const pageFile of pageFiles) {
    const pagePath = path.join(tempDirectory, pageFile);
    const result = await runTesseract(pagePath, name);
    if (result.text) pageTexts.push(result.text);
    if (result.confidence !== undefined) confidences.push(result.confidence);
  }

  return {
    text: pageTexts.join('\n\n').trim(),
    confidence: confidences.length
      ? Math.round((confidences.reduce((sum, value) => sum + value, 0) / confidences.length) * 100) / 100
      : undefined,
  };
}

/**
 * Process images and PDFs inside the backend container. Digital PDFs use
 * their embedded text; image-only PDFs are rendered locally and passed to
 * Tesseract. No file is sent to an external service.
 */
export async function runLocalOcr({ content, contentType, name, workspaceId, dateFormat }) {
  const normalizedContentType = String(contentType || '').toLowerCase();
  const extension = extensionByMimeType[normalizedContentType];
  if (!extension) throw new Error('Für die lokale Belegerkennung werden PDF-, JPG-, PNG- oder WEBP-Dateien unterstützt.');

  const buffer = decodeBase64Content(content);
  return runWithOcrConcurrency(async () => {
    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'solooffice-ocr-'));
    const inputPath = path.join(tempDirectory, `receipt${extension}`);

    try {
      await fs.writeFile(inputPath, buffer);
      let text;
      let confidence;
      if (normalizedContentType === 'application/pdf') {
        text = await extractPdfText(inputPath, name);
        if (!text) {
          ({ text, confidence } = await runScannedPdfOcr(inputPath, tempDirectory, name));
        }
      } else {
        ({ text, confidence } = await runTesseract(inputPath, name));
      }

      return {
        text,
        confidence,
        extractedData: parseExtractedData(text, { dateFormat }),
      };
    } finally {
      await fs.rm(tempDirectory, { recursive: true, force: true });
    }
  }, name, workspaceId);
}
