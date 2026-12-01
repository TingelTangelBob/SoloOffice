import express from 'express';
import { query } from '../database.js';
import { hasPermission } from '../middleware/auth.js';
import { assertDateOnly } from '../shared/recurrence.js';
import { INCOME_TAX_ITEM_KINDS } from '../shared/allowances.js';

/**
 * Private Posten nur für die Einkommensteuererklärung. Wie private Abgaben nur
 * für Personen mit „Einstellungen verwalten“; niemals Teil der EÜR.
 */
const router = express.Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function mapIncomeTaxItem(row) {
  return {
    id: row.id, year: Number(row.tax_year), kind: row.item_kind, description: row.description, amount: Number(row.amount),
    paidOn: row.paid_on == null ? null : assertDateOnly(row.paid_on), notes: row.notes || '',
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function validateIncomeTaxItem(data) {
  const year = Number(data.year);
  const kind = String(data.kind || '');
  const description = String(data.description || '').trim();
  const amount = Number(data.amount);
  const notes = String(data.notes || '').trim();
  let paidOn = null;
  if (!Number.isInteger(year) || year < 2000 || year > 2200) return 'Ungültiges Steuerjahr.';
  if (!INCOME_TAX_ITEM_KINDS.includes(kind)) return 'Ungültige Art.';
  if (!description || description.length > 255) return 'Eine Bezeichnung ist erforderlich und darf höchstens 255 Zeichen enthalten.';
  if (!Number.isFinite(amount) || amount < 0 || amount >= 10_000_000_000) return 'Der Betrag muss eine Zahl ab 0 sein.';
  if (notes.length > 2000) return 'Die Notiz darf höchstens 2.000 Zeichen enthalten.';
  if (data.paidOn) {
    try { paidOn = assertDateOnly(String(data.paidOn), 'Zahlungsdatum'); } catch (error) { return error.message; }
    if (Number(paidOn.slice(0, 4)) !== year) return 'Das Zahlungsdatum muss im Steuerjahr liegen.';
  }
  return { year, kind, description, amount: Math.round(amount * 100) / 100, paidOn, notes };
}

router.use((req, res, next) => {
  if (hasPermission(req.auth, 'workspace.settings')) return next();
  return res.status(403).json({ error: 'Nur Administratoren dürfen private Steuerposten öffnen.', code: 'FORBIDDEN' });
});

router.get('/', async (req, res, next) => {
  try {
    const year = Number(req.query.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2200) return res.status(400).json({ error: 'Ungültiges Jahr.' });
    const result = await query('SELECT * FROM income_tax_items WHERE tax_year = $1 ORDER BY paid_on NULLS LAST, created_at', [year]);
    res.json(result.rows.map(mapIncomeTaxItem));
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  const value = validateIncomeTaxItem(req.body || {});
  if (typeof value === 'string') return res.status(400).json({ error: value });
  try {
    const result = await query(`INSERT INTO income_tax_items (tax_year, item_kind, description, amount, paid_on, notes)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [value.year, value.kind, value.description, value.amount, value.paidOn, value.notes || null]);
    res.status(201).json(mapIncomeTaxItem(result.rows[0]));
  } catch (error) { next(error); }
});

router.put('/:id', async (req, res, next) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Ungültige ID.' });
  const value = validateIncomeTaxItem(req.body || {});
  if (typeof value === 'string') return res.status(400).json({ error: value });
  try {
    const result = await query(`UPDATE income_tax_items SET tax_year=$1, item_kind=$2, description=$3, amount=$4, paid_on=$5, notes=$6, updated_at=NOW()
      WHERE id=$7 RETURNING *`, [value.year, value.kind, value.description, value.amount, value.paidOn, value.notes || null, req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Posten nicht gefunden.' });
    res.json(mapIncomeTaxItem(result.rows[0]));
  } catch (error) { next(error); }
});

router.delete('/:id', async (req, res, next) => {
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Ungültige ID.' });
  try {
    const result = await query('DELETE FROM income_tax_items WHERE id=$1 RETURNING id', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Posten nicht gefunden.' });
    res.json({ deleted: true });
  } catch (error) { next(error); }
});

export default router;
