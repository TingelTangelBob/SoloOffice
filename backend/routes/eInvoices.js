import express from 'express';
import { createHash } from 'node:crypto';
import { query } from '../database.js';
import { prepareIncomingInvoice } from '../services/incomingInvoice.js';

const router = express.Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const invoiceFields = `
  id, filename, content_type, size, sha256, format, validation_status,
  validation_error, invoice_number, issue_date, currency, supplier_name,
  supplier_tax_id, buyer_reference, gross_amount, extracted_data,
  linked_customer_id, received_at, updated_at
`;

function toIncomingInvoice(row, includeContent = false) {
  return {
    id: row.id,
    filename: row.filename,
    ...(includeContent ? { content: row.content } : {}),
    contentType: row.content_type,
    size: Number(row.size),
    sha256: row.sha256,
    format: row.format,
    validationStatus: row.validation_status,
    validationError: row.validation_error || undefined,
    invoiceNumber: row.invoice_number || undefined,
    issueDate: row.issue_date || undefined,
    currency: row.currency || undefined,
    supplierName: row.supplier_name || undefined,
    supplierTaxId: row.supplier_tax_id || undefined,
    buyerReference: row.buyer_reference || undefined,
    grossAmount: row.gross_amount === null || row.gross_amount === undefined ? undefined : Number(row.gross_amount),
    extractedData: row.extracted_data || {},
    linkedCustomerId: row.linked_customer_id || undefined,
    receivedAt: row.received_at,
    updatedAt: row.updated_at,
  };
}

router.get('/', async (req, res, next) => {
  try {
    const result = await query(`SELECT ${invoiceFields} FROM incoming_e_invoices ORDER BY received_at DESC`);
    res.json(result.rows.map(row => toIncomingInvoice(row)));
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { error, filename, storedContentType, buffer, parsed } = await prepareIncomingInvoice(req.body);
    if (error) return res.status(400).json({ error });
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const result = await query(`
      INSERT INTO incoming_e_invoices (
        workspace_id, filename, content, content_type, size, sha256, format,
        validation_status, validation_error, invoice_number, issue_date, currency,
        supplier_name, supplier_tax_id, buyer_reference, gross_amount, extracted_data
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING ${invoiceFields}
    `, [
      req.auth.workspaceId,
      filename,
      buffer.toString('base64'),
      storedContentType,
      buffer.length,
      sha256,
      parsed.format,
      parsed.validationError ? 'rejected' : 'validated',
      parsed.validationError,
      parsed.invoiceNumber,
      parsed.issueDate,
      parsed.currency,
      parsed.supplierName,
      parsed.supplierTaxId,
      parsed.buyerReference,
      parsed.grossAmount,
      JSON.stringify(parsed.extractedData),
    ]);
    res.status(201).json(toIncomingInvoice(result.rows[0]));
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const result = await query(`SELECT content, ${invoiceFields} FROM incoming_e_invoices WHERE id = $1`, [req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'E-Rechnung nicht gefunden.' });
    res.json(toIncomingInvoice(result.rows[0], true));
  } catch (error) {
    next(error);
  }
});

router.post('/:id/link-customer', async (req, res, next) => {
  try {
    const customerId = String(req.body?.customerId || '');
    if (!UUID_PATTERN.test(customerId)) return res.status(400).json({ error: 'Bitte einen gültigen Kunden auswählen.' });
    const customer = await query('SELECT id FROM customers WHERE id = $1', [customerId]);
    if (!customer.rows.length) return res.status(404).json({ error: 'Kunde nicht gefunden.' });
    const result = await query(`
      UPDATE incoming_e_invoices
      SET linked_customer_id = $1, updated_at = NOW()
      WHERE id = $2
      RETURNING ${invoiceFields}
    `, [customerId, req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'E-Rechnung nicht gefunden.' });
    res.json(toIncomingInvoice(result.rows[0]));
  } catch (error) {
    next(error);
  }
});

export default router;
