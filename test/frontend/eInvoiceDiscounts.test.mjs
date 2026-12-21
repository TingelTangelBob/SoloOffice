import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

// Die Wohlgeformtheit prüft xrechnungPaymentMeans.test.mjs; hier geht es nur um die Beträge.
globalThis.DOMParser ??= class {
  parseFromString(xml) {
    return {
      querySelector: () => null,
      documentElement: { localName: xml.match(/<([\w.-]+:)?([\w.-]+)(?:\s[^>]*)?>/)?.[2] || '' },
      getElementsByTagNameNS: (_namespace, name) => [...xml.matchAll(new RegExp(`<([\\w.-]+:)?${name}[\\s>]`, 'g'))],
    };
  }
};

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const vite = await createServer({ configFile: false, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' });
const { generateXRechnungXML } = await vite.ssrLoadModule('/src/utils/pdf/xrechnungGenerator.ts');
const { generateZUGFeRDXML } = await vite.ssrLoadModule('/src/utils/pdf/zugferdGenerator.ts');
const { calculateDocumentMoney } = await vite.ssrLoadModule('/backend/utils/documentMoney.js');
after(() => vite.close());

const options = {
  company: {
    name: 'Beispielfirma GmbH', address: 'Teststraße 1', city: 'Berlin', postalCode: '10115', country: 'Deutschland',
    phone: '+49 30 123456', email: 'firma@example.test', taxId: 'DE123456789', bankAccount: 'DE02120300000000202051', defaultPaymentDays: 14,
  },
  customer: {
    id: 'c', customerNumber: 'K-1', name: 'Kunde GmbH', customerType: 'organization', email: 'kunde@example.test',
    address: 'Markt 2', city: 'Hamburg', postalCode: '20095', country: 'Deutschland', createdAt: new Date('2026-01-01T00:00:00Z'),
  },
};
const invoice = (items, discount = {}) => {
  const data = { items: items.map((item, index) => ({ id: `${index}`, description: 'Leistung', order: index, ...item })), ...discount };
  return {
    id: 'i', invoiceNumber: 'RE-1', customerId: 'c', customerName: 'Kunde GmbH', status: 'sent', documentType: 'invoice',
    issueDate: new Date('2026-10-15T00:00:00Z'), dueDate: new Date('2026-10-29T00:00:00Z'), createdAt: new Date('2026-10-15T00:00:00Z'),
    ...data, ...calculateDocumentMoney(data),
  };
};
const cents = value => Math.round(Number(value) * 100);
const all = (xml, pattern) => [...xml.matchAll(pattern)].map(match => cents(match[1]));
const sum = values => values.reduce((total, value) => total + value, 0);

const cases = {
  'ohne Rabatt': invoice([{ quantity: 2, unitPrice: 50, taxRate: 19 }]),
  'nur Positionsrabatt': invoice([{ quantity: 1, unitPrice: 100, taxRate: 19, discountType: 'percentage', discountValue: 10 }]),
  'Positions- und Gesamtrabatt, zwei Steuersätze': invoice([
    { quantity: 1, unitPrice: 100, taxRate: 19, discountType: 'percentage', discountValue: 10 },
    { quantity: 1, unitPrice: 50, taxRate: 7 },
  ], { globalDiscountType: 'percentage', globalDiscountValue: 10 }),
  'Restcent und Halbcent': invoice([
    { quantity: 1.5, unitPrice: 0.33, taxRate: 19 }, { quantity: 1, unitPrice: 33.33, taxRate: 7 }, { quantity: 3, unitPrice: 9.99, taxRate: 0 },
  ], { globalDiscountType: 'fixed', globalDiscountValue: 5 }),
};

for (const [name, document] of Object.entries(cases)) {
  test(`E-Rechnung ${name}: Zeilen, Kopfrabatt und Steuerbasis gehen in beiden Formaten auf`, async () => {
    const ubl = await (await generateXRechnungXML(document, { format: 'xrechnung', ...options })).text();
    const cii = generateZUGFeRDXML(document, { format: 'zugferd', ...options });
    const [ublHead, ublLines] = [ubl.slice(0, ubl.indexOf('<cac:InvoiceLine>')), ubl.slice(ubl.indexOf('<cac:InvoiceLine>'))];
    const ciiHead = cii.slice(cii.indexOf('<ram:ApplicableHeaderTradeSettlement>'));
    const ciiLines = cii.slice(0, cii.indexOf('<ram:ApplicableHeaderTradeAgreement>'));
    const formats = [{
      lines: all(ublLines, /<cbc:LineExtensionAmount[^>]*>([^<]+)</g),
      lineTotal: all(ublHead, /<cbc:LineExtensionAmount[^>]*>([^<]+)</g)[0],
      allowances: all(ublHead, /<cbc:AllowanceChargeReason>Rabatt<\/cbc:AllowanceChargeReason><cbc:Amount[^>]*>([^<]+)</g),
      allowanceTotal: all(ublHead, /<cbc:AllowanceTotalAmount[^>]*>([^<]+)</g)[0],
      basis: all(ublHead, /<cbc:TaxExclusiveAmount[^>]*>([^<]+)</g)[0],
      bases: all(ublHead, /<cbc:TaxableAmount[^>]*>([^<]+)</g),
    }, {
      lines: all(ciiLines, /<ram:LineTotalAmount>([^<]+)</g),
      lineTotal: all(ciiHead, /<ram:LineTotalAmount>([^<]+)</g)[0],
      allowances: all(ciiHead, /<ram:ActualAmount>([^<]+)</g),
      allowanceTotal: all(ciiHead, /<ram:AllowanceTotalAmount>([^<]+)</g)[0] ?? 0,
      basis: all(ciiHead, /<ram:TaxBasisTotalAmount>([^<]+)</g)[0],
      bases: all(ciiHead, /<ram:BasisAmount>([^<]+)</g),
    }];
    for (const format of formats) {
      assert.equal(sum(format.lines), format.lineTotal, 'BR-CO-10: Summe der Zeilen');
      assert.equal(sum(format.allowances), format.allowanceTotal, 'BR-CO-11: Summe der Kopfrabatte');
      assert.equal(format.lineTotal - format.allowanceTotal, format.basis, 'BR-CO-13: Netto nach Rabatt');
      assert.equal(sum(format.bases), format.basis, 'Steuerbasis je Satz');
      assert.equal(format.basis, cents(document.discountedSubtotal), 'gespeicherter Nettobetrag');
    }
    assert.deepEqual(formats[0].lines, formats[1].lines);
  });
}
