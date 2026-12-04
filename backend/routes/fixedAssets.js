import express from 'express';
import { query } from '../database.js';
import { DEPRECIATION_METHODS, GWG_LIMIT, POOL_MIN_EXCLUSIVE, POOL_LIMIT } from '../shared/depreciation.js';

const router = express.Router();
const statuses = new Set(['active', 'disposed']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blockedPurchaseCategories = new Set(['vat_payment', 'vat_refund', 'allowance']);

function toAsset(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    acquisitionDate: row.acquisition_date,
    acquisitionCost: Number(row.acquisition_cost),
    usefulLifeYears: Number(row.useful_life_years),
    depreciationMethod: row.depreciation_method || 'linear',
    purchaseEuerEntryId: row.purchase_euer_entry_id || null,
    status: row.status,
    disposalDate: row.disposal_date || undefined,
    notes: row.notes || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateAsset(data) {
  const name = String(data.name || '').trim();
  const category = String(data.category || '').trim();
  const acquisitionDate = String(data.acquisitionDate || '');
  const acquisitionCost = Number(data.acquisitionCost);
  const usefulLifeYears = Number(data.usefulLifeYears);
  const depreciationMethod = String(data.depreciationMethod || 'linear');
  const status = String(data.status || 'active');
  const disposalDate = data.disposalDate ? String(data.disposalDate) : '';

  if (!name || name.length > 255) return 'Eine Bezeichnung ist erforderlich und darf höchstens 255 Zeichen enthalten.';
  if (!category || category.length > 80) return 'Eine Kategorie ist erforderlich und darf höchstens 80 Zeichen enthalten.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(acquisitionDate) || Number.isNaN(Date.parse(`${acquisitionDate}T00:00:00Z`))) return 'Ungültiges Anschaffungsdatum.';
  if (!Number.isFinite(acquisitionCost) || acquisitionCost < 0) return 'Die Anschaffungskosten müssen eine positive Zahl sein.';
  if (!Number.isFinite(usefulLifeYears) || usefulLifeYears <= 0 || usefulLifeYears > 100) return 'Die Nutzungsdauer muss zwischen 0 und 100 Jahren liegen.';
  if (!DEPRECIATION_METHODS.includes(depreciationMethod)) return 'Ungültige Abschreibungsmethode.';
  if (depreciationMethod === 'gwg' && acquisitionCost > GWG_LIMIT) return `Ein geringwertiges Wirtschaftsgut darf höchstens ${GWG_LIMIT} € betragen. Anschaffungskosten (netto, bei Kleinunternehmern brutto).`;
  if (depreciationMethod === 'pool' && (acquisitionCost <= POOL_MIN_EXCLUSIVE || acquisitionCost > POOL_LIMIT)) return `Ein Sammelposten setzt Anschaffungskosten über ${POOL_MIN_EXCLUSIVE} € bis ${POOL_LIMIT} € voraus. Anschaffungskosten (netto, bei Kleinunternehmern brutto).`;
  if (!statuses.has(status)) return 'Ungültiger Anlagenstatus.';
  if (disposalDate && (!/^\d{4}-\d{2}-\d{2}$/.test(disposalDate) || disposalDate < acquisitionDate)) return 'Das Abgangsdatum muss nach dem Anschaffungsdatum liegen.';
  if (status === 'disposed' && !disposalDate) return 'Für abgegangene Anlagen ist ein Abgangsdatum erforderlich.';
  return null;
}

/** Prüft die verknüpfte Kaufbuchung. Gibt eine deutsche Fehlermeldung (mit HTTP-Status) oder null zurück. */
async function validatePurchaseEntry(entryId, assetId) {
  if (entryId === null || entryId === undefined || entryId === '') return null;
  if (typeof entryId !== 'string' || !uuidPattern.test(entryId)) return { status: 400, error: 'Ungültige Kaufbuchung.' };
  const entry = await query('SELECT entry_type, status, category FROM euer_entries WHERE id = $1', [entryId]);
  if (entry.rows.length === 0) return { status: 400, error: 'Die gewählte Kaufbuchung existiert nicht.' };
  const row = entry.rows[0];
  if (row.entry_type !== 'expense') return { status: 400, error: 'Als Kaufbuchung kommt nur eine Ausgabe in Frage.' };
  if ((row.status || 'active') !== 'active') return { status: 400, error: 'Die gewählte Kaufbuchung ist storniert.' };
  if (blockedPurchaseCategories.has(row.category)) return { status: 400, error: 'Umsatzsteuerzahlungen, Erstattungen und Pauschalen können keine Kaufbuchung einer Anlage sein.' };
  const other = await query('SELECT id FROM fixed_assets WHERE purchase_euer_entry_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1', [entryId, assetId || null]);
  if (other.rows.length > 0) return { status: 409, error: 'Diese Buchung ist bereits mit einer anderen Anlage verknüpft.' };
  return null;
}

const columns = `id, name, category, acquisition_date, acquisition_cost, useful_life_years,
  depreciation_method, purchase_euer_entry_id, status, disposal_date, notes, created_at, updated_at`;

router.get('/', async (req, res, next) => {
  try {
    const result = await query(`SELECT ${columns} FROM fixed_assets ORDER BY acquisition_date DESC, created_at DESC`);
    res.json(result.rows.map(toAsset));
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const error = validateAsset(req.body);
    if (error) return res.status(400).json({ error });
    const { name, category, acquisitionDate, acquisitionCost, usefulLifeYears, depreciationMethod = 'linear', status = 'active', disposalDate, notes } = req.body;
    const purchaseEuerEntryId = req.body.purchaseEuerEntryId || null;
    const purchaseError = await validatePurchaseEntry(purchaseEuerEntryId, null);
    if (purchaseError) return res.status(purchaseError.status).json({ error: purchaseError.error });
    const result = await query(`
      INSERT INTO fixed_assets (name, category, acquisition_date, acquisition_cost, useful_life_years, depreciation_method, purchase_euer_entry_id, status, disposal_date, notes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING ${columns}
    `, [String(name).trim(), String(category).trim(), acquisitionDate, Number(acquisitionCost), Number(usefulLifeYears), depreciationMethod, purchaseEuerEntryId, status, disposalDate || null, notes || null]);
    res.status(201).json(toAsset(result.rows[0]));
  } catch (error) {
    next(error);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const currentResult = await query(`SELECT ${columns} FROM fixed_assets WHERE id = $1`, [req.params.id]);
    if (currentResult.rows.length === 0) return res.status(404).json({ error: 'Anlage nicht gefunden.' });
    const current = toAsset(currentResult.rows[0]);
    const merged = { ...current, ...req.body };
    const error = validateAsset(merged);
    if (error) return res.status(400).json({ error });
    const purchaseEuerEntryId = merged.purchaseEuerEntryId || null;
    if (purchaseEuerEntryId !== current.purchaseEuerEntryId) {
      const purchaseError = await validatePurchaseEntry(purchaseEuerEntryId, req.params.id);
      if (purchaseError) return res.status(purchaseError.status).json({ error: purchaseError.error });
    }
    const result = await query(`
      UPDATE fixed_assets
      SET name = $1, category = $2, acquisition_date = $3, acquisition_cost = $4,
          useful_life_years = $5, depreciation_method = $6, purchase_euer_entry_id = $7, status = $8, disposal_date = $9, notes = $10, updated_at = NOW()
      WHERE id = $11
      RETURNING ${columns}
    `, [String(merged.name).trim(), String(merged.category).trim(), merged.acquisitionDate, Number(merged.acquisitionCost), Number(merged.usefulLifeYears), merged.depreciationMethod || 'linear', purchaseEuerEntryId, merged.status, merged.disposalDate || null, merged.notes || null, req.params.id]);
    res.json(toAsset(result.rows[0]));
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await query('DELETE FROM fixed_assets WHERE id = $1', [req.params.id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Anlage nicht gefunden.' });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;
