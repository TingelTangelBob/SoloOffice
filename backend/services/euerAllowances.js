import { assertDateOnly } from '../shared/recurrence.js';
import { dueSeriesMonths } from '../shared/allowances.js';
import { allowanceSeriesMonthEntry, validateAllowanceSeries } from '../shared/allowanceSeries.js';

export function mapSeries(row) {
  return {
    id: row.id,
    year: Number(row.tax_year),
    allowanceKind: row.allowance_kind,
    description: row.description,
    annualAmount: Number(row.annual_amount),
    fromMonth: Number(row.from_month),
    toMonth: Number(row.to_month),
    details: row.details || {},
    cancelledAt: row.cancelled_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export { validateAllowanceSeries as validateSeries };

/**
 * Bucht alle offenen Monatsanteile einer Reihe, deren Monatsende erreicht ist.
 * Idempotent: bereits gebuchte oder stornierte Monate bleiben unberührt, ein
 * partieller Unique-Index verhindert doppelte aktive Monatsanteile.
 */
export async function bookDueSeriesMonths(client, seriesId, today) {
  const todayKey = assertDateOnly(today, 'Bezugsdatum');
  const seriesResult = await client.query('SELECT * FROM euer_allowance_series WHERE id = $1 FOR UPDATE', [seriesId]);
  if (!seriesResult.rows.length) return { error: 'Pauschale nicht gefunden.', status: 404 };
  const series = mapSeries(seriesResult.rows[0]);
  if (series.cancelledAt) return { error: 'Die Pauschale wurde storniert.', status: 409 };
  const existing = await client.query('SELECT entry_date FROM euer_entries WHERE allowance_series_id = $1', [seriesId]);
  const entries = existing.rows.map(row => ({ allowanceSeriesId: seriesId, entryDate: assertDateOnly(row.entry_date) }));
  const booked = [];
  for (const item of dueSeriesMonths(series, entries, todayKey)) {
    const entry = allowanceSeriesMonthEntry(series, item.month, item.amount);
    const result = await client.query(`
      INSERT INTO euer_entries
        (entry_type, entry_date, description, category, amount, tax_rate, notes, source_type,
         vat_treatment, net_amount, vat_amount, input_tax_deductible,
         allowance_kind, allowance_method, allowance_series_id, allowance_details)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      ON CONFLICT (workspace_id, allowance_series_id, entry_date) WHERE allowance_series_id IS NOT NULL AND status = 'active' DO NOTHING
      RETURNING id
    `, [entry.entryType, entry.entryDate, entry.description, entry.category, entry.amount, entry.taxRate, entry.notes, entry.sourceType,
      entry.vatTreatment, entry.netAmount, entry.vatAmount, entry.inputTaxDeductible,
      entry.allowanceKind, entry.allowanceMethod, entry.allowanceSeriesId, JSON.stringify(entry.allowanceDetails)]);
    if (result.rows[0]) booked.push(result.rows[0].id);
  }
  return { series, bookedIds: booked };
}

export async function createSeries(client, value, today) {
  const result = await client.query(`
    INSERT INTO euer_allowance_series (tax_year, allowance_kind, description, annual_amount, from_month, to_month, details)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *
  `, [value.year, value.allowanceKind, value.description, value.annualAmount, value.fromMonth, value.toMonth,
    JSON.stringify({ version: 1, source: value.source })]);
  const series = mapSeries(result.rows[0]);
  const booking = await bookDueSeriesMonths(client, series.id, today);
  return { series, bookedIds: booking.bookedIds || [] };
}

/** Storniert alle aktiven Monatsanteile und beendet die Reihe; der Verlauf bleibt erhalten. */
export async function cancelSeries(client, seriesId, reason = 'Pauschale storniert') {
  const seriesResult = await client.query('SELECT * FROM euer_allowance_series WHERE id = $1 FOR UPDATE', [seriesId]);
  if (!seriesResult.rows.length) return { error: 'Pauschale nicht gefunden.', status: 404 };
  if (seriesResult.rows[0].cancelled_at) return { error: 'Die Pauschale wurde bereits storniert.', status: 409 };
  const voided = await client.query(`UPDATE euer_entries SET status = 'voided', correction_reason = $1, updated_at = NOW()
    WHERE allowance_series_id = $2 AND status = 'active' RETURNING id`, [String(reason).slice(0, 500), seriesId]);
  const updated = await client.query('UPDATE euer_allowance_series SET cancelled_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *', [seriesId]);
  return { series: mapSeries(updated.rows[0]), voidedIds: voided.rows.map(row => row.id) };
}

/** Heutiges Kalenderdatum in Deutschland; Monatsanteile werden ab Monatsende fällig. */
export function todayInBerlin(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = type => parts.find(part => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
