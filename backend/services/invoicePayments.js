import { invoiceError } from '../utils/invoicePolicy.js';

export async function syncInvoicePaymentStatus(client, invoiceId) {
  if (!invoiceId) return;
  await client.query(`
    UPDATE invoices i
    SET status = CASE
      WHEN COALESCE((SELECT SUM(ee.amount) FROM euer_entries ee
        WHERE ee.source_type = 'invoice_payment' AND ee.source_id = i.id AND ee.status = 'active'), 0) >= i.total - 0.005
        THEN 'paid'
      WHEN i.status = 'paid' AND i.due_date < CURRENT_DATE THEN 'overdue'
      WHEN i.status = 'paid' THEN 'sent'
      ELSE i.status
    END
    WHERE i.id = $1 AND COALESCE(i.document_type, 'invoice') = 'invoice'
  `, [invoiceId]);
}

/** Offener Betrag in Cent. Die Rechnung muss in derselben Transaktion gesperrt sein. */
export async function openInvoiceCents(client, invoice) {
  if (invoice.status === 'paid') return 0;
  const paid = await client.query(`SELECT COALESCE(SUM(amount), 0) AS amount FROM euer_entries
    WHERE source_type = 'invoice_payment' AND source_id = $1 AND status = 'active'`, [invoice.id]);
  return Math.max(0, Math.round(Number(invoice.total) * 100) - Math.round(Number(paid.rows[0].amount) * 100));
}

/** Bucht einen Zahlungseingang zu einer bereits gesperrten Rechnung und liefert die ID der EÜR-Buchung. */
export async function insertInvoicePayment(client, invoice, { amountCents, entryDate, notes = null }) {
  if (invoice.status === 'draft') throw invoiceError('Für einen Entwurf kann noch kein Zahlungseingang erfasst werden.', 409);
  const net = Number(invoice.total) - Number(invoice.tax_amount || 0);
  const result = await client.query(`INSERT INTO euer_entries
      (entry_type, entry_date, description, category, amount, tax_rate, notes, source_type, source_id)
    VALUES ('income', $1, $2, 'operating_income', $3, $4, $5, 'invoice_payment', $6) RETURNING id`,
  [entryDate, `Zahlung Rechnung ${invoice.invoice_number}`, amountCents / 100, net > 0 ? Number(invoice.tax_amount || 0) / net * 100 : 0, notes, invoice.id]);
  await syncInvoicePaymentStatus(client, invoice.id);
  return result.rows[0].id;
}
