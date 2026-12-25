/** ZUGFeRD 2 / Factur-X (Profil EN 16931): XML-Erzeugung und PDF/A-3 mit eingebettetem XML. */

import { PDFDocument, PDFHexString, PDFName, PDFString, AFRelationship } from 'pdf-lib';
import { Invoice } from '../../types';
import { PDFOptions } from '../pdfGenerator';
import logger from '../logger';
import { escapeXML, formatAmountForXML, countryCode, taxCategoryCode, taxExemptionReason, invoiceTaxContext, sellerTaxIds } from './xmlUtils';
import { calculateEInvoiceAmounts, calculateTaxBreakdown } from './taxCalculations';
import { getEffectivePaymentInformation } from '../paymentInformation';
import { assertEInvoiceXML } from './eInvoiceValidation';
import { resolveServiceDate } from '../serviceDate';
import { SRGB_ICC_PROFILE_BASE64 } from './srgbProfile';

function dateValue(value: string | Date) {
  return resolveServiceDate({ issueDate: value, serviceDate: null }).replace(/-/g, '');
}

export function generateZUGFeRDXML(invoice: Invoice, options: PDFOptions): string {
  if (invoice.documentSnapshot?.version === 1) {
    options = { ...options, company: invoice.documentSnapshot.company, customer: invoice.documentSnapshot.customer };
  }
  const paymentInfo = getEffectivePaymentInformation(options.company);
  const currency = escapeXML(options.company.currency || 'EUR');
  const isCreditNote = invoice.documentType === 'credit_note';
  // Wie in der XRechnung: Typ 381 kennzeichnet die Gutschrift, die Beträge selbst sind positiv.
  const money = (value: number) => formatAmountForXML(isCreditNote ? -value : value);
  const isSmallBusiness = options.company.isSmallBusiness === true;
  const prepaid = Boolean(invoice.prepaidOn) && !isCreditNote;
  const bankAccount = prepaid ? '' : paymentInfo?.bankAccount || options.company.bankAccount || '';
  const accountHolder = paymentInfo?.accountHolder || options.company.name || '';
  const bic = paymentInfo?.bic || options.company.bic || '';
  const paymentTerms = prepaid ? 'Der Betrag ist bereits bezahlt.' : paymentInfo?.paymentTerms
    || (options.company.defaultPaymentDays !== undefined ? `Zahlbar innerhalb von ${options.company.defaultPaymentDays} Tagen.` : '');
  const buyerReference = options.customer.leitwegId || options.customer.customerNumber || 'KUNDE';
  const taxContext = invoiceTaxContext(invoice, options.customer, isSmallBusiness);
  const treatment = taxContext.treatment;
  const reverseChargeNote = taxContext.clause;
  // Wie in der XRechnung: Verkäuferkennung ohne USt-IdNr. (BR-CO-26) und Lieferort bei innergemeinschaftlicher Lieferung (BR-IC-12).
  const seller = sellerTaxIds(options.company, taxContext.showSellerVatId);
  const sellerId = seller.taxNumber ? `<ram:ID>${escapeXML(seller.taxNumber)}</ram:ID>` : '';
  // Leere Elemente sind im CII-Schema unzulässig; fehlende Angaben entfallen ganz.
  const emailAddress = (email?: string) => email
    ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${escapeXML(email)}</ram:URIID></ram:URIUniversalCommunication>` : '';
  const shipTo = taxContext.category === 'K'
    ? `<ram:ShipToTradeParty><ram:Name>${escapeXML(options.customer.name)}</ram:Name><ram:PostalTradeAddress><ram:PostcodeCode>${escapeXML(options.customer.postalCode)}</ram:PostcodeCode><ram:LineOne>${escapeXML(options.customer.address)}</ram:LineOne><ram:CityName>${escapeXML(options.customer.city)}</ram:CityName><ram:CountryID>${countryCode(options.customer.country)}</ram:CountryID></ram:PostalTradeAddress></ram:ShipToTradeParty>` : '';
  const noteContent = [
    invoice.referenceInvoiceNumber ? `Bezug zur Rechnung: ${invoice.referenceInvoiceNumber}` : '',
    invoice.creditNoteReason ? `Grund: ${invoice.creditNoteReason}` : '',
    invoice.notes || '',
    reverseChargeNote,
  ].filter(Boolean).join('\n');
  const taxBreakdown = calculateTaxBreakdown(invoice.items, invoice);
  const amounts = calculateEInvoiceAmounts(invoice);
  const paymentMeans = bankAccount && !isCreditNote ? `
      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:TypeCode>58</ram:TypeCode>
        <ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${escapeXML(bankAccount.replace(/\s/g, ''))}</ram:IBANID><ram:AccountName>${escapeXML(accountHolder)}</ram:AccountName></ram:PayeePartyCreditorFinancialAccount>
        ${bic ? `<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${escapeXML(bic)}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : ''}
      </ram:SpecifiedTradeSettlementPaymentMeans>` : '';
  const paymentTermsXml = paymentTerms || isCreditNote ? `<ram:SpecifiedTradePaymentTerms>${isCreditNote ? '' : `<ram:Description>${escapeXML(paymentTerms)}</ram:Description>`}<ram:DueDateDateTime><udt:DateTimeString format="102">${dateValue(invoice.dueDate || invoice.issueDate)}</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>` : '';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>
    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${escapeXML(invoice.invoiceNumber)}</ram:ID><ram:TypeCode>${isCreditNote ? '381' : '380'}</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${dateValue(invoice.issueDate)}</udt:DateTimeString></ram:IssueDateTime>
    ${noteContent ? `<ram:IncludedNote><ram:Content>${escapeXML(noteContent)}</ram:Content></ram:IncludedNote>` : ''}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    ${invoice.items.map((item, index) => {
      const category = taxCategoryCode(item.taxRate, isSmallBusiness, treatment);
      const line = amounts.lines[index];
      return `<ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>${index + 1}</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:SellerAssignedID>ITEM-${index + 1}</ram:SellerAssignedID><ram:Name>${escapeXML(item.description)}</ram:Name><ram:Description>${escapeXML(item.description)}</ram:Description></ram:SpecifiedTradeProduct><ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${money(line.unitPrice)}</ram:ChargeAmount><ram:BasisQuantity unitCode="C62">1</ram:BasisQuantity></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">${formatAmountForXML(item.quantity)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery><ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${category}</ram:CategoryCode>${category === 'O' ? '' : `<ram:RateApplicablePercent>${formatAmountForXML(item.taxRate)}</ram:RateApplicablePercent>`}</ram:ApplicableTradeTax>${line.discount ? `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${money(line.discount)}</ram:ActualAmount><ram:Reason>Rabatt</ram:Reason></ram:SpecifiedTradeAllowanceCharge>` : ''}<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${money(line.net)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>`;
    }).join('')}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:BuyerReference>${escapeXML(buyerReference)}</ram:BuyerReference>
      <ram:SellerTradeParty>${sellerId}<ram:Name>${escapeXML(options.company.name)}</ram:Name><ram:SpecifiedLegalOrganization><ram:TradingBusinessName>${escapeXML(options.company.name)}</ram:TradingBusinessName></ram:SpecifiedLegalOrganization><ram:DefinedTradeContact><ram:PersonName>${escapeXML(options.company.name)}</ram:PersonName>${options.company.phone ? `<ram:TelephoneUniversalCommunication><ram:CompleteNumber>${escapeXML(options.company.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>` : ''}${options.company.email ? `<ram:EmailURIUniversalCommunication><ram:URIID>${escapeXML(options.company.email)}</ram:URIID></ram:EmailURIUniversalCommunication>` : ''}</ram:DefinedTradeContact><ram:PostalTradeAddress><ram:PostcodeCode>${escapeXML(options.company.postalCode)}</ram:PostcodeCode><ram:LineOne>${escapeXML(options.company.address)}</ram:LineOne><ram:CityName>${escapeXML(options.company.city)}</ram:CityName><ram:CountryID>${countryCode(options.company.country)}</ram:CountryID></ram:PostalTradeAddress>${emailAddress(options.company.email)}${seller.vatId ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXML(seller.vatId)}</ram:ID></ram:SpecifiedTaxRegistration>` : ''}${seller.taxNumber ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${escapeXML(seller.taxNumber)}</ram:ID></ram:SpecifiedTaxRegistration>` : ''}</ram:SellerTradeParty>
      <ram:BuyerTradeParty><ram:Name>${escapeXML(options.customer.name)}</ram:Name><ram:PostalTradeAddress><ram:PostcodeCode>${escapeXML(options.customer.postalCode)}</ram:PostcodeCode><ram:LineOne>${escapeXML(options.customer.address)}${options.customer.addressSupplement ? `, ${escapeXML(options.customer.addressSupplement)}` : ''}</ram:LineOne><ram:CityName>${escapeXML(options.customer.city)}</ram:CityName><ram:CountryID>${countryCode(options.customer.country)}</ram:CountryID></ram:PostalTradeAddress>${emailAddress(options.customer.email)}${taxContext.showBuyerVatId && options.customer.taxId ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXML(options.customer.taxId.replace(/[^A-Za-z0-9]/g, '').toUpperCase())}</ram:ID></ram:SpecifiedTaxRegistration>` : ''}</ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery>${shipTo}<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime><udt:DateTimeString format="102">${dateValue(resolveServiceDate(invoice))}</udt:DateTimeString></ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>${currency}</ram:InvoiceCurrencyCode>${paymentMeans}
      ${Object.entries(taxBreakdown).sort(([a], [b]) => Number(a) - Number(b)).map(([rate, breakdown]) => { const category = taxCategoryCode(Number(rate), isSmallBusiness, treatment); const exemption = taxExemptionReason(category, treatment); return `<ram:ApplicableTradeTax><ram:CalculatedAmount>${money(breakdown.taxAmount)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>${exemption ? `<ram:ExemptionReason>${escapeXML(exemption)}</ram:ExemptionReason>` : ''}<ram:BasisAmount>${money(breakdown.taxableAmount)}</ram:BasisAmount><ram:CategoryCode>${category}</ram:CategoryCode>${category === 'O' ? '' : `<ram:RateApplicablePercent>${formatAmountForXML(Number(rate))}</ram:RateApplicablePercent>`}</ram:ApplicableTradeTax>`; }).join('')}
      ${amounts.allowances.map(({ rate, amount }) => `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${money(amount)}</ram:ActualAmount><ram:Reason>Rabatt</ram:Reason><ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${taxCategoryCode(rate, isSmallBusiness, treatment)}</ram:CategoryCode>${taxCategoryCode(rate, isSmallBusiness, treatment) === 'O' ? '' : `<ram:RateApplicablePercent>${formatAmountForXML(rate)}</ram:RateApplicablePercent>`}</ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>`).join('')}
      ${paymentTermsXml}<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>${money(amounts.lineTotal)}</ram:LineTotalAmount>${amounts.allowanceTotal ? `<ram:AllowanceTotalAmount>${money(amounts.allowanceTotal)}</ram:AllowanceTotalAmount>` : ''}<ram:TaxBasisTotalAmount>${money(amounts.taxableTotal)}</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="${currency}">${money(invoice.taxAmount)}</ram:TaxTotalAmount><ram:GrandTotalAmount>${money(invoice.total)}</ram:GrandTotalAmount>${prepaid ? `<ram:TotalPrepaidAmount>${money(invoice.total)}</ram:TotalPrepaidAmount>` : ''}<ram:DuePayableAmount>${money(prepaid ? 0 : invoice.total)}</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>${isCreditNote && invoice.referenceInvoiceNumber ? `<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${escapeXML(invoice.referenceInvoiceNumber)}</ram:IssuerAssignedID></ram:InvoiceReferencedDocument>` : ''}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
  assertEInvoiceXML(xml, 'ZUGFeRD');
  return xml;
}

const PDF_SUBJECT = 'E-Rechnung ZUGFeRD / Factur-X';
const PDF_KEYWORDS = 'ZUGFeRD, Factur-X, E-Rechnung, EN 16931';

/** XMP-Metadaten nach Factur-X 1.0 samt PDF/A-Erweiterungsschema für die fx-Felder. */
function facturXMetadata(title: string, date: Date): string {
  const timestamp = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const property = (name: string, description: string) => `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${description}</pdfaProperty:description></rdf:li>`;
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXML(title)}</rdf:li></rdf:Alt></dc:title><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${PDF_SUBJECT}</rdf:li></rdf:Alt></dc:description></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>SoloOffice</pdf:Producer><pdf:Keywords>${PDF_KEYWORDS}</pdf:Keywords></rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>SoloOffice</xmp:CreatorTool><xmp:CreateDate>${timestamp}</xmp:CreateDate><xmp:ModifyDate>${timestamp}</xmp:ModifyDate></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>${property('DocumentFileName', 'The name of the embedded XML document')}${property('DocumentType', 'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER')}${property('Version', 'The actual version of the standard applying to the embedded XML document')}${property('ConformanceLevel', 'The conformance level of the embedded XML document')}</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>
<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Farbraum (OutputIntent) und Dokumentkennung, die PDF/A-3 zusätzlich zu eingebetteten Schriften verlangt. */
function addPdfAEnvelope(pdfDoc: PDFDocument, seed: string): void {
  const { context } = pdfDoc;
  const profile = Uint8Array.from(atob(SRGB_ICC_PROFILE_BASE64), character => character.charCodeAt(0));
  const profileRef = context.register(context.flateStream(profile, { N: 3, Alternate: 'DeviceRGB' }));
  pdfDoc.catalog.set(PDFName.of('OutputIntents'), context.obj([context.obj({
    Type: 'OutputIntent', S: 'GTS_PDFA1', DestOutputProfile: profileRef,
    OutputConditionIdentifier: PDFString.of('sRGB'), Info: PDFString.of('sRGB IEC61966-2.1'),
  })]));
  if (!context.trailerInfo.ID) {
    // Vier FNV-1a-Durchläufe genügen als Kennung; sie muss nur eindeutig, nicht geheim sein.
    const id = PDFHexString.of([0, 1, 2, 3].map(round => {
      let hash = 0x811c9dc5 ^ round;
      for (const character of `${round}${seed}`) hash = Math.imul(hash ^ (character.codePointAt(0) || 0), 0x01000193);
      return (hash >>> 0).toString(16).padStart(8, '0');
    }).join(''));
    context.trailerInfo.ID = context.obj([id, id]);
  }
}

export async function embedZUGFeRDXMLIntoPDF(pdfBuffer: ArrayBuffer, invoice: Invoice, options: PDFOptions): Promise<Blob> {
  try {
    const pdfDoc = await PDFDocument.load(pdfBuffer);
    const xmlData = generateZUGFeRDXML(invoice, options);
    const xmlBytes = new TextEncoder().encode(xmlData);
    const documentLabel = invoice.documentType === 'credit_note' ? 'Gutschrift' : 'Rechnung';
    pdfDoc.setTitle(`${documentLabel} ${invoice.invoiceNumber}`);
    pdfDoc.setSubject(PDF_SUBJECT);
    pdfDoc.setKeywords([PDF_KEYWORDS]);
    pdfDoc.setProducer('SoloOffice');
    pdfDoc.setCreator('SoloOffice');
    // Die Zeitangaben müssen in Dokumentinfo und XMP sekundengenau übereinstimmen.
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    pdfDoc.setCreationDate(now);
    pdfDoc.setModificationDate(now);
    const title = `${documentLabel} ${invoice.invoiceNumber}`;
    const xmp = facturXMetadata(title, now);
    const metadataStream = pdfDoc.context.stream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' });
    pdfDoc.catalog.set(PDFName.of('Metadata'), pdfDoc.context.register(metadataStream));
    addPdfAEnvelope(pdfDoc, `${title}|${now.toISOString()}`);
    await pdfDoc.attach(xmlBytes, 'factur-x.xml', {
      mimeType: 'application/xml',
      description: 'ZUGFeRD factur-x.xml',
      creationDate: now,
      modificationDate: now,
      afRelationship: AFRelationship.Alternative,
    });
    const pdfBytes = await pdfDoc.save({ useObjectStreams: false, addDefaultPage: false, objectsPerTick: 50 });
    // BlobPart erwartet in aktuellen TypeScript-DOM-Typen ein ArrayBuffer,
    // während pdf-lib eine Uint8Array<ArrayBufferLike> liefert.
    const blobBuffer = pdfBytes.slice().buffer as ArrayBuffer;
    return new Blob([blobBuffer], { type: 'application/pdf' });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('ZUGFeRD-PDF konnte nicht erzeugt werden', { error: message });
    throw new Error(`ZUGFeRD-PDF konnte nicht erzeugt werden: ${message}`, { cause: error });
  }
}
