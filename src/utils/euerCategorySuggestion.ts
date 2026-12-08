import type { EuerEntry, EuerEntryCategory } from '../types';
import type { BankTransaction } from './bankStatement';

/**
 * Kategorie-Vorschläge für Buchungen ohne Beleg (SO-70).
 *
 * Stufe 2 (zuerst geprüft): Eine frühere Buchung mit derselben Gegenstelle gibt Kategorie und
 * Steuersatz vor. Stufe 1: Stichwörter in Gegenstelle und Verwendungszweck. Sonst bleibt es bei
 * „Sonstige Einnahmen“ bzw. „Sonstige Betriebsausgaben“.
 */

export type CategorySuggestionSource = 'history' | 'keyword' | 'default';

export interface CategorySuggestion {
  category: EuerEntryCategory;
  taxRate: number;
  source: CategorySuggestionSource;
  /** Kurzer Grund für die Anzeige, z. B. die frühere Buchung oder das gefundene Stichwort. */
  reason: string;
}

interface KeywordRule { category: EuerEntryCategory; words: string[] }

/** Reihenfolge zählt: Die erste passende Regel gewinnt. */
export const EXPENSE_KEYWORD_RULES: KeywordRule[] = [
  { category: 'allowance', words: ['pauschale', 'pauschalen', 'homeoffice'] },
  { category: 'software', words: ['software', 'cloud', 'hosting', 'lizenz', 'saas', 'adobe', 'microsoft', 'github', 'hetzner', 'ionos', 'strato', 'dropbox'] },
  { category: 'telecommunications', words: ['telefon', 'internet', 'mobilfunk', 'telekommunikation', 'telekom', 'vodafone'] },
  { category: 'office', words: ['büro', 'papier', 'drucker', 'schreibwaren', 'toner'] },
  { category: 'materials', words: ['material', 'ware', 'rohstoff', 'ersatzteil'] },
  { category: 'travel', words: ['bahn', 'hotel', 'reise', 'flug', 'taxi', 'übernacht', 'lufthansa', 'mietwagen'] },
  { category: 'vehicle', words: ['tank', 'diesel', 'benzin', 'parkhaus', 'parken', 'parkplatz', 'parkgebühr', 'fahrzeug', 'kfz'] },
  { category: 'marketing', words: ['werbung', 'anzeige', 'marketing', 'druck'] },
  { category: 'professional_services', words: ['beratung', 'steuerberater', 'anwalt', 'fremdleistung'] },
  { category: 'memberships', words: ['ihk', 'kammer', 'verband', 'mitglied'] },
  { category: 'insurance', words: ['versicherung', 'beitrag'] },
  { category: 'bank_fees', words: ['bank', 'gebühr', 'konto', 'transaktion'] },
  { category: 'rent', words: ['miete', 'pacht', 'coworking'] },
];

export const INCOME_KEYWORD_RULES: KeywordRule[] = [
  { category: 'operating_income', words: ['rechnung', 'honorar', 'auftrag'] },
  { category: 'other_income', words: ['erstattung', 'zinsen', 'gutschrift'] },
];

/** Kategorien, die üblicherweise ohne Umsatzsteuer gebucht werden. */
const TAX_FREE_CATEGORIES = new Set<EuerEntryCategory>(['bank_fees', 'insurance', 'memberships']);

const normalize = (text: string) => text.toLocaleLowerCase('de-DE');

/** Erste Regel, deren Stichwort im Text vorkommt; `null`, wenn keine passt. */
export function keywordCategory(text: string, rules: KeywordRule[] = EXPENSE_KEYWORD_RULES): { category: EuerEntryCategory; word: string } | null {
  const normalized = normalize(text);
  for (const rule of rules) {
    const word = rule.words.find(item => normalized.includes(item));
    if (word) return { category: rule.category, word };
  }
  return null;
}

const LEGAL_FORMS = new Set(['gmbh', 'mbh', 'ag', 'ug', 'kg', 'ohg', 'gbr', 'ek', 'e.k', 'e.k.', 'co', 'se', 'inc', 'ltd', 'llc', 'haftungsbeschränkt']);

/**
 * Vergleichsschlüssel einer Gegenstelle: klein, ohne Ziffern, Satzzeichen und Rechtsform,
 * höchstens die ersten drei Wörter. „Telekom Deutschland GmbH“ und „TELEKOM DEUTSCHLAND“ ergeben denselben Schlüssel.
 */
export function counterpartyKey(text: string): string {
  return normalize(text)
    .replace(/[0-9]+/g, ' ')
    .replace(/[.,;:/\\*#_()&+'"-]+/g, ' ')
    .split(/\s+/)
    .filter(word => word && !LEGAL_FORMS.has(word))
    .slice(0, 3)
    .join(' ');
}

const sameCounterparty = (left: string, right: string) => {
  if (left.length < 3 || right.length < 3) return false;
  if (left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.length >= 4 && long.startsWith(`${short} `);
};

const dateValue = (value: EuerEntry['entryDate'] | string) => String(value).slice(0, 10);

/** Gegenstelle einer früheren Buchung: aus der Notiz „Kontoauszug: …“, sonst die Beschreibung. */
const entryCounterparty = (entry: Pick<EuerEntry, 'description' | 'notes'>) => {
  const fromNote = /Kontoauszug: ([^–·]+)/.exec(entry.notes || '')?.[1]?.trim();
  return [fromNote, entry.description].filter((item): item is string => !!item);
};

/**
 * Vorschlag für Kategorie und Steuersatz eines Kontoumsatzes ohne Beleg.
 * `allowed` begrenzt auf die Kategorien, die die Oberfläche anbietet.
 */
export function suggestBankCategory(
  transaction: Pick<BankTransaction, 'amount' | 'counterparty' | 'purpose'>,
  entries: Array<Pick<EuerEntry, 'entryType' | 'entryDate' | 'description' | 'notes' | 'category' | 'taxRate' | 'status' | 'sourceType'>>,
  options: { smallBusiness: boolean; allowed?: EuerEntryCategory[] },
): CategorySuggestion {
  const income = transaction.amount > 0;
  const fallback: EuerEntryCategory = income ? 'other_income' : 'other_expense';
  const allowed = (category: EuerEntryCategory) => !options.allowed || options.allowed.includes(category);
  const rate = (value: number) => (options.smallBusiness ? 0 : value);

  const key = counterpartyKey(transaction.counterparty || '');
  if (key) {
    const earlier = entries
      .filter(entry => entry.status !== 'voided' && entry.entryType === (income ? 'income' : 'expense'))
      .filter(entry => entry.sourceType !== 'invoice_payment' && allowed(entry.category))
      .filter(entry => entryCounterparty(entry).some(name => sameCounterparty(key, counterpartyKey(name))))
      .sort((left, right) => dateValue(right.entryDate).localeCompare(dateValue(left.entryDate)));
    const latest = earlier[0];
    if (latest) {
      return {
        category: latest.category,
        taxRate: rate(Number(latest.taxRate) || 0),
        source: 'history',
        reason: `wie „${latest.description}“ am ${dateValue(latest.entryDate).split('-').reverse().join('.')}`,
      };
    }
  }

  const text = [transaction.counterparty, transaction.purpose].filter(Boolean).join(' ');
  const match = keywordCategory(text, income ? INCOME_KEYWORD_RULES : EXPENSE_KEYWORD_RULES);
  if (match && allowed(match.category)) {
    return {
      category: match.category,
      taxRate: rate(TAX_FREE_CATEGORIES.has(match.category) ? 0 : 19),
      source: 'keyword',
      reason: `nach Stichwort „${match.word}“`,
    };
  }
  return { category: fallback, taxRate: rate(19), source: 'default', reason: '' };
}
