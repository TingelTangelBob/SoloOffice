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

test('Gutschrift: eigener Belegtyp, positive Beträge und Bezug zur Rechnung in beiden Formaten', async () => {
  const data = { items: [{ id: '0', description: 'Rückerstattung', order: 0, quantity: 2, unitPrice: 50, taxRate: 19, discountType: 'fixed', discountValue: 10 }], globalDiscountType: 'fixed', globalDiscountValue: 9 };
  const document = {
    id: 'g', invoiceNumber: 'GS-1', customerId: 'c', customerName: 'Kunde GmbH', status: 'sent', documentType: 'credit_note', referenceInvoiceNumber: 'RE-1',
    issueDate: new Date('2026-10-15T00:00:00Z'), dueDate: new Date('2026-10-29T00:00:00Z'), createdAt: new Date('2026-10-15T00:00:00Z'),
    ...calculateDocumentMoney(data, { documentType: 'credit_note' }),
  };
  assert.equal(document.total, -96.39);
  const ubl = await (await generateXRechnungXML(document, { format: 'xrechnung', ...options })).text();
  const cii = generateZUGFeRDXML(document, { format: 'zugferd', ...options });
  assert.match(ubl, /<ubl:CreditNote xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"/);
  assert.match(ubl, /<cbc:CreditNoteTypeCode>381</);
  assert.match(ubl, /<cac:InvoiceDocumentReference><cbc:ID>RE-1</);
  assert.match(ubl, /<cac:CreditNoteLine>.*<cbc:CreditedQuantity unitCode="C62">2.00</s);
  assert.doesNotMatch(ubl, /InvoiceLine|InvoicedQuantity|InvoiceTypeCode|<cbc:DueDate>/);
  assert.match(cii, /<ram:TypeCode>381</);
  assert.match(cii, /<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>RE-1</);
  for (const xml of [ubl, cii]) {
    assert.doesNotMatch(xml, />-\d/);
    // Kein Zahlungsaufruf auf das eigene Konto: Bei einer Gutschrift zahlt nicht der Kunde.
    assert.doesNotMatch(xml, /DE02120300000000202051/);
  }
  assert.match(ubl, /<cbc:PayableAmount[^>]*>96.39</);
  assert.match(cii, /<ram:DuePayableAmount>96.39</);
});

// SO-104 und BP-20/BP-21: steuerliche Behandlung zusammen mit Rabatten und Gutschriften.
const euOptions = { ...options, customer: { ...options.customer, country: 'Österreich', city: 'Wien', postalCode: '1010', taxId: 'ATU 123 456 78' } };
const thirdCountryOptions = { company: { ...options.company, taxIdentificationNumber: '12/345/67890' }, customer: { ...options.customer, country: 'USA' } };
const treatments = {
  domestic_reverse_charge: ['AE', options], eu_service: ['AE', euOptions], eu_goods: ['K', euOptions], third_country: ['O', thirdCountryOptions],
  export_goods: ['G', { ...options, customer: { ...options.customer, country: 'Schweiz' } }], exempt: ['E', options], zero_rate: ['Z', options],
};

for (const [vatTreatment, [category, documentOptions]] of Object.entries(treatments)) {
  for (const documentType of ['invoice', 'credit_note']) {
    test(`E-Rechnung ${vatTreatment} (${documentType}): Rabatt trägt dieselbe Steuerkategorie wie Zeile und Summe`, async () => {
      const data = { items: [{ id: '0', description: 'Leistung', order: 0, quantity: 1, unitPrice: 100, taxRate: 0, discountType: 'percentage', discountValue: 10 }], globalDiscountType: 'percentage', globalDiscountValue: 10 };
      const document = { ...invoice(data.items), ...calculateDocumentMoney(data, { documentType }), globalDiscountType: 'percentage', globalDiscountValue: 10, documentType, vatTreatment };
      if (documentType === 'credit_note') document.referenceInvoiceNumber = 'RE-1';
      assert.equal(document.total, documentType === 'credit_note' ? -81 : 81);
      const ubl = await (await generateXRechnungXML(document, { format: 'xrechnung', ...documentOptions })).text();
      const cii = generateZUGFeRDXML(document, { format: 'zugferd', ...documentOptions });
      const ublCategories = [...ubl.matchAll(/<cac:(?:Classified)?TaxCategory><cbc:ID>([^<]+)</g)].map(match => match[1]);
      const ciiCategories = [...cii.matchAll(/<ram:CategoryCode>([^<]+)</g)].map(match => match[1]);
      assert.deepEqual(ublCategories, [category, category, category]);
      assert.deepEqual(ciiCategories, [category, category, category]);
      assert.equal((ubl.match(/<cbc:Percent>/g) || []).length, category === 'O' ? 1 : 3);
      assert.equal((cii.match(/<ram:RateApplicablePercent>/g) || []).length, category === 'O' ? 0 : 3);
      assert.match(ubl, /<cbc:PayableAmount[^>]*>81.00</);
      assert.match(cii, /<ram:DuePayableAmount>81.00</);
      for (const xml of [ubl, cii]) {
        assert.doesNotMatch(xml, />-\d/);
        assert.equal(xml.includes('ATU12345678'), documentOptions === euOptions);
        assert.equal(xml.includes('DE123456789'), category !== 'O');
      }
      // Lieferort nur bei innergemeinschaftlicher Lieferung (BR-IC-12), Verkäuferkennung nur ohne USt-IdNr. (BR-CO-26).
      assert.equal(/<cac:DeliveryLocation>.*<cbc:IdentificationCode>AT</.test(ubl), category === 'K');
      assert.equal(/<ram:ShipToTradeParty>.*<ram:CountryID>AT<.*<\/ram:ShipToTradeParty>/.test(cii), category === 'K');
      assert.equal(ubl.includes('<cac:PartyIdentification><cbc:ID>12/345/67890<'), category === 'O');
      assert.equal(cii.includes('<ram:SellerTradeParty><ram:ID>12/345/67890<'), category === 'O');
    });
  }
}
