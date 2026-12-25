import { query } from '../database.js';
import { SHOP_ID } from '../shared/shop/connection.js';
import { invoiceError } from '../utils/invoicePolicy.js';
import { numberPatternError } from '../utils/invoiceNumberPattern.js';

const DEFAULTS = { invoice: 'RE-{YYYY}-{NNN}', credit: 'GS-{YYYY}-{NNN}' };
const fail = (message, statusCode = 400) => { throw invoiceError(message, statusCode); };
/** Zwei Muster, die sich nur in der Stellenzahl unterscheiden, ergeben früher oder später dieselbe Nummer. */
export const patternKey = pattern => pattern.trim().replace(/\{N{1,8}\}/g, '{N}').toLowerCase();

const SELECT = `SELECT s.id, s.name, s.invoice_pattern AS "invoicePattern", s.credit_note_pattern AS "creditNotePattern", s.start_number AS "startNumber",
  EXISTS (SELECT 1 FROM invoices i WHERE i.number_series_id = s.id) AS "inUse" FROM number_series s`;

export async function listNumberSeries() {
  return (await query(`${SELECT} ORDER BY lower(s.name)`)).rows;
}

/** Muster aller anderen Kreise, damit eine Nummer nie in zwei Kreisen entsteht. */
async function takenPatterns(exceptId) {
  const [company, series] = await Promise.all([
    query("SELECT invoice_number_pattern, credit_note_number_pattern FROM company WHERE workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid LIMIT 1"),
    query('SELECT id, invoice_pattern, credit_note_pattern FROM number_series'),
  ]);
  const own = company.rows[0] || {};
  return new Set([
    own.invoice_number_pattern || DEFAULTS.invoice, own.credit_note_number_pattern || DEFAULTS.credit,
    ...series.rows.filter(row => row.id !== exceptId).flatMap(row => [row.invoice_pattern, row.credit_note_pattern]),
  ].map(patternKey));
}

export async function saveNumberSeries(input, seriesId = null) {
  if (seriesId && !SHOP_ID.test(String(seriesId))) fail('Der Nummernkreis wurde nicht gefunden.', 404);
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) fail('Bitte einen Namen mit höchstens 80 Zeichen eingeben.');
  const invoicePattern = String(input.invoicePattern || '').trim();
  const creditNotePattern = String(input.creditNotePattern || '').trim();
  for (const pattern of [invoicePattern, creditNotePattern]) { const error = numberPatternError(pattern); if (error) fail(error); }
  const startNumber = input.startNumber ?? 1;
  if (!Number.isInteger(startNumber) || startNumber < 1 || startNumber > 9_999_999) fail('Die Startnummer muss eine ganze Zahl ab 1 sein.');
  if (patternKey(invoicePattern) === patternKey(creditNotePattern)) fail('Rechnungen und Gutschriften brauchen verschiedene Muster.');
  const taken = await takenPatterns(seriesId);
  if (taken.has(patternKey(invoicePattern)) || taken.has(patternKey(creditNotePattern))) fail('Dieses Muster nutzt schon ein anderer Nummernkreis. Ein eigenes Kürzel am Anfang genügt, etwa SHOP-{YYYY}-{NNN}.', 409);
  try {
    const result = seriesId
      ? await query('UPDATE number_series SET name = $1, invoice_pattern = $2, credit_note_pattern = $3, start_number = $4 WHERE id = $5 RETURNING id', [name, invoicePattern, creditNotePattern, startNumber, seriesId])
      : await query('INSERT INTO number_series (name, invoice_pattern, credit_note_pattern, start_number) VALUES ($1, $2, $3, $4) RETURNING id', [name, invoicePattern, creditNotePattern, startNumber]);
    if (!result.rows.length) fail('Der Nummernkreis wurde nicht gefunden.', 404);
    return (await query(`${SELECT} WHERE s.id = $1`, [result.rows[0].id])).rows[0];
  } catch (error) {
    if (error.code === '23505') fail('Einen Nummernkreis mit diesem Namen gibt es schon.', 409);
    throw error;
  }
}

export async function deleteNumberSeries(seriesId) {
  if (!SHOP_ID.test(String(seriesId))) fail('Der Nummernkreis wurde nicht gefunden.', 404);
  try {
    const result = await query('DELETE FROM number_series WHERE id = $1 RETURNING id', [seriesId]);
    if (!result.rows.length) fail('Der Nummernkreis wurde nicht gefunden.', 404);
  } catch (error) {
    if (error.code === '23503') fail('Mit diesem Nummernkreis gibt es schon Rechnungen oder eine Shop-Verbindung. Er bleibt deshalb bestehen.', 409);
    throw error;
  }
}
