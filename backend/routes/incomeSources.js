import express from 'express';
import { query } from '../database.js';
import { hasPermission } from '../middleware/auth.js';

const router = express.Router();
const NAME_MAX = 120;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowed(req, res) {
  if (hasPermission(req.auth, 'data.write')) return true;
  res.status(403).json({ error: 'Dafür fehlt die Berechtigung.', code: 'FORBIDDEN' });
  return false;
}

export function mapIncomeSource(row) {
  return { id: row.id, name: row.name, active: row.active === true, createdAt: row.created_at };
}

/** Name prüfen; liefert den bereinigten Namen oder eine Fehlermeldung. */
function cleanName(value) {
  const name = String(value ?? '').trim();
  if (!name) return { error: 'Bitte einen Namen für die Einnahmequelle eingeben.' };
  if (name.length > NAME_MAX) return { error: `Der Name darf höchstens ${NAME_MAX} Zeichen haben.` };
  return { name };
}

router.get('/', async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM income_sources ORDER BY active DESC, lower(name)');
    res.json(result.rows.map(mapIncomeSource));
  } catch (error) { next(error); }
});

router.post('/', async (req, res, next) => {
  if (!allowed(req, res)) return;
  try {
    const checked = cleanName(req.body?.name);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const result = await query('INSERT INTO income_sources (name) VALUES ($1) RETURNING *', [checked.name]);
    res.status(201).json(mapIncomeSource(result.rows[0]));
  } catch (error) {
    if (error?.code === '23505') return res.status(409).json({ error: 'Diese Einnahmequelle gibt es bereits.' });
    next(error);
  }
});

router.patch('/:id', async (req, res, next) => {
  if (!allowed(req, res)) return;
  if (!uuid.test(req.params.id)) return res.status(400).json({ error: 'Ungültige Einnahmequelle.' });
  try {
    const sets = [];
    const values = [];
    if (req.body?.name !== undefined) {
      const checked = cleanName(req.body.name);
      if (checked.error) return res.status(400).json({ error: checked.error });
      values.push(checked.name);
      sets.push(`name = $${values.length}`);
    }
    if (req.body?.active !== undefined) {
      values.push(req.body.active === true);
      sets.push(`active = $${values.length}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'Keine Änderung angegeben.' });
    values.push(req.params.id);
    const result = await query(`UPDATE income_sources SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${values.length} RETURNING *`, values);
    if (!result.rows[0]) return res.status(404).json({ error: 'Die Einnahmequelle wurde nicht gefunden.' });
    res.json(mapIncomeSource(result.rows[0]));
  } catch (error) {
    if (error?.code === '23505') return res.status(409).json({ error: 'Diese Einnahmequelle gibt es bereits.' });
    next(error);
  }
});

export default router;
