import express from 'express';
import { pool, query } from '../database.js';
import { normalizeEuerVatFields } from '../utils/euerVatValidation.js';
import { assertDateOnly } from '../shared/recurrence.js';
import { EUER_ALLOWANCE_KINDS, getAllowanceDefinition } from '../shared/allowances.js';

// pg liefert DATE als lokale Mitternacht; String(Date) ergäbe kein ISO-Datum.
const storedDateKey = value => assertDateOnly(value);

const router = express.Router();

const entryTypes = new Set(['income', 'expense']);
const sourceTypes = new Set(['manual', 'invoice_payment', 'receipt', 'correction']);
const categories = new Set([
  'operating_income', 'other_income', 'materials', 'office', 'software', 'telecommunications',
  'travel', 'vehicle', 'marketing', 'professional_services', 'insurance',
  'bank_fees', 'rent', 'memberships', 'allowance', 'other_expense',
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Zahlungen auf eigene Rechnungen sind „Betriebseinnahmen (Rechnungen)“, alle
 * anderen Einnahmen „Sonstige Einnahmen“. Die Zuordnung folgt der Buchungsart,
 * damit auch ältere Clients konsistente Daten erzeugen.
 */
export function normaliseIncomeCategory(data) {
  if (!data || data.entryType !== 'income') return data;
  const sourceType = data.sourceType || 'manual';
  if (sourceType === 'invoice_payment') return { ...data, category: 'operating_income' };
  if (data.category === 'operating_income') return { ...data, category: 'other_income' };
  return data;
}

function toEntry(row) {
  return {
    id: row.id,
    entryType: row.entry_type,
    entryDate: storedDateKey(row.entry_date),
    documentDate: row.document_date == null ? null : storedDateKey(row.document_date),
    description: row.description,
    category: row.category,
    amount: Number(row.amount),
    taxRate: Number(row.tax_rate),
    vatTreatment: row.vat_treatment || null,
    netAmount: row.net_amount == null ? null : Number(row.net_amount),
    vatAmount: row.vat_amount == null ? null : Number(row.vat_amount),
    inputTaxDeductible: row.input_tax_deductible ?? null,
    euerYear: row.euer_year == null ? null : Number(row.euer_year),
    notes: row.notes || undefined,
    sourceType: row.source_type || 'manual',
    sourceId: row.source_id || undefined,
    externalReference: row.external_reference || undefined,
    customerId: row.customer_id || undefined,
    status: row.status || 'active',
    correctionReason: row.correction_reason || undefined,
    allowanceKind: row.allowance_kind || null,
    allowanceMethod: row.allowance_method || null,
    allowanceSeriesId: row.allowance_series_id || null,
    allowanceDetails: row.allowance_details || null,
    incomeSourceId: row.income_source_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toHistory(row) {
  return {
    id: row.id,
    euerEntryId: row.euer_entry_id || undefined,
    action: row.action,
    reason: row.reason || undefined,
    oldData: row.old_data || undefined,
    newData: row.new_data || undefined,
    changedAt: row.changed_at,
  };
}

async function syncInvoicePaymentStatus(client, invoiceId) {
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

const ALLOWANCE_DETAILS_MAX_LENGTH = 8000;

/**
 * Optionaler Rechenweg eines Pauschalpostens. Zeitanteilige Monatsanteile
 * entstehen ausschließlich über /api/euer-allowances; hier sind nur Pro-Einheit-
 * und Einmalposten zulässig. Gibt `null` (keine Angaben), ein Objekt oder einen
 * Fehlertext zurück.
 */
export function normalizeAllowanceFields(data, { seriesAllowed = false } = {}) {
  const kind = data.allowanceKind ?? null;
  const method = data.allowanceMethod ?? null;
  const details = data.allowanceDetails ?? null;
  const seriesId = data.allowanceSeriesId ?? null;
  if (kind === null && method === null && details === null && seriesId === null) return null;
  if (data.category !== 'allowance' || data.entryType !== 'expense') return 'Rechenweg-Angaben sind nur bei Pauschalen als Ausgabe möglich.';
  if (!EUER_ALLOWANCE_KINDS.includes(kind)) return 'Ungültige Art der Pauschale.';
  const definition = getAllowanceDefinition(kind);
  if (!definition.methods.includes(method)) return 'Der Rechenweg passt nicht zur Art der Pauschale.';
  if (seriesId !== null && (!seriesAllowed || !uuidPattern.test(String(seriesId)))) return 'Monatsanteile zeitanteiliger Pauschalen werden über die Pauschale selbst verwaltet.';
  if (method === 'time_proportional' && seriesId === null) return 'Zeitanteilige Pauschalen werden über „Pauschale erfassen“ angelegt.';
  if (details !== null && (typeof details !== 'object' || Array.isArray(details))) return 'Ungültige Berechnungsgrundlage.';
  if (details !== null && JSON.stringify(details).length > ALLOWANCE_DETAILS_MAX_LENGTH) return 'Die Berechnungsgrundlage ist zu umfangreich.';
  return { kind, method, details, seriesId };
}

function validateEntry(data, allowRecurringSource = false) {
  const entryType = String(data.entryType || '');
  const entryDate = String(data.entryDate || '');
  const description = String(data.description || '').trim();
  const category = String(data.category || '');
  const sourceType = String(data.sourceType || 'manual');
  const sourceId = data.sourceId ? String(data.sourceId) : '';
  const externalReference = data.externalReference ? String(data.externalReference).trim() : '';
  const amount = Number(data.amount);
  const taxRate = data.taxRate === undefined || data.taxRate === null || data.taxRate === '' ? 0 : Number(data.taxRate);

  if (!entryTypes.has(entryType)) return 'Ungültiger Buchungstyp.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate) || Number.isNaN(Date.parse(`${entryDate}T00:00:00Z`))) return 'Ungültiges Datum.';
  if (!description || description.length > 255) return 'Eine Beschreibung ist erforderlich und darf höchstens 255 Zeichen enthalten.';
  if (['vat_payment', 'vat_refund'].includes(category) || sourceType === 'vat_payment') return 'Umsatzsteuer-Zahlungen werden über Umsatzsteuer-Zahlungen bearbeitet.';
  if (!categories.has(category)) return 'Ungültige Kategorie.';
  if (!Number.isFinite(amount) || amount < 0) return 'Der Betrag muss eine positive Zahl sein.';
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) return 'Der MwSt.-Satz muss zwischen 0 und 100 liegen.';
  if (!sourceTypes.has(sourceType) && !(allowRecurringSource === true && sourceType === 'recurring_expense')) return 'Ungültige Buchungsquelle.';
  if (sourceId && !uuidPattern.test(sourceId)) return 'Ungültige Quellenreferenz.';
  if (externalReference.length > 255) return 'Die externe Zahlungs-ID darf höchstens 255 Zeichen enthalten.';
  if (data.correctionReason && String(data.correctionReason).length > 500) return 'Der Korrekturgrund darf höchstens 500 Zeichen enthalten.';
  if (data.customerId && !uuidPattern.test(String(data.customerId))) return 'Ungültiger Kundenbezug.';
  const vat = normalizeEuerVatFields(data, entryType, amount, taxRate);
  if (vat.error) return vat.error;
  const allowance = normalizeAllowanceFields({ ...data, entryType, category }, { seriesAllowed: allowRecurringSource === 'series' });
  if (typeof allowance === 'string') return allowance;

  return null;
}

async function validateSource(data, currentId = null, executor = query) {
  const sourceType = String(data.sourceType || 'manual');
  const sourceId = data.sourceId ? String(data.sourceId) : '';
  const amount = Number(data.amount);

  if (sourceType === 'manual') return null;
  if (!sourceId || !uuidPattern.test(sourceId)) return 'Für diese Buchungsart ist eine gültige Quelle erforderlich.';

  if (sourceType === 'recurring_expense') {
    if (!currentId || data.entryType !== 'expense') return 'Fixkosten werden ausschließlich über ihre Fälligkeit als Ausgabe gebucht.';
    const result = await executor('SELECT snapshot, status, euer_entry_id FROM recurring_expense_runs WHERE id = $1 FOR UPDATE', [sourceId]);
    const run = result.rows[0];
    if (!run || run.snapshot?.scope !== 'business' || run.status !== 'confirmed' || run.euer_entry_id !== currentId) {
      return 'Die betriebliche Fixkostenquelle stimmt nicht mit dieser Buchung überein.';
    }
    return null;
  }

  if (sourceType === 'invoice_payment') {
    if (data.entryType !== 'income') return 'Zahlungen zu Rechnungen müssen als Einnahme erfasst werden.';
    if (amount <= 0) return 'Der Zahlungsbetrag muss größer als 0 € sein.';
    const invoiceResult = await executor(`
      SELECT total, document_type, status
      FROM invoices
      WHERE id = $1
      FOR UPDATE
    `, [sourceId]);
    const invoice = invoiceResult.rows[0];
    if (!invoice || (invoice.document_type && invoice.document_type !== 'invoice')) return 'Die zugeordnete Rechnung wurde nicht gefunden.';
    if (invoice.status === 'draft') return 'Für einen Rechnungsentwurf kann noch keine Zahlung erfasst werden.';

    const paymentResult = await executor(`
      SELECT COALESCE(SUM(amount), 0) AS amount
      FROM euer_entries
      WHERE source_type = 'invoice_payment'
        AND source_id = $1
        AND status = 'active'
        AND ($2::uuid IS NULL OR id <> $2::uuid)
    `, [sourceId, currentId]);
    const alreadyAllocated = Number(paymentResult.rows[0]?.amount || 0);
    const remaining = Math.max(0, Number(invoice.total || 0) - alreadyAllocated);
    if (amount > remaining + 0.01) return `Der Zahlungsbetrag überschreitet den offenen Rechnungsbetrag von ${remaining.toFixed(2)} €. `;
    return null;
  }

  if (sourceType === 'receipt') {
    const receiptResult = await executor('SELECT id, linked_euer_entry_id FROM receipts WHERE id = $1 FOR UPDATE', [sourceId]);
    if (!receiptResult.rows.length) return 'Der zugeordnete Beleg wurde nicht gefunden.';
    const linkedEntryId = receiptResult.rows[0].linked_euer_entry_id;
    if (linkedEntryId && linkedEntryId !== currentId) {
      const linkedEntryResult = await executor('SELECT status FROM euer_entries WHERE id = $1', [linkedEntryId]);
      if (linkedEntryResult.rows[0]?.status !== 'voided') return 'Der Beleg ist bereits mit einer anderen EÜR-Buchung verknüpft.';
    }
    const linkedResult = await executor(`
      SELECT id FROM euer_entries
      WHERE source_type = 'receipt' AND source_id = $1 AND status = 'active'
        AND ($2::uuid IS NULL OR id <> $2::uuid)
      LIMIT 1
    `, [sourceId, currentId]);
    if (linkedResult.rows.length) return 'Der Beleg ist bereits mit einer aktiven EÜR-Buchung verknüpft.';
    return null;
  }

  if (sourceType === 'correction') {
    const entryResult = await executor('SELECT id, status FROM euer_entries WHERE id = $1', [sourceId]);
    if (!entryResult.rows.length || entryResult.rows[0].status !== 'active' || sourceId === currentId) return 'Die zu korrigierende EÜR-Buchung wurde nicht gefunden.';
  }

  return null;
}

// Einnahmequelle (optional, nur für Einnahmen). Bei Ausgaben oder ohne Angabe entfällt sie.
// Eine unbekannte oder fremde Quelle wird abgelehnt; die Zugriffsprüfung übernimmt die Workspace-RLS.
async function resolveIncomeSource(data, executor) {
  if (data.entryType !== 'income' || !data.incomeSourceId) return { incomeSourceId: null };
  if (!/^[0-9a-f-]{36}$/i.test(String(data.incomeSourceId))) return { error: 'Die Einnahmequelle wurde nicht gefunden.' };
  const result = await executor('SELECT id FROM income_sources WHERE id = $1', [data.incomeSourceId]);
  if (!result.rows[0]) return { error: 'Die Einnahmequelle wurde nicht gefunden.' };
  return { incomeSourceId: result.rows[0].id };
}

const entryColumns = `id, entry_type, entry_date, document_date, description, category, amount, tax_rate,
  vat_treatment, net_amount, vat_amount, input_tax_deductible, euer_year, notes,
  source_type, source_id, external_reference, customer_id, status, correction_reason,
  allowance_kind, allowance_method, allowance_series_id, allowance_details, income_source_id, created_at, updated_at`;

// Ein Kundenbezug gilt nur für Einnahmen ohne Rechnung; Zahlungen zu
// Rechnungen erhalten den Kunden über die Rechnung.
async function resolveCustomerId(data, executor) {
  if (!data.customerId || data.entryType !== 'income' || data.sourceType === 'invoice_payment') return { customerId: null };
  const result = await executor('SELECT id FROM customers WHERE id = $1', [data.customerId]);
  if (!result.rows.length) return { error: 'Der zugeordnete Kunde wurde nicht gefunden.' };
  return { customerId: result.rows[0].id };
}

router.get('/', async (req, res, next) => {
  try {
    const year = req.query.year ? Number(req.query.year) : null;
    const sourceType = req.query.sourceType ? String(req.query.sourceType) : null;
    const params = [];
    const conditions = [req.query.includeVoided === 'true' ? "status IN ('active', 'voided')" : "status = 'active'"];
    if (year !== null) {
      if (!Number.isInteger(year) || year < 2000 || year > 2200) return res.status(400).json({ error: 'Ungültiges Jahr.' });
      params.push(year);
      conditions.push('COALESCE(euer_year, EXTRACT(YEAR FROM entry_date)::smallint) = $1');
    }
    if (sourceType) {
      if (!sourceTypes.has(sourceType)) return res.status(400).json({ error: 'Ungültige Buchungsquelle.' });
      params.push(sourceType);
      conditions.push(`source_type = $${params.length}`);
    }

    const result = await query(`
      SELECT ${entryColumns}
      FROM euer_entries
      WHERE ${conditions.join(' AND ')}
      ORDER BY entry_date DESC, created_at DESC
    `, params);
    res.json(result.rows.map(toEntry));
  } catch (error) {
    next(error);
  }
});

router.get('/:id/history', async (req, res, next) => {
  try {
    const entryResult = await query('SELECT id FROM euer_entries WHERE id = $1', [req.params.id]);
    if (entryResult.rows.length === 0) return res.status(404).json({ error: 'EÜR-Buchung nicht gefunden.' });
    const result = await query(`
      SELECT id, euer_entry_id, action, reason, old_data, new_data, changed_at
      FROM euer_entry_history
      WHERE euer_entry_id = $1
      ORDER BY changed_at DESC
    `, [req.params.id]);
    res.json(result.rows.map(toHistory));
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const result = await query(`SELECT ${entryColumns} FROM euer_entries WHERE id = $1`, [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'EÜR-Buchung nicht gefunden.' });
    res.json(toEntry(result.rows[0]));
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req, res, next) => {
  const client = await pool.connect();
  try {
    if (req.body && typeof req.body === 'object') req.body = normaliseIncomeCategory(req.body);
    const error = validateEntry(req.body);
    if (error) return res.status(400).json({ error });
    await client.query('BEGIN');
    const sourceError = await validateSource(req.body, null, client.query.bind(client));
    if (sourceError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: sourceError });
    }

    const {
      entryType, entryDate, description, category, amount, taxRate = 0, notes,
      sourceType = 'manual', sourceId, externalReference, correctionReason,
      documentDate = null, vatTreatment = null, netAmount = null, vatAmount = null, inputTaxDeductible = null,
    } = req.body;
    const allowance = normalizeAllowanceFields(req.body);
    const customer = await resolveCustomerId({ ...req.body, sourceType }, client.query.bind(client));
    if (customer.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: customer.error });
    }
    const incomeSource = await resolveIncomeSource(req.body, client.query.bind(client));
    if (incomeSource.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: incomeSource.error });
    }
    const result = await client.query(`
      INSERT INTO euer_entries
        (entry_type, entry_date, description, category, amount, tax_rate, notes, source_type, source_id, external_reference, correction_reason, customer_id,
         document_date, vat_treatment, net_amount, vat_amount, input_tax_deductible,
         allowance_kind, allowance_method, allowance_details, income_source_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
      RETURNING ${entryColumns}
    `, [
      entryType, entryDate, String(description).trim(), category, Number(amount), Number(taxRate),
      notes || null, sourceType, sourceId || null, externalReference || null, correctionReason || null, customer.customerId,
      documentDate || null, vatTreatment || null, netAmount ?? null, vatAmount ?? null, inputTaxDeductible ?? null,
      allowance?.kind ?? null, allowance?.method ?? null, allowance?.details == null ? null : JSON.stringify(allowance.details),
      incomeSource.incomeSourceId,
    ]);
    if (sourceType === 'receipt') {
      const receiptResult = await client.query(`
        UPDATE receipts
        SET linked_euer_entry_id = $1, updated_at = NOW()
        WHERE id = $2 AND (
          linked_euer_entry_id IS NULL
          OR linked_euer_entry_id = $1
          OR linked_euer_entry_id IN (SELECT id FROM euer_entries WHERE status = 'voided')
        )
      `, [result.rows[0].id, sourceId]);
      if (receiptResult.rowCount === 0) {
        const conflict = new Error('Der Beleg ist bereits mit einer anderen EÜR-Buchung verknüpft.');
        conflict.statusCode = 409;
        throw conflict;
      }
    }
    if (sourceType === 'invoice_payment') await syncInvoicePaymentStatus(client, sourceId);
    await client.query('COMMIT');
    res.status(201).json(toEntry(result.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
});

router.put('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query('SELECT * FROM euer_entries WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (currentResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'EÜR-Buchung nicht gefunden.' });
    }
    const currentRow = currentResult.rows[0];
    if (currentRow.source_type === 'vat_payment' || ['vat_payment', 'vat_refund'].includes(currentRow.category)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Bitte über Umsatzsteuer-Zahlungen bearbeiten.' });
    }
    if (currentRow.status === 'voided') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Eine stornierte Buchung kann nicht bearbeitet werden.' });
    }

    const current = toEntry(currentRow);
    const merged = normaliseIncomeCategory({
      ...current,
      ...req.body,
      entryDate: req.body.entryDate || storedDateKey(current.entryDate),
      sourceType: req.body.sourceType || current.sourceType || 'manual',
      sourceId: req.body.sourceId === '' ? undefined : (req.body.sourceId ?? current.sourceId),
    });
    if (String(currentRow.external_reference || '').startsWith('psp:v1:') && merged.externalReference !== currentRow.external_reference) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Der Herkunftsverweis einer Zahlungsdienstleister-Buchung bleibt erhalten.' });
    }
    // Ein Monatsanteil bleibt Teil seiner Reihe; die Reihe selbst ist nicht änderbar.
    merged.allowanceSeriesId = current.allowanceSeriesId;
    if (!current.allowanceSeriesId && (merged.category !== 'allowance' || merged.entryType !== 'expense')) {
      // Wird ein Pauschalposten umkategorisiert, entfällt sein Rechenweg.
      Object.assign(merged, { allowanceKind: null, allowanceMethod: null, allowanceDetails: null });
    }
    if (current.allowanceSeriesId && (merged.allowanceKind !== current.allowanceKind || merged.allowanceMethod !== current.allowanceMethod
      || merged.category !== 'allowance' || merged.entryType !== 'expense')) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Art und Rechenweg eines Monatsanteils bleiben erhalten.' });
    }
    const allowRecurringSource = current.sourceType === 'recurring_expense' && merged.sourceId === current.sourceId
      ? true : current.allowanceSeriesId ? 'series' : false;
    if (current.sourceType === 'recurring_expense' && merged.sourceType !== current.sourceType) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Der Quellenverweis einer Fixkostenbuchung bleibt erhalten.' });
    }
    const error = validateEntry(merged, allowRecurringSource);
    if (error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error });
    }
    const sourceError = await validateSource(merged, req.params.id, client.query.bind(client));
    if (sourceError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: sourceError });
    }

    const customer = await resolveCustomerId(merged, client.query.bind(client));
    if (customer.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: customer.error });
    }
    const incomeSource = await resolveIncomeSource(merged, client.query.bind(client));
    if (incomeSource.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: incomeSource.error });
    }

    const result = await client.query(`
      UPDATE euer_entries
      SET entry_type = $1, entry_date = $2, description = $3, category = $4, amount = $5,
          tax_rate = $6, notes = $7, source_type = $8, source_id = $9,
          external_reference = $10, correction_reason = $11, customer_id = $12,
          document_date = $13, vat_treatment = $14, net_amount = $15, vat_amount = $16,
          input_tax_deductible = $17, allowance_kind = $19, allowance_method = $20, allowance_details = $21, income_source_id = $22, updated_at = NOW()
      WHERE id = $18 AND status = 'active'
      RETURNING ${entryColumns}
    `, [
      merged.entryType, merged.entryDate, String(merged.description).trim(), merged.category,
      Number(merged.amount), Number(merged.taxRate || 0), merged.notes || null,
      merged.sourceType, merged.sourceId || null, merged.externalReference || null, merged.correctionReason || null,
      customer.customerId, merged.documentDate || null, merged.vatTreatment || null, merged.netAmount ?? null,
      merged.vatAmount ?? null, merged.inputTaxDeductible ?? null, req.params.id,
      merged.allowanceKind ?? null, merged.allowanceMethod ?? null,
      merged.allowanceDetails == null ? null : JSON.stringify(merged.allowanceDetails),
      incomeSource.incomeSourceId,
    ]);
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Die Buchung ist nicht mehr aktiv.' });
    }
    const previousSource = currentRow.source_type === 'receipt' ? currentRow.source_id : null;
    if (previousSource && (merged.sourceType !== 'receipt' || merged.sourceId !== previousSource)) {
      await client.query('UPDATE receipts SET linked_euer_entry_id = NULL, updated_at = NOW() WHERE id = $1 AND linked_euer_entry_id = $2', [previousSource, req.params.id]);
    }
    if (merged.sourceType === 'receipt') {
      const receiptResult = await client.query(`
        UPDATE receipts
        SET linked_euer_entry_id = $1, updated_at = NOW()
        WHERE id = $2 AND (
          linked_euer_entry_id IS NULL
          OR linked_euer_entry_id = $1
          OR linked_euer_entry_id IN (SELECT id FROM euer_entries WHERE status = 'voided')
        )
      `, [req.params.id, merged.sourceId]);
      if (receiptResult.rowCount === 0) {
        const conflict = new Error('Der Beleg ist bereits mit einer anderen EÜR-Buchung verknüpft.');
        conflict.statusCode = 409;
        throw conflict;
      }
    }
    const previousInvoiceSource = currentRow.source_type === 'invoice_payment' ? currentRow.source_id : null;
    if (previousInvoiceSource) await syncInvoicePaymentStatus(client, previousInvoiceSource);
    if (merged.sourceType === 'invoice_payment' && merged.sourceId !== previousInvoiceSource) {
      await syncInvoicePaymentStatus(client, merged.sourceId);
    }
    await client.query('COMMIT');
    res.json(toEntry(result.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
});

router.delete('/:id', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query('SELECT id, source_type, source_id, status, category FROM euer_entries WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (currentResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'EÜR-Buchung nicht gefunden.' });
    }
    if (currentResult.rows[0].source_type === 'vat_payment' || ['vat_payment', 'vat_refund'].includes(currentResult.rows[0].category)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Bitte über Umsatzsteuer-Zahlungen bearbeiten.' });
    }
    if (currentResult.rows[0].status === 'voided') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Die Buchung wurde bereits storniert.' });
    }
    const reason = String(req.body?.correctionReason || 'Stornierung').trim().slice(0, 500);
    const result = await client.query(`
      UPDATE euer_entries
      SET status = 'voided', correction_reason = $1, updated_at = NOW()
      WHERE id = $2 AND status = 'active'
    `, [reason || 'Stornierung', req.params.id]);
    if (result.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Die Buchung ist nicht mehr aktiv.' });
    }
    if (currentResult.rows[0].source_type === 'receipt') {
      await client.query('UPDATE receipts SET linked_euer_entry_id = NULL, updated_at = NOW() WHERE linked_euer_entry_id = $1', [req.params.id]);
    }
    if (currentResult.rows[0].source_type === 'invoice_payment') {
      await syncInvoicePaymentStatus(client, currentResult.rows[0].source_id);
    }
    await client.query('COMMIT');
    res.status(204).send();
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally {
    client.release();
  }
});

export default router;
