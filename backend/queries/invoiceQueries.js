import { query } from '../database.js';

function mapInvoice(row) {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    documentType: row.document_type || 'invoice',
    origin: row.origin || 'solooffice',
    hasOriginalDocument: row.has_original_document === true,
    canReplaceOriginal: row.can_replace_original === true,
    documentSnapshot: row.document_snapshot || undefined,
    referenceInvoiceId: row.reference_invoice_id,
    referenceInvoiceNumber: row.reference_invoice_number,
    sourceQuoteId: row.source_quote_id,
    sourceQuoteNumber: row.source_quote_number,
    creditNoteReason: row.credit_note_reason,
    recurringInvoiceId: row.recurring_invoice_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    serviceDate: row.service_date || null,
    vatTreatment: row.vat_treatment || null,
    numberSeriesId: row.number_series_id || null,
    prepaidOn: row.prepaid_on || null,
    agreedTotal: row.agreed_total == null ? null : parseFloat(row.agreed_total),
    items: row.items || [],
    attachments: row.attachments || [],
    sourceJobs: row.source_jobs || [],
    subtotal: parseFloat(row.subtotal),
    taxAmount: parseFloat(row.tax_amount),
    total: parseFloat(row.total),
    paidAmount: parseFloat(row.paid_amount || 0),
    outstandingAmount: parseFloat(row.outstanding_amount ?? row.total),
    paymentReceivedAt: row.payment_received_at || null,
    status: row.status,
    notes: row.notes,
    globalDiscountType: row.global_discount_type,
    globalDiscountValue: row.global_discount_value !== null ? parseFloat(row.global_discount_value) : null,
    globalDiscountAmount: row.global_discount_amount !== null ? parseFloat(row.global_discount_amount) : null,
    createdAt: row.created_at,
  };
}

const itemSelect = `
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id', ii.id, 'description', ii.description, 'quantity', ii.quantity,
    'unitPrice', ii.unit_price, 'taxRate', ii.tax_rate, 'total', ii.total,
    'order', ii.item_order, 'discountType', ii.discount_type,
    'discountValue', ii.discount_value, 'discountAmount', ii.discount_amount
  ) ORDER BY ii.item_order) FROM invoice_items ii WHERE ii.invoice_id = i.id), '[]'::jsonb) AS items,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id', ia.id, 'name', ia.name, 'content', ia.content, 'contentType', ia.content_type,
    'size', ia.size, 'uploadedAt', ia.uploaded_at
  ) ORDER BY ia.uploaded_at) FROM invoice_attachments ia WHERE ia.invoice_id = i.id), '[]'::jsonb) AS attachments
  , COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id', ijs.id, 'jobId', ijs.job_id, 'jobNumber', ijs.job_number,
    'externalJobNumber', ijs.external_job_number, 'title', ijs.title,
    'jobDate', ijs.job_date, 'recurrenceIndex', ijs.recurrence_index
  ) ORDER BY ijs.job_date, ijs.job_number) FROM invoice_job_sources ijs WHERE ijs.invoice_id = i.id), '[]'::jsonb) AS source_jobs
  , LEAST(
      i.total,
      GREATEST(
        COALESCE((SELECT SUM(ee.amount) FROM euer_entries ee
          WHERE ee.source_type = 'invoice_payment' AND ee.source_id = i.id AND ee.status = 'active'), 0),
        CASE WHEN i.status = 'paid' THEN i.total ELSE 0 END
      )
    ) AS paid_amount
  , CASE WHEN i.status = 'paid' THEN 0 ELSE GREATEST(
      i.total - COALESCE((SELECT SUM(ee.amount) FROM euer_entries ee
        WHERE ee.source_type = 'invoice_payment' AND ee.source_id = i.id AND ee.status = 'active'), 0),
      0
    ) END AS outstanding_amount
  , (SELECT MAX(ee.entry_date) FROM euer_entries ee
      WHERE ee.source_type = 'invoice_payment' AND ee.source_id = i.id AND ee.status = 'active'
    ) AS payment_received_at
  , EXISTS (SELECT 1 FROM invoice_original_documents od WHERE od.invoice_id = i.id) AS has_original_document
  , (i.origin = 'imported' AND (
      EXISTS (SELECT 1 FROM import_run_items item JOIN import_runs run ON run.id = item.run_id
        WHERE item.table_name = 'invoices' AND item.record_id = i.id::text AND run.status = 'pending')
      OR EXISTS (SELECT 1 FROM migration_sessions session WHERE session.workspace_id = i.workspace_id AND session.status = 'open')
    )) AS can_replace_original
`;

export async function findAllInvoices() {
  const result = await query(`SELECT i.*, referenced.invoice_number AS reference_invoice_number, source_quote.quote_number AS source_quote_number, ${itemSelect} FROM invoices i LEFT JOIN invoices referenced ON referenced.id = i.reference_invoice_id LEFT JOIN quotes source_quote ON source_quote.id = i.source_quote_id WHERE COALESCE(i.document_type, 'invoice') = 'invoice' ORDER BY i.issue_date DESC, i.invoice_number DESC, i.created_at DESC`);
  return result.rows.map(mapInvoice);
}

export async function findAllCreditNotes() {
  const result = await query(`SELECT i.*, referenced.invoice_number AS reference_invoice_number, source_quote.quote_number AS source_quote_number, ${itemSelect} FROM invoices i LEFT JOIN invoices referenced ON referenced.id = i.reference_invoice_id LEFT JOIN quotes source_quote ON source_quote.id = i.source_quote_id WHERE i.document_type = 'credit_note' ORDER BY i.issue_date DESC, i.invoice_number DESC, i.created_at DESC`);
  return result.rows.map(mapInvoice);
}

export async function findInvoiceById(id) {
  const result = await query(`SELECT i.*, referenced.invoice_number AS reference_invoice_number, source_quote.quote_number AS source_quote_number, ${itemSelect} FROM invoices i LEFT JOIN invoices referenced ON referenced.id = i.reference_invoice_id LEFT JOIN quotes source_quote ON source_quote.id = i.source_quote_id WHERE i.id = $1`, [id]);
  return result.rows.length ? mapInvoice(result.rows[0]) : null;
}
