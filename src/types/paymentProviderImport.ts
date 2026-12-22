/** Vertrag des Imports für Zahlungsdienstleister. Beträge in der Vorschau sind Cent. */
export interface PaymentProviderImportRequest {
  provider: 'stripe';
  rows: Array<Record<string, string>>;
  accountKey: string;
  incomeTaxRate: number;
  feeTaxRate: number;
  dryRun: boolean;
  previewDigest?: string;
}

export interface PaymentProviderImportRow {
  rowNumber: number;
  externalId: string;
  date: string | null;
  amountCents: number | null;
  feeCents: number | null;
  status: 'valid' | 'duplicate' | 'error';
  messages: string[];
}

export interface PaymentProviderImportResponse {
  dryRun: boolean;
  rows: PaymentProviderImportRow[];
  summary: { total: number; valid: number; duplicate: number; errors: number; amountCents: number; feeCents: number };
  /** Hinweise, die die Übernahme nicht blockieren, etwa mögliche Doppelzählung mit Auszahlungen aus dem Kontoauszug. */
  warnings?: string[];
  previewDigest: string;
  runId: string | null;
}
