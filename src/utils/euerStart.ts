import type { BankTransaction, PaymentProvider } from './bankStatement';

/** Was mit einem Kontoumsatz geschehen ist. */
export interface EuerStartDecision {
  /** `transit`: Geldtransit eines Zahlungsdienstleisters (z. B. Stripe-Auszahlung), wird wie `ignored` nicht gebucht. */
  kind: 'invoice' | 'receipt' | 'manual' | 'ignored' | 'booked' | 'transit';
  /** Rechnungs- oder Beleg-ID, falls verknüpft. */
  ref?: string;
  /** Bei Belegen: die EÜR-Buchung dieses Umsatzes (ein Beleg kann mehrere Teilzahlungen haben). */
  entryId?: string;
  label?: string;
  /** Bei Geldtransit: der Zahlungsdienstleister. */
  provider?: PaymentProvider;
}

export interface EuerStartState {
  year: number;
  /** 1 Kontoauszug, 2 Zuordnen, 3 Abschluss. */
  step: 1 | 2 | 3;
  startedAt: string;
  completedAt?: string;
  fileNames: string[];
  transactions: BankTransaction[];
  decisions: Record<string, EuerStartDecision>;
}

export const EUER_START_STEPS = ['Kontoauszug', 'Zuordnen', 'Abschluss'] as const;
export const EUER_START_EVENT = 'solooffice:euer-start-changed';

const storageKey = (workspaceId: string | null | undefined) => `solooffice:euer-start:${workspaceId ?? 'none'}`;

export function readEuerStart(workspaceId: string | null | undefined): EuerStartState | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(workspaceId)) || 'null') as Partial<EuerStartState> | null;
    if (!parsed || typeof parsed.year !== 'number' || !Array.isArray(parsed.transactions)) return null;
    return {
      year: parsed.year,
      step: parsed.step === 2 || parsed.step === 3 ? parsed.step : 1,
      startedAt: parsed.startedAt || new Date().toISOString(),
      completedAt: parsed.completedAt,
      fileNames: Array.isArray(parsed.fileNames) ? parsed.fileNames : [],
      transactions: parsed.transactions,
      decisions: parsed.decisions && typeof parsed.decisions === 'object' ? parsed.decisions : {},
    };
  } catch {
    return null;
  }
}

export function writeEuerStart(workspaceId: string | null | undefined, state: EuerStartState | null) {
  try {
    if (state) localStorage.setItem(storageKey(workspaceId), JSON.stringify(state));
    else localStorage.removeItem(storageKey(workspaceId));
  } catch {
    window.dispatchEvent(new CustomEvent(EUER_START_EVENT, { detail: state }));
    return false;
  }
  window.dispatchEvent(new CustomEvent(EUER_START_EVENT, { detail: state }));
  return true;
}

/** Entscheidungen ohne EÜR-Buchung dahinter: privat oder Geldtransit. */
export const isUnbookedDecision = (decision: EuerStartDecision | undefined) => decision?.kind === 'ignored' || decision?.kind === 'transit';

/** Fortschritt in Prozent für Anzeigen: erledigte Umsätze des gewählten Jahres (auch privat oder Geldtransit). */
export function euerStartProgress(state: EuerStartState) {
  const inYear = state.transactions.filter(transaction => transaction.date.startsWith(String(state.year)));
  const done = inYear.filter(transaction => state.decisions[transaction.id]).length;
  return { total: inYear.length, done, open: inYear.length - done };
}

/** Was der Abgleich über die aktuellen EÜR-Buchungen und Belege wissen muss. */
export interface EuerStartReconcileContext {
  entries: Array<{ id: string; entryType: string; entryDate: string | Date; amount: number; sourceType?: string; sourceId?: string; status?: string }>;
  receipts: Array<{ id: string; linkedEuerEntryId?: string | null }>;
}

const toCents = (value: number) => Math.round(Math.abs(Number(value)) * 100);

/**
 * Gleicht die gemerkten Zuordnungen mit dem tatsächlichen Stand ab. Wurde eine Buchung nach dem Zuordnen
 * gelöscht oder storniert, ist der Kontoumsatz wieder offen und der Beleg wieder frei. „Nicht buchen (privat)“ und
 * Geldtransit bleiben, weil dahinter keine Buchung steht.
 */
export function reconcileDecisions(state: EuerStartState, context: EuerStartReconcileContext) {
  const active = context.entries.filter(entry => (entry.status || 'active') === 'active');
  const activeById = new Map(active.map(entry => [entry.id, entry]));
  const receiptsById = new Map(context.receipts.map(receipt => [receipt.id, receipt]));
  const transactionsById = new Map(state.transactions.map(transaction => [transaction.id, transaction]));
  const decisions: Record<string, EuerStartDecision> = {};
  const reopened: string[] = [];
  const invoiceMembers = new Map<string, string[]>();

  Object.entries(state.decisions).forEach(([id, decision]) => {
    let keep = true;
    if (decision.kind === 'manual' || decision.kind === 'booked') {
      if (decision.ref) keep = activeById.has(decision.ref);
      else if (decision.kind === 'booked') {
        const transaction = transactionsById.get(id);
        keep = !transaction || active.some(entry => entry.entryType === (transaction.amount > 0 ? 'income' : 'expense')
          && String(entry.entryDate).slice(0, 10) === transaction.date && toCents(entry.amount) === toCents(transaction.amount));
      }
    } else if (decision.kind === 'receipt') {
      // Mit eigener Buchung (Teilzahlung): maßgeblich ist diese Buchung; ältere Zuordnungen folgen dem Verweis des Belegs.
      const linked = decision.entryId ?? (decision.ref ? receiptsById.get(decision.ref)?.linkedEuerEntryId : undefined);
      keep = !!linked && activeById.has(linked);
    } else if (decision.kind === 'invoice' && decision.ref) {
      invoiceMembers.set(decision.ref, [...(invoiceMembers.get(decision.ref) ?? []), id]);
    }
    if (decision.kind !== 'invoice' || !decision.ref) {
      if (keep) decisions[id] = decision; else reopened.push(id);
    }
  });

  // Zahlungen einer Rechnung: Die Umsätze bleiben zugeordnet, solange aktive Zahlungsbuchungen sie decken.
  invoiceMembers.forEach((members, invoiceId) => {
    let covered = active.filter(entry => entry.sourceType === 'invoice_payment' && entry.sourceId === invoiceId)
      .reduce((sum, entry) => sum + toCents(entry.amount), 0);
    members
      .sort((left, right) => (transactionsById.get(left)?.date ?? '').localeCompare(transactionsById.get(right)?.date ?? '') || left.localeCompare(right))
      .forEach(id => {
        const transaction = transactionsById.get(id);
        const cents = transaction ? toCents(transaction.amount) : 0;
        if (!transaction || cents <= covered + 1) {
          decisions[id] = state.decisions[id];
          covered = Math.max(0, covered - cents);
        } else reopened.push(id);
      });
  });

  return { decisions, reopened };
}

const transactionsInYear = (state: EuerStartState, id: string) => state.transactions.some(transaction => transaction.id === id && transaction.date.startsWith(String(state.year)));

/** Fortschritt eines gemerkten Kontoauszugs nach dem Abgleich mit den aktuellen Buchungen. */
export function euerStartStatus(state: EuerStartState, context: EuerStartReconcileContext) {
  const { decisions, reopened } = reconcileDecisions(state, context);
  const progress = euerStartProgress({ ...state, decisions });
  const openTransactions = state.transactions.filter(transaction => transaction.date.startsWith(String(state.year)) && !decisions[transaction.id]);
  return { ...progress, reopened: reopened.filter(id => transactionsInYear(state, id)).length, openTransactions };
}


/** Ansicht des Assistenten (Filter und Sortierung), bleibt je Workspace im Browser erhalten. */
export interface EuerStartView {
  filter: 'open' | 'done' | 'manual' | 'all';
  sortMode: 'date' | 'name' | 'group' | 'amount';
}

const SORT_MODES = ['date', 'name', 'group', 'amount'] as const;
const viewStorageKey = (workspaceId: string | null | undefined) => `solooffice:euer-start-view:${workspaceId ?? 'none'}`;

export function readEuerStartView(workspaceId: string | null | undefined): EuerStartView {
  try {
    const parsed = JSON.parse(localStorage.getItem(viewStorageKey(workspaceId)) || 'null') as Partial<EuerStartView> | null;
    const filter = parsed?.filter === 'done' || parsed?.filter === 'manual' || parsed?.filter === 'all' ? parsed.filter : 'open';
    const sortMode = SORT_MODES.find(mode => mode === parsed?.sortMode) ?? 'date';
    return { filter, sortMode };
  } catch {
    return { filter: 'open', sortMode: 'date' };
  }
}

export function writeEuerStartView(workspaceId: string | null | undefined, view: EuerStartView) {
  try {
    localStorage.setItem(viewStorageKey(workspaceId), JSON.stringify(view));
  } catch {
    /* Speicher nicht verfügbar: Ansicht gilt nur für diese Sitzung */
  }
}
