import type { BankTransaction } from './bankStatement';

/** Was mit einem Kontoumsatz geschehen ist. */
export interface EuerStartDecision {
  kind: 'invoice' | 'receipt' | 'manual' | 'ignored' | 'booked';
  /** Rechnungs- oder Beleg-ID, falls verknüpft. */
  ref?: string;
  label?: string;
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

/** Fortschritt in Prozent für Anzeigen: erledigte Umsätze des gewählten Jahres. */
export function euerStartProgress(state: EuerStartState) {
  const inYear = state.transactions.filter(transaction => transaction.date.startsWith(String(state.year)));
  const done = inYear.filter(transaction => state.decisions[transaction.id]).length;
  return { total: inYear.length, done, open: inYear.length - done };
}
