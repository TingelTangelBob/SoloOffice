import express from 'express';
import { query } from '../database.js';
import { hasPermission } from '../middleware/auth.js';
import { extensionAccessService } from '../services/extensionAccess.js';
import { getExtensionDefinition, workspaceExtension } from '../shared/extensions.js';

function requireSettings(req, res) {
  if (hasPermission(req.auth, 'workspace.settings')) return true;
  res.status(403).json({ error: 'Nur Administratoren dürfen Erweiterungen verwalten.', code: 'FORBIDDEN' });
  return false;
}

export function createExtensionsRouter({ service = extensionAccessService } = {}) {
  const router = express.Router();
  const { catalog } = service;

  /** Schalterstand je Erweiterung aus `company` (bisherige Module) und `workspace_extensions`. */
  async function loadStates(workspaceId) {
    const legacyFields = catalog.map(definition => definition.legacyCompanyField).filter(Boolean);
    const [companyResult, extensionResult] = await Promise.all([
      legacyFields.length ? query(`SELECT ${legacyFields.join(', ')} FROM company WHERE workspace_id = $1 LIMIT 1`, [workspaceId]) : { rows: [] },
      query('SELECT extension_id, enabled, accepted_at, updated_at FROM workspace_extensions WHERE workspace_id = $1', [workspaceId]),
    ]);
    const company = companyResult.rows[0] || {};
    const byId = new Map(extensionResult.rows.map(row => [row.extension_id, row]));
    return new Map(catalog.map(definition => [definition.id, definition.legacyCompanyField
      ? { enabled: company[definition.legacyCompanyField] === true }
      : byId.get(definition.id) || {}]));
  }

  router.get('/', async (req, res, next) => {
    try {
      const { workspaceId } = req.auth;
      const [states, overview] = await Promise.all([loadStates(workspaceId), service.overview(workspaceId)]);
      return res.json(catalog.map(definition => {
        const { access, offer } = overview.get(definition.id);
        return workspaceExtension(definition, states.get(definition.id), access, offer);
      }));
    } catch (error) {
      return next(error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    if (!requireSettings(req, res)) return;
    const definition = getExtensionDefinition(req.params.id, catalog);
    if (!definition) return res.status(404).json({ error: 'Erweiterung nicht gefunden.', code: 'EXTENSION_NOT_FOUND' });
    const { enabled, acceptDisclaimer } = req.body || {};
    if (typeof enabled !== 'boolean' || (acceptDisclaimer !== undefined && acceptDisclaimer !== true)) {
      return res.status(400).json({ error: 'Ungültige Angaben zur Erweiterung.', code: 'EXTENSION_INVALID' });
    }

    try {
      const { workspaceId } = req.auth;
      const { access, offer } = (await service.overview(workspaceId)).get(definition.id);
      if (enabled && !access.allowed) {
        return res.status(403).json({ error: `${definition.name} ist eine Zusatzfunktion und muss zuerst gebucht werden.`, code: 'EXTENSION_BOOKING_REQUIRED' });
      }

      const related = catalog.filter(other => (enabled ? definition.requires.includes(other.id) : other.requires.includes(definition.id)));
      if (related.length) {
        const states = await loadStates(workspaceId);
        const blocking = related.filter(other => (states.get(other.id).enabled === true) !== enabled).map(other => other.name);
        if (blocking.length) {
          return res.status(409).json({
            error: enabled ? `Bitte schalten Sie zuerst ein: ${blocking.join(', ')}.` : `Wird noch gebraucht von: ${blocking.join(', ')}. Bitte schalten Sie das zuerst aus.`,
            code: 'EXTENSION_DEPENDENCY',
          });
        }
      }

      if (definition.legacyCompanyField) {
        const result = await query(
          `UPDATE company SET ${definition.legacyCompanyField} = $1 WHERE workspace_id = $2 RETURNING ${definition.legacyCompanyField} AS enabled`,
          [enabled, workspaceId],
        );
        if (!result.rows[0]) return res.status(404).json({ error: 'Unternehmensdaten nicht gefunden.' });
        return res.json(workspaceExtension(definition, result.rows[0], access, offer));
      }

      const current = await query(
        'SELECT accepted_at FROM workspace_extensions WHERE workspace_id = $1 AND extension_id = $2',
        [workspaceId, definition.id],
      );
      if (definition.requiresConsent && enabled && !current.rows[0]?.accepted_at && acceptDisclaimer !== true) {
        return res.status(400).json({ error: 'Bitte bestätigen Sie zuerst den Hinweis zu dieser Erweiterung.', code: 'EXTENSION_DISCLAIMER_REQUIRED' });
      }
      const result = await query(`
        INSERT INTO workspace_extensions (workspace_id, extension_id, enabled, accepted_at, updated_at)
        VALUES ($1, $2, $3, CASE WHEN $3 AND $4 THEN NOW() ELSE NULL END, NOW())
        ON CONFLICT (workspace_id, extension_id) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          accepted_at = CASE
            WHEN workspace_extensions.accepted_at IS NOT NULL THEN workspace_extensions.accepted_at
            WHEN $3 AND $4 THEN NOW()
            ELSE workspace_extensions.accepted_at
          END,
          updated_at = NOW()
        RETURNING enabled, accepted_at, updated_at
      `, [workspaceId, definition.id, enabled, acceptDisclaimer === true]);
      return res.json(workspaceExtension(definition, result.rows[0], access, offer));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export default createExtensionsRouter();
