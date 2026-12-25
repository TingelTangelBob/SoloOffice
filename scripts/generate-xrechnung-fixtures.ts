import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { generateXRechnungXML } from '../src/utils/pdf/xrechnungGenerator';
import type { Company, Customer, DocumentTemplate, Invoice, InvoiceItem } from '../src/types';

// Der Generator enthält für die Browser-Laufzeit eine DOMParser-Prüfung. In
// Node übernehmen wir hier nur deren strukturelle Mindestprüfung; die
// verbindliche XML-/Fachregelprüfung führt anschließend KoSIT aus.
if (typeof globalThis.DOMParser === 'undefined') {
  class FixtureDOMParser {
    parseFromString(xml: string) {
      const stack: string[] = [];
      const tags = [...xml.matchAll(/<([^!?][^>]*)>/g)];
      let malformed = tags.length === 0;
      for (const match of tags) {
        const token = match[1].trim();
        const closing = token.startsWith('/');
        const selfClosing = token.endsWith('/');
        const name = token.replace(/^\//, '').replace(/\/$/, '').split(/[\s/]/, 1)[0];
        if (!name) { malformed = true; break; }
        if (closing) {
          if (stack.pop() !== name) { malformed = true; break; }
        } else if (!selfClosing) stack.push(name);
      }
      malformed ||= stack.length > 0;
      const root = xml.match(/<([\w.-]+:)?([\w.-]+)(?:\s[^>]*)?>/)?.[2] || '';
      return {
        querySelector: (selector: string) => selector === 'parsererror' && malformed ? {} : null,
        documentElement: { localName: root },
        getElementsByTagNameNS: (_namespace: string, localName: string) => [...xml.matchAll(new RegExp(`<([\\w.-]+:)?${localName}(?:\\s[^>]*)?>`, 'g'))],
      };
    }
  }
  Object.assign(globalThis, { DOMParser: FixtureDOMParser });
}

// Der Logger der Anwendung liest seine Stufe beim Laden aus dem localStorage.
if (typeof globalThis.localStorage === 'undefined') {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
}
const { generateInvoicePDF } = await import('../src/utils/pdfGenerator');
const { documentFontSource } = await import('../src/utils/pdf/documentFonts');

const outputDirectory = resolve(process.argv[2] || '.test-dist/xrechnung-fixtures');
await mkdir(outputDirectory, { recursive: true });

const company: Company = {
  name: 'Muster & Partner GmbH', address: 'Hauptstraße 1', city: 'Berlin', postalCode: '10115',
  country: 'Deutschland', phone: '+49 30 123456', email: 'rechnung@example.test', taxId: 'DE123456789',
  bankAccount: 'DE02120300000000202051', bic: 'BYLADEM1001', defaultPaymentDays: 14,
};
const customer: Customer = {
  id: 'customer-fixture', customerNumber: 'K-2026-01', name: 'Beispielkunde GmbH', customerType: 'organization',
  email: 'einkauf@example.test', address: 'Markt 2', city: 'Hamburg', postalCode: '20095', country: 'Deutschland',
  createdAt: new Date('2026-01-01T00:00:00Z'),
};
const euCustomer: Customer = { ...customer, name: 'Wien GmbH', address: 'Ringstraße 4', city: 'Wien', postalCode: '1010', country: 'Österreich', taxId: 'ATU 123 456 78' };

function item(id: string, description: string, amount: number, taxRate: number, order: number): InvoiceItem {
  return { id, description, quantity: 1, unitPrice: amount, taxRate, total: amount * (1 + taxRate / 100), order };
}

const scenarios: Array<{ filename: string; company: Company; customer: Customer; items: InvoiceItem[]; subtotal: number; taxAmount: number; total: number; discount?: Pick<Invoice, 'globalDiscountType' | 'globalDiscountValue' | 'globalDiscountAmount'>; document?: Partial<Invoice> }> = [
  {
    filename: 'regelbesteuerung-mehrere-steuersaetze.xml', company,
    customer: { ...customer, name: 'Kunde Regelbesteuerung' },
    items: [item('standard', 'Beratung (19 %)', 100, 19, 1), item('ermaessigt', 'Buch (7 %)', 50, 7, 2)],
    subtotal: 150, taxAmount: 22.5, total: 172.5,
  },
  {
    filename: 'kleinunternehmer-19-ustg.xml', company: { ...company, isSmallBusiness: true },
    customer: { ...customer, name: 'Kunde Kleinunternehmen' },
    items: [item('leistung', 'Dienstleistung nach § 19 UStG', 150, 0, 1)],
    subtotal: 150, taxAmount: 0, total: 150,
  },
  {
    filename: 'ausland-sonderzeichen.xml', company,
    customer: { ...customer, name: 'Müller & Söhne <Österreich>', address: 'Ringstraße 4 & 6', city: 'Wien', postalCode: '1010', country: 'Österreich' },
    items: [item('sonderzeichen', 'Prüfung & Beratung <Paket> „A“', 100, 19, 1)],
    subtotal: 100, taxAmount: 19, total: 119,
  },
  {
    // 10 % Positionsrabatt auf 100 €, danach 10 % Gesamtrabatt auf 90 € + 50 €.
    filename: 'positions-und-gesamtrabatt.xml', company,
    customer: { ...customer, name: 'Kunde Rabatt' },
    items: [
      { ...item('rabatt', 'Beratung mit Rabatt (19 %)', 100, 19, 1), discountType: 'percentage', discountValue: 10, discountAmount: 10, total: 90 },
      item('voll', 'Buch (7 %)', 50, 7, 2),
    ],
    discount: { globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 14 },
    subtotal: 150, taxAmount: 18.54, total: 144.54,
  },
  {
    // Gutschriften liegen in der App mit negativen Beträgen vor.
    filename: 'gutschrift.xml', company,
    customer: { ...customer, name: 'Kunde Gutschrift' },
    items: [{ ...item('gutschrift', 'Rückerstattung Beratung (19 %)', -100, 19, 1), total: -100 }],
    subtotal: -100, taxAmount: -19, total: -119,
    document: { documentType: 'credit_note', referenceInvoiceNumber: 'RE-2026-0042', creditNoteReason: 'Leistung teilweise entfallen' },
  },
  {
    // SO-104: Reverse Charge (AE) zusammen mit Positions- und Gesamtrabatt.
    filename: 'eu-dienstleistung-rabatt.xml', company, customer: euCustomer,
    items: [{ ...item('eu-rabatt', 'Beratung für EU-Unternehmen', 100, 0, 1), discountType: 'percentage', discountValue: 10, discountAmount: 10, total: 90 }],
    discount: { globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 9 },
    subtotal: 100, taxAmount: 0, total: 81,
    document: { vatTreatment: 'eu_service' },
  },
  {
    filename: 'eu-gutschrift.xml', company, customer: euCustomer,
    items: [{ ...item('eu-gutschrift', 'Rückerstattung Beratung', -100, 0, 1), total: -100 }],
    subtotal: -100, taxAmount: 0, total: -100,
    document: { documentType: 'credit_note', vatTreatment: 'eu_service', referenceInvoiceNumber: 'RE-2026-0043', creditNoteReason: 'Leistung teilweise entfallen' },
  },
  {
    filename: 'eu-lieferung-rabatt.xml', company, customer: euCustomer,
    items: [item('eu-ware', 'Ware für EU-Unternehmen', 100, 0, 1)],
    discount: { globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 10 },
    subtotal: 100, taxAmount: 0, total: 90,
    document: { vatTreatment: 'eu_goods' },
  },
  {
    filename: 'drittland-rabatt.xml', company: { ...company, taxIdentificationNumber: '12/345/67890' },
    customer: { ...customer, name: 'Example Inc.', address: '1 Main Street', city: 'New York', postalCode: '10001', country: 'USA' },
    items: [item('drittland', 'Beratung', 100, 0, 1)],
    discount: { globalDiscountType: 'percentage', globalDiscountValue: 10, globalDiscountAmount: 10 },
    subtotal: 100, taxAmount: 0, total: 90,
    document: { vatTreatment: 'third_country' },
  },
  {
    // Kleinunternehmer ohne USt-IdNr.: Die Steuernummer ist die einzige Steuerkennung (BR-E-02, BR-CO-26).
    filename: 'kleinunternehmer-ohne-ust-id.xml', company: { ...company, isSmallBusiness: true, taxId: '', taxIdentificationNumber: '12/345/67890' },
    customer: { ...customer, name: 'Kunde ohne USt-IdNr.' },
    items: [item('steuernummer', 'Dienstleistung nach § 19 UStG', 80, 0, 1)],
    subtotal: 80, taxAmount: 0, total: 80,
  },
  {
    filename: 'regelbesteuerung-ohne-ust-id.xml', company: { ...company, taxId: '', taxIdentificationNumber: '12/345/67890' },
    customer: { ...customer, name: 'Łukasz Dvořák GmbH' },
    items: [item('steuernummer-regel', 'Übersetzung Polnisch–Tschechisch: łódź, žluťoučký', 100, 19, 1)],
    subtotal: 100, taxAmount: 19, total: 119,
  },
  {
    filename: 'reverse-charge-inland.xml', company, customer: { ...customer, name: 'Bau GmbH', taxId: 'DE987654321' },
    items: [item('bauleistung', 'Bauleistung', 100, 0, 1)],
    subtotal: 100, taxAmount: 0, total: 100,
    document: { vatTreatment: 'domestic_reverse_charge' },
  },
  {
    filename: 'ausfuhr.xml', company, customer: { ...customer, name: 'Zürich AG', address: 'Seestraße 1', city: 'Zürich', postalCode: '8001', country: 'Schweiz' },
    items: [item('ausfuhr', 'Ware', 100, 0, 1)],
    subtotal: 100, taxAmount: 0, total: 100,
    document: { vatTreatment: 'export_goods' },
  },
  {
    filename: 'steuerfrei-unterricht.xml', company: { ...company, taxId: '', taxIdentificationNumber: '12/345/67890' }, customer: { ...customer, name: 'Kunde Unterricht' },
    items: [item('unterricht', 'Unterricht', 100, 0, 1)],
    subtotal: 100, taxAmount: 0, total: 100,
    document: { vatTreatment: 'exempt' },
  },
  {
    filename: 'nullsteuersatz-photovoltaik.xml', company, customer: { ...customer, name: 'Kunde Photovoltaik' },
    items: [item('pv', 'Photovoltaikanlage 9,8 kWp', 9000, 0, 1)],
    subtotal: 9000, taxAmount: 0, total: 9000,
    document: { vatTreatment: 'zero_rate' },
  },
  {
    // SO-113: im Shop schon bezahlt, zu zahlen bleibt nichts.
    filename: 'shop-bereits-bezahlt.xml', company, customer: { ...customer, name: 'Kunde Onlineshop' },
    items: [item('shop', 'Tischleuchte', 100, 19, 1)],
    subtotal: 100, taxAmount: 19, total: 119,
    document: { prepaidOn: '2026-10-14' },
  },
];

// Schriften liegen im Repository; ohne Webserver werden sie direkt gelesen.
documentFontSource.load = async url => {
  const bytes = await readFile(resolve('src/assets/fonts', basename(url).replace(/-[\w-]{8}\.ttf$/, '.ttf')));
  return new Uint8Array(bytes).buffer;
};
const fonts = ['helvetica', 'times', 'courier'] as const;

for (const [index, scenario] of scenarios.entries()) {
  const invoice: Invoice = {
    id: `invoice-fixture-${index + 1}`, invoiceNumber: `TEST-2026-${String(index + 1).padStart(3, '0')}`,
    customerId: scenario.customer.id, customerName: scenario.customer.name,
    issueDate: new Date('2026-10-15T00:00:00Z'), dueDate: new Date('2026-10-29T00:00:00Z'),
    items: scenario.items, subtotal: scenario.subtotal, taxAmount: scenario.taxAmount, total: scenario.total, ...scenario.discount,
    status: 'sent', documentType: 'invoice', createdAt: new Date('2026-10-15T00:00:00Z'), ...scenario.document,
  };
  const xml = await generateXRechnungXML(invoice, { format: 'xrechnung', company: scenario.company, customer: scenario.customer });
  await writeFile(resolve(outputDirectory, scenario.filename), await xml.text(), 'utf8');
  // Dieselbe Rechnung als ZUGFeRD-PDF; die drei Dokumentschriften wechseln sich ab.
  const pdf = await generateInvoicePDF(invoice, {
    format: 'zugferd', customer: scenario.customer, company: {
      ...scenario.company,
      documentTemplates: [{ id: 'fixture', name: 'Prüfvorlage', documentType: 'invoice', isDefault: true, layout: 'classic', fontFamily: fonts[index % fonts.length] } as DocumentTemplate],
    },
  });
  await writeFile(resolve(outputDirectory, scenario.filename.replace(/\.xml$/, '.pdf')), new Uint8Array(await pdf.arrayBuffer()));
}

console.log(`${scenarios.length} XRechnungen und ZUGFeRD-PDFs erzeugt: ${outputDirectory}`);
