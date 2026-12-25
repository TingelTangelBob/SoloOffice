/** XRechnung 3.0 XML generator (UBL 2.1). */

import { Invoice } from '../../types';
import { PDFOptions } from '../pdfGenerator';
import { escapeXML, formatAmountForXML, countryCode, taxCategoryCode, taxExemptionReason, invoiceTaxContext, sellerTaxIds } from './xmlUtils';
import { calculateEInvoiceAmounts, calculateTaxBreakdown } from './taxCalculations';
import { getEffectivePaymentInformation } from '../paymentInformation';
import { assertEInvoiceXML } from './eInvoiceValidation';
import { resolveServiceDate } from '../serviceDate';

function dateValue(value: string | Date) {
  return resolveServiceDate({ issueDate: value, serviceDate: null });
}

export function generateXRechnungXML(invoice: Invoice, options: PDFOptions): Promise<Blob> {
  if (invoice.documentSnapshot?.version === 1) {
    options = { ...options, company: invoice.documentSnapshot.company, customer: invoice.documentSnapshot.customer };
  }
  const paymentInfo = getEffectivePaymentInformation(options.company);
  const currency = escapeXML(options.company.currency || 'EUR');
  const isCreditNote = invoice.documentType === 'credit_note';
  // Gutschriften sind intern negativ gespeichert. In der E-Rechnung sagt der Belegtyp (CreditNote, 381), dass es
  // eine Gutschrift ist; Preise und Beträge müssen positiv sein (EN 16931, BR-27).
  const money = (value: number) => formatAmountForXML(isCreditNote ? -value : value);
  const documentTag = isCreditNote ? 'CreditNote' : 'Invoice';
  const quantityTag = isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity';
  const isSmallBusiness = options.company.isSmallBusiness === true;
  const buyerReference = options.customer.leitwegId || options.customer.customerNumber || 'KUNDE';
  const prepaid = Boolean(invoice.prepaidOn) && !isCreditNote;
  const bankAccount = prepaid ? '' : paymentInfo?.bankAccount || options.company.bankAccount || '';
  const accountHolder = paymentInfo?.accountHolder || options.company.name || '';
  const bic = paymentInfo?.bic || options.company.bic || '';
  const paymentTerms = prepaid ? 'Der Betrag ist bereits bezahlt.' : paymentInfo?.paymentTerms
    || (options.company.defaultPaymentDays !== undefined ? `Zahlbar innerhalb von ${options.company.defaultPaymentDays} Tagen.` : '');
  // BG-16 is mandatory in XRechnung even if no bank account is configured.
  // Code 1 (instrument not defined) carries no account data requirements.
  const paymentMeans = `
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>${bankAccount && !isCreditNote ? '58' : '1'}</cbc:PaymentMeansCode>
    ${isCreditNote ? `<cbc:PaymentDueDate>${dateValue(invoice.dueDate || invoice.issueDate)}</cbc:PaymentDueDate>` : ''}
    ${bankAccount && !isCreditNote ? `<cac:PayeeFinancialAccount>
      <cbc:ID>${escapeXML(bankAccount.replace(/\s/g, ''))}</cbc:ID>
      <cbc:Name>${escapeXML(accountHolder)}</cbc:Name>
      ${bic ? `<cac:FinancialInstitutionBranch><cbc:ID>${escapeXML(bic)}</cbc:ID></cac:FinancialInstitutionBranch>` : ''}
    </cac:PayeeFinancialAccount>` : ''}
  </cac:PaymentMeans>`;
  const paymentTermsXml = paymentTerms && !isCreditNote ? `<cac:PaymentTerms><cbc:Note>${escapeXML(paymentTerms)}</cbc:Note></cac:PaymentTerms>` : '';
  const taxContext = invoiceTaxContext(invoice, options.customer, isSmallBusiness);
  const treatment = taxContext.treatment;
  const reverseChargeNote = taxContext.clause;
  const seller = sellerTaxIds(options.company, taxContext.showSellerVatId);
  // BR-O-02: Bei „nicht steuerbar“ (O) keine USt-IdNr.; stattdessen die Steuernummer (BT-32), falls vorhanden.
  const sellerTaxSchemes = [
    seller.vatId ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXML(seller.vatId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '',
    seller.taxNumber ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXML(seller.taxNumber)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>FC</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '',
  ].join('');
  const buyerTaxScheme = taxContext.showBuyerVatId && options.customer.taxId
    ? `<cac:PartyTaxScheme><cbc:CompanyID>${escapeXML(options.customer.taxId.replace(/[^A-Za-z0-9]/g, '').toUpperCase())}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '';
  // BR-CO-26: Ohne USt-IdNr. braucht der Verkäufer eine andere Kennung (BT-29), hier die Steuernummer.
  const sellerIdentification = seller.taxNumber
    ? `<cac:PartyIdentification><cbc:ID>${escapeXML(seller.taxNumber)}</cbc:ID></cac:PartyIdentification>` : '';
  // BR-IC-12: Eine innergemeinschaftliche Lieferung nennt den Lieferort; maßgeblich ist die Kundenanschrift.
  const deliveryLocation = taxContext.category === 'K'
    ? `<cac:DeliveryLocation><cac:Address><cbc:StreetName>${escapeXML(options.customer.address)}</cbc:StreetName><cbc:CityName>${escapeXML(options.customer.city)}</cbc:CityName><cbc:PostalZone>${escapeXML(options.customer.postalCode)}</cbc:PostalZone><cac:Country><cbc:IdentificationCode>${countryCode(options.customer.country)}</cbc:IdentificationCode></cac:Country></cac:Address></cac:DeliveryLocation>` : '';
  const noteContent = [
    invoice.referenceInvoiceNumber ? `Bezug zur Rechnung: ${invoice.referenceInvoiceNumber}` : '',
    invoice.creditNoteReason ? `Grund: ${invoice.creditNoteReason}` : '',
    invoice.notes || '',
    reverseChargeNote,
  ].filter(Boolean).join('\n');
  const taxBreakdown = calculateTaxBreakdown(invoice.items, invoice);
  const amounts = calculateEInvoiceAmounts(invoice);

  const xmlContent = `<?xml version="1.0" encoding="utf-8"?>
<ubl:${documentTag} xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:${documentTag}-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>${escapeXML(invoice.invoiceNumber)}</cbc:ID>
  <cbc:IssueDate>${dateValue(invoice.issueDate)}</cbc:IssueDate>
  ${isCreditNote ? '<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>' : `<cbc:DueDate>${dateValue(invoice.dueDate)}</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>`}
  ${noteContent ? `<cbc:Note>${escapeXML(noteContent)}</cbc:Note>` : ''}
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>${escapeXML(buyerReference)}</cbc:BuyerReference>
  ${isCreditNote && invoice.referenceInvoiceNumber ? `<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${escapeXML(invoice.referenceInvoiceNumber)}</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>` : ''}
  <cac:AccountingSupplierParty><cac:Party>
    <cbc:EndpointID schemeID="EM">${escapeXML(options.company.email)}</cbc:EndpointID>
    ${sellerIdentification}
    <cac:PartyName><cbc:Name>${escapeXML(options.company.name)}</cbc:Name></cac:PartyName>
    <cac:PostalAddress>
      <cbc:StreetName>${escapeXML(options.company.address)}</cbc:StreetName>
      <cbc:CityName>${escapeXML(options.company.city)}</cbc:CityName>
      <cbc:PostalZone>${escapeXML(options.company.postalCode)}</cbc:PostalZone>
      <cac:Country><cbc:IdentificationCode>${countryCode(options.company.country)}</cbc:IdentificationCode></cac:Country>
    </cac:PostalAddress>
    ${sellerTaxSchemes}
    <cac:PartyLegalEntity><cbc:RegistrationName>${escapeXML(options.company.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
    <cac:Contact><cbc:Name>${escapeXML(options.company.name)}</cbc:Name><cbc:Telephone>${escapeXML(options.company.phone)}</cbc:Telephone><cbc:ElectronicMail>${escapeXML(options.company.email)}</cbc:ElectronicMail></cac:Contact>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party>
    <cbc:EndpointID schemeID="EM">${escapeXML(options.customer.email)}</cbc:EndpointID>
    <cac:PartyName><cbc:Name>${escapeXML(options.customer.name)}</cbc:Name></cac:PartyName>
    <cac:PostalAddress>
      <cbc:StreetName>${escapeXML(options.customer.address)}${options.customer.addressSupplement ? `, ${escapeXML(options.customer.addressSupplement)}` : ''}</cbc:StreetName>
      <cbc:CityName>${escapeXML(options.customer.city)}</cbc:CityName>
      <cbc:PostalZone>${escapeXML(options.customer.postalCode)}</cbc:PostalZone>
      <cac:Country><cbc:IdentificationCode>${countryCode(options.customer.country)}</cbc:IdentificationCode></cac:Country>
    </cac:PostalAddress>
    ${buyerTaxScheme}
    <cac:PartyLegalEntity><cbc:RegistrationName>${escapeXML(options.customer.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingCustomerParty>
  <cac:Delivery><cbc:ActualDeliveryDate>${dateValue(resolveServiceDate(invoice))}</cbc:ActualDeliveryDate>${deliveryLocation}</cac:Delivery>
  ${paymentMeans}
  ${paymentTermsXml}
  ${amounts.allowances.map(({ rate, amount }) => `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rabatt</cbc:AllowanceChargeReason><cbc:Amount currencyID="${currency}">${money(amount)}</cbc:Amount><cac:TaxCategory><cbc:ID>${taxCategoryCode(rate, isSmallBusiness, treatment)}</cbc:ID>${taxCategoryCode(rate, isSmallBusiness, treatment) === 'O' ? '' : `<cbc:Percent>${formatAmountForXML(rate)}</cbc:Percent>`}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge>`).join('')}
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${currency}">${money(invoice.taxAmount)}</cbc:TaxAmount>
    ${/* BR-DE-14: In der Steuersumme steht der Satz immer, auch 0 % bei „nicht steuerbar“ (O). */ Object.entries(taxBreakdown).sort(([a], [b]) => Number(a) - Number(b)).map(([rate, breakdown]) => {
      const category = taxCategoryCode(Number(rate), isSmallBusiness, treatment);
      const exemption = taxExemptionReason(category, treatment);
      return `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="${currency}">${money(breakdown.taxableAmount)}</cbc:TaxableAmount><cbc:TaxAmount currencyID="${currency}">${money(breakdown.taxAmount)}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${formatAmountForXML(Number(rate))}</cbc:Percent>${exemption ? `<cbc:TaxExemptionReason>${escapeXML(exemption)}</cbc:TaxExemptionReason>` : ''}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
    }).join('')}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${currency}">${money(amounts.lineTotal)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${currency}">${money(amounts.taxableTotal)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${currency}">${money(invoice.total)}</cbc:TaxInclusiveAmount>
    <cbc:AllowanceTotalAmount currencyID="${currency}">${money(amounts.allowanceTotal)}</cbc:AllowanceTotalAmount>
    <cbc:ChargeTotalAmount currencyID="${currency}">0.00</cbc:ChargeTotalAmount><cbc:PrepaidAmount currencyID="${currency}">${money(prepaid ? invoice.total : 0)}</cbc:PrepaidAmount><cbc:PayableAmount currencyID="${currency}">${money(prepaid ? 0 : invoice.total)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  ${invoice.items.map((item, index) => {
    const category = taxCategoryCode(item.taxRate, isSmallBusiness, treatment);
    const exemption = taxExemptionReason(category, treatment);
    const line = amounts.lines[index];
    return `<cac:${documentTag}Line><cbc:ID>${index + 1}</cbc:ID><cbc:${quantityTag} unitCode="C62">${formatAmountForXML(item.quantity)}</cbc:${quantityTag}><cbc:LineExtensionAmount currencyID="${currency}">${money(line.net)}</cbc:LineExtensionAmount>${line.discount ? `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rabatt</cbc:AllowanceChargeReason><cbc:Amount currencyID="${currency}">${money(line.discount)}</cbc:Amount></cac:AllowanceCharge>` : ''}<cac:Item><cbc:Description>${escapeXML(item.description)}</cbc:Description><cbc:Name>${escapeXML(item.description)}</cbc:Name><cac:SellersItemIdentification><cbc:ID>ITEM-${index + 1}</cbc:ID></cac:SellersItemIdentification><cac:ClassifiedTaxCategory><cbc:ID>${category}</cbc:ID>${category === 'O' ? '' : `<cbc:Percent>${formatAmountForXML(item.taxRate)}</cbc:Percent>`}${exemption ? `<cbc:TaxExemptionReason>${escapeXML(exemption)}</cbc:TaxExemptionReason>` : ''}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="${currency}">${money(line.unitPrice)}</cbc:PriceAmount><cbc:BaseQuantity unitCode="C62">1.00</cbc:BaseQuantity></cac:Price></cac:${documentTag}Line>`;
  }).join('')}
</ubl:${documentTag}>`;

  assertEInvoiceXML(xmlContent, 'XRechnung');
  return Promise.resolve(new Blob([xmlContent], { type: 'application/xml' }));
}
