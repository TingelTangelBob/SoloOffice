import type { EuerEntryCategory } from '../types';

/** Anzeigenamen der EÜR-Kategorien, gemeinsam für EÜR, Dashboard und Auswertungen. */
export const euerCategoryLabels: Record<EuerEntryCategory, string> = {
  operating_income: 'Betriebseinnahmen (Rechnungen)',
  other_income: 'Sonstige Einnahmen',
  materials: 'Material und Waren',
  office: 'Bürobedarf',
  software: 'Software, Hosting und Lizenzen',
  telecommunications: 'Telefon und Internet',
  travel: 'Reisekosten',
  vehicle: 'Fahrzeugkosten',
  marketing: 'Werbung und Marketing',
  professional_services: 'Fremdleistungen',
  insurance: 'Versicherungen',
  bank_fees: 'Bankgebühren',
  rent: 'Miete und Raumkosten',
  memberships: 'Kammern und Verbände',
  allowance: 'Pauschalen',
  other_expense: 'Sonstige Betriebsausgaben',
  vat_payment: 'Umsatzsteuer an das Finanzamt',
  vat_refund: 'Umsatzsteuer-Erstattung',
};
