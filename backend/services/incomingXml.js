import { SaxesParser } from 'saxes';

const agreement = 'SupplyChainTradeTransaction/ApplicableHeaderTradeAgreement/';
const settlement = 'SupplyChainTradeTransaction/ApplicableHeaderTradeSettlement/';
const supplier = 'AccountingSupplierParty/Party/';
const fields = {
  CrossIndustryInvoice: new Map([
    ['ExchangedDocument/ID', 'invoiceNumber'],
    ['ExchangedDocument/IssueDateTime/DateTimeString', 'issueDate'],
    [agreement + 'SellerTradeParty/Name', 'supplierName'],
    [agreement + 'SellerTradeParty/SpecifiedTaxRegistration/ID', 'supplierTaxId'],
    [agreement + 'BuyerReference', 'buyerReference'],
    [settlement + 'InvoiceCurrencyCode', 'currency'],
    [settlement + 'SpecifiedTradeSettlementHeaderMonetarySummation/GrandTotalAmount', 'grossAmount'],
  ]),
  Invoice: new Map([
    ['ID', 'invoiceNumber'],
    ['IssueDate', 'issueDate'],
    ['DocumentCurrencyCode', 'currency'],
    ['BuyerReference', 'buyerReference'],
    [supplier + 'PartyLegalEntity/RegistrationName', 'supplierName'],
    [supplier + 'PartyName/Name', 'tradingName'],
    [supplier + 'PartyTaxScheme/CompanyID', 'supplierTaxId'],
    ['LegalMonetaryTotal/TaxInclusiveAmount', 'grossAmount'],
    ['LegalMonetaryTotal/PayableAmount', 'payableAmount'],
  ]),
};

// Only collect header fields. IDs in profile descriptions, line items and
// references must never become the invoice number.
export function readInvoiceFields(buffer) {
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  const values = {};
  let field;
  let content = '';
  let root;
  const reject = () => { throw new Error('Ungültige Rechnungs-XML'); };
  parser.on('doctype', reject);
  parser.on('processinginstruction', reject);
  parser.on('opentag', ({ local, uri }) => {
    if (stack.length >= 64 || local.length > 128 || field || /^(script|svg|html|iframe|foreignobject|embed|object)$/i.test(local) || /\/1999\/(xhtml|svg)$/.test(uri)) reject();
    if (!stack.length) {
      if (!Object.hasOwn(fields, local)) reject();
      root = local;
    }
    stack.push(local);
    field = fields[root].get(stack.slice(1).join('/'));
    content = '';
  });
  const collect = text => {
    if (!field) return;
    content += text;
    if (content.length > 4096) reject();
  };
  parser.on('text', collect);
  parser.on('cdata', collect);
  parser.on('closetag', () => {
    if (field && content.trim()) {
      if (values[field] && !['supplierTaxId', 'tradingName'].includes(field)) reject();
      values[field] ??= content.trim();
    }
    field = undefined;
    stack.pop();
  });
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(buffer)).close();
  return { ...values, format: root === 'Invoice' ? 'XRechnung' : 'ZUGFeRD' };
}
