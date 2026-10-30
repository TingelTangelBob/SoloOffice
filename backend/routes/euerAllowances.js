import express from 'express';
import { pool, query } from '../database.js';
import { hasPermission } from '../middleware/auth.js';
import { bookDueSeriesMonths, cancelSeries, createSeries, mapSeries, todayInBerlin, validateSeries } from '../services/euerAllowances.js';

const router = express.Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowed(req, res) {
  if (hasPermission(req.auth, 'data.write')) return true;
  res.status(403).json({ error: 'Dafür fehlt die Berechtigung.', code: 'FORBIDDEN' });
  return false;
}

async function inTransaction(res, next, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    if (result?.error) {
      await client.query('ROLLBACK');
      return res.status(result.status || 400).json({ error: result.error });
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
}

router.get('/series', async (req, res, next) => {
  try {
    const year = Number(req.query.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) return res.status(400).json({ error: 'Ungültiges Jahr.' });
    const result = await query('SELECT * FROM euer_allowance_series WHERE tax_year = $1 ORDER BY from_month, created_at', [year]);
    res.json(result.rows.map(mapSeries));
  } catch (error) { next(error); }
});

router.post('/series', async (req, res, next) => {
  if (!allowed(req, res)) return;
  const value = validateSeries(req.body || {});
  if (typeof value === 'string') return res.status(400).json({ error: value });
  const result = await inTransaction(res, next, client => createSeries(client, value, todayInBerlin()));
  if (result && !res.headersSent) res.status(201).json({ series: result.series, bookedIds: result.bookedIds });
});

router.post('/series/:id/book', async (req, res, next) => {
  if (!allowed(req, res)) return;
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Ungültige Pauschalen-ID.' });
  const result = await inTransaction(res, next, client => bookDueSeriesMonths(client, req.params.id, todayInBerlin()));
  if (result && !res.headersSent) res.json({ series: result.series, bookedIds: result.bookedIds });
});

router.post('/series/:id/cancel', async (req, res, next) => {
  if (!allowed(req, res)) return;
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Ungültige Pauschalen-ID.' });
  const reason = String(req.body?.reason || 'Zeitanteilige Pauschale storniert').trim() || 'Zeitanteilige Pauschale storniert';
  const result = await inTransaction(res, next, client => cancelSeries(client, req.params.id, reason));
  if (result && !res.headersSent) res.json({ series: result.series, voidedIds: result.voidedIds });
});

export default router;
