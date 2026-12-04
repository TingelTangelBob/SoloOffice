import type { LegalForm, TaxBusinessType } from '../types';

/** Anzeigenamen der Betriebsart, wie in den Firmendaten auswählbar. */
export const taxBusinessTypeLabels: Record<TaxBusinessType, string> = {
  freelance: 'Freiberuflich',
  commercial: 'Gewerblich',
  agriculture: 'Land- und Forstwirtschaft',
  nonprofit: 'Gemeinnützig',
  other: 'Sonstige',
};

/** Anzeigenamen der Rechtsform, wie in den Firmendaten auswählbar. */
export const legalFormLabels: Record<LegalForm, string> = {
  sole_proprietorship: 'Einzelunternehmen',
  partnership: 'Personengesellschaft',
  gbr: 'GbR',
  ug: 'UG (haftungsbeschränkt)',
  gmbh: 'GmbH',
  ag: 'AG',
  eg: 'eG',
  nonprofit: 'Verein / gemeinnützige Organisation',
  other: 'Sonstige',
};

export const taxBusinessTypeLabel = (value?: string | null) =>
  (value && taxBusinessTypeLabels[value as TaxBusinessType]) || value || 'nicht hinterlegt';

export const legalFormLabel = (value?: string | null) =>
  (value && legalFormLabels[value as LegalForm]) || value || 'nicht hinterlegt';
